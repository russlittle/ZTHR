import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AS, AS_PUBLIC, BUILT_IN, ContextLoader, FEDERATION_CONTEXT, JsonLdError, SECURITY, assertSameOrigin, asArray, compact, expand, expandIri, hasType, idOf, idsOf, normalise, typesOf, type Context, type Json,
} from './index.ts';

const code = (c: string) => (e: unknown) => e instanceof JsonLdError && e.code === c;

const mastodonNote = (): Json => ({
  '@context': [AS, SECURITY, { toot: 'http://joinmastodon.org/ns#', sensitive: 'as:sensitive', Hashtag: 'as:Hashtag', discoverable: 'toot:discoverable' }],
  id: 'https://remote.example/users/ana/statuses/1/activity',
  type: 'Create',
  actor: 'https://remote.example/users/ana',
  published: '2024-05-01T12:00:00Z',
  to: [AS_PUBLIC],
  cc: ['https://remote.example/users/ana/followers'],
  object: {
    id: 'https://remote.example/users/ana/statuses/1',
    type: 'Note',
    attributedTo: 'https://remote.example/users/ana',
    content: '<p>Hello</p>',
    contentMap: { en: '<p>Hello</p>', fr: '<p>Bonjour</p>' },
    sensitive: false,
    tag: [{ type: 'Hashtag', href: 'https://remote.example/tags/hi', name: '#hi' }],
  },
});

test('expansion gives full IRIs, arrays everywhere, and typed values and references', async () => {
  const [a] = await expand(mastodonNote());
  const AS_NS = 'https://www.w3.org/ns/activitystreams#';
  assert.equal(a?.['@id'], 'https://remote.example/users/ana/statuses/1/activity');
  assert.deepEqual(a?.['@type'], [`${AS_NS}Create`]);
  assert.deepEqual(a?.[`${AS_NS}actor`], [{ '@id': 'https://remote.example/users/ana' }]);
  assert.deepEqual(a?.[`${AS_NS}published`], [{ '@value': '2024-05-01T12:00:00Z', '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' }]);
  assert.deepEqual(a?.[`${AS_NS}to`], [{ '@id': AS_PUBLIC }]);
  const note = (a?.[`${AS_NS}object`] as Record<string, Json>[])[0] as Record<string, Json>;
  assert.deepEqual(note[`${AS_NS}content`], [{ '@value': '<p>Hello</p>' }, { '@value': '<p>Hello</p>', '@language': 'en' }, { '@value': '<p>Bonjour</p>', '@language': 'fr' }]);
  assert.deepEqual(note[`${AS_NS}sensitive`], [{ '@value': false }]);
});

test('compacting what was expanded gets back the same document, and keeps ids exactly', async () => {
  const doc = mastodonNote() as Record<string, Json>;
  const out = await compact(await expand(doc), FEDERATION_CONTEXT);
  assert.equal(out.id, 'https://remote.example/users/ana/statuses/1/activity');
  assert.equal(out.type, 'Create');
  assert.equal(out.actor, 'https://remote.example/users/ana');
  assert.deepEqual(out.to, AS_PUBLIC); // not shortened to as:Public
  assert.equal(out.published, '2024-05-01T12:00:00Z');
  const note = out.object as Record<string, Json>;
  assert.deepEqual([note.id, note.type, note.attributedTo], ['https://remote.example/users/ana/statuses/1', 'Note', 'https://remote.example/users/ana']);
  assert.deepEqual(note.contentMap, { en: '<p>Hello</p>', fr: '<p>Bonjour</p>' });
  assert.equal(note.sensitive, false);
  assert.equal(note.content, '<p>Hello</p>');
  assert.deepEqual(note.tag, { type: 'as:Hashtag', href: 'https://remote.example/tags/hi', name: '#hi' });
  assert.deepEqual(out['@context'], FEDERATION_CONTEXT);
});

test('extension terms that the context does not define survive a round trip under their own names', async () => {
  const doc = { '@context': AS, id: 'https://a.example/n', type: 'Note', quoteUrl: 'https://a.example/q', 'toot:x': 'y' } as Json;
  const out = await normalise(doc);
  assert.equal(out.quoteUrl, 'https://a.example/q');
  assert.equal(out.type, 'Note');
});

test('different spellings of the same document normalise to the same shape', async () => {
  const a = {
    '@context': AS,
    id: 'https://a.example/n/1',
    type: 'Note',
    attributedTo: { id: 'https://a.example/u', type: 'Person' },
    to: 'https://www.w3.org/ns/activitystreams#Public',
    content: 'hi',
  } as Json;
  const b = {
    '@context': ['https://www.w3.org/ns/activitystreams', SECURITY, { ex: 'https://ex.example/' }],
    '@id': 'https://a.example/n/1',
    '@type': ['Note'],
    'https://www.w3.org/ns/activitystreams#attributedTo': [{ '@id': 'https://a.example/u', '@type': 'Person' }],
    to: ['https://www.w3.org/ns/activitystreams#Public'],
    content: 'hi',
  } as Json;
  const na = await normalise(a);
  const nb = await normalise(b);
  assert.deepEqual(na.attributedTo, { id: 'https://a.example/u', type: 'Person' });
  assert.deepEqual({ ...na, '@context': 0 }, { ...nb, '@context': 0 });
});

test('a context from a URL that is not allowed is refused, and nothing is fetched', async () => {
  let fetched = 0;
  const loader = new ContextLoader({ fetch: async () => (fetched++, { '@context': {} }) });
  await assert.rejects(expand({ '@context': 'https://evil.example/ctx', id: 'https://a.example/x' }, { loader }), code('context-not-allowed'));
  await assert.rejects(expand({ '@context': [AS, 'http://169.254.169.254/latest/meta-data'], id: 'https://a.example/x' }, { loader }), code('context-not-allowed'));
  await assert.rejects(expand({ '@context': { '@vocab': 'http://v.example/' }, id: 'https://a.example/x', n: { '@context': 'https://evil.example/c' } }, { loader }), code('context-not-allowed'));
  assert.equal(fetched, 0);
});

test('an allowed context is fetched once, cached until it expires, and checked on arrival', async () => {
  let t = 0;
  let fetched = 0;
  const ex = 'https://ex.example/context.jsonld';
  const loader = new ContextLoader({ allow: [ex], ttlMs: 1000, now: () => t, fetch: async () => (fetched++, { '@context': { ex: 'https://ex.example/ns#', score: { '@id': 'ex:score', '@type': 'http://www.w3.org/2001/XMLSchema#integer' } } }) });
  const doc = { '@context': ex, id: 'https://a.example/x', score: 5 };
  const [a] = await expand(doc, { loader });
  assert.deepEqual(a?.['https://ex.example/ns#score'], [{ '@value': 5, '@type': 'http://www.w3.org/2001/XMLSchema#integer' }]);
  await expand(doc, { loader });
  assert.equal(fetched, 1);
  await Promise.all([expand(doc, { loader }), expand(doc, { loader })]);
  assert.equal(fetched, 1);
  t = 1500;
  await expand(doc, { loader });
  assert.equal(fetched, 2);
  const bad = new ContextLoader({ allow: [ex], fetch: async () => ({ nope: 1 }) });
  await assert.rejects(expand(doc, { loader: bad }), code('context-invalid'));
  const huge = new ContextLoader({ allow: [ex], maxBytes: 50, fetch: async () => ({ '@context': { a: 'http://a.example/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }) });
  await assert.rejects(expand(doc, { loader: huge }), code('context-too-large'));
  const noFetch = new ContextLoader({ allow: [ex] });
  await assert.rejects(expand(doc, { loader: noFetch }), code('context-unavailable'));
  assert.equal(loader.size(), 1);
});

test('given documents are served without a fetch, and a context cycle is caught', async () => {
  const a = 'https://ex.example/a';
  const b = 'https://ex.example/b';
  const loader = new ContextLoader({ documents: { [a]: { '@context': [b, { x: 'https://ex.example/x' }] }, [b]: { '@context': [a] } } });
  await assert.rejects(expand({ '@context': a, id: 'https://a.example/n', x: 'v' }, { loader }), code('context-cycle'));
  const deep = new ContextLoader({ documents: { 'https://ex.example/1': { '@context': 'https://ex.example/2' }, 'https://ex.example/2': { '@context': 'https://ex.example/3' }, 'https://ex.example/3': { '@context': 'https://ex.example/4' }, 'https://ex.example/4': { '@context': 'https://ex.example/5' }, 'https://ex.example/5': { '@context': 'https://ex.example/6' }, 'https://ex.example/6': { '@context': {} } } });
  await assert.rejects(expand({ '@context': 'https://ex.example/1', id: 'https://a.example/n' }, { loader: deep }), code('context-depth'));
});

test('a hostile context cannot redefine keywords, use forbidden names, or make a term refer to itself', async () => {
  const bad = async (ctx: Json, c: string) => assert.rejects(expand({ '@context': ctx, id: 'https://a.example/n' }), code(c), JSON.stringify(ctx));
  await bad({ '@id': 'x:y' }, 'keyword-redefinition');
  await bad({ '@type': { '@id': 'http://x.example/t' } }, 'keyword-redefinition');
  await bad({ __proto__x: 1 }, 'invalid-term');
  await bad({ a: 'b', b: 'a' }, 'cyclic-iri-mapping');
  await bad({ a: 'a' }, 'cyclic-iri-mapping');
  await bad({ a: 5 }, 'invalid-term');
  await bad({ a: { '@id': 'http://x.example/a', '@container': '@index' } }, 'unsupported');
  await bad({ a: { '@id': 'http://x.example/a', '@reverse': 'http://x.example/b' } }, 'unsupported');
  await bad({ a: { '@id': 'http://x.example/a', '@context': {} } }, 'unsupported');
  await bad({ a: { '@id': 'http://x.example/a', '@type': '@json' } }, 'unsupported');
  await bad({ a: { '@id': 'http://x.example/a', bogus: 1 } }, 'invalid-term');
  await bad({ plain: {} }, 'invalid-term'); // no IRI and no @vocab
  await bad({ '@vocab': 5 }, 'context-invalid');
  await bad(5 as unknown as Json, 'context-invalid');
  assert.deepEqual(Object.getPrototypeOf(await normalise({ '@context': AS, id: 'https://a.example/n', type: 'Note' })), Object.prototype);
  await assert.rejects(expand({ '@context': { constructor: 'http://x.example/c' }, id: 'https://a.example/n' }), code('invalid-term'));
});

test('the original context is not weakened by a later one: null resets, and terms can be blocked', async () => {
  const [a] = await expand({ '@context': [AS, { name: null }], id: 'https://a.example/n', type: 'Note', name: 'dropped', content: 'kept' });
  assert.equal(a?.['https://www.w3.org/ns/activitystreams#name'], undefined);
  assert.deepEqual(a?.['https://www.w3.org/ns/activitystreams#content'], [{ '@value': 'kept' }]);
  const [b] = await expand({ '@context': [AS, null, { x: 'http://x.example/x' }], id: 'https://a.example/n', type: 'Note', x: 1, content: 'gone' });
  assert.deepEqual(Object.keys(b ?? {}).sort(), ['http://x.example/x']); // id, type and content are no longer terms
});

test('without @vocab a property that is not a term is dropped; with a prefix it is kept', async () => {
  const [a] = await expand({ '@context': { ex: 'http://ex.example/', known: 'ex:known' }, '@id': 'http://a.example/n', known: 1, unknown: 2, 'ex:other': 3 });
  assert.deepEqual(Object.keys(a ?? {}).sort(), ['@id', 'http://ex.example/known', 'http://ex.example/other']);
});

test('compact IRIs, @vocab, @base, languages and lists expand and compact', async () => {
  const doc = {
    '@context': { '@vocab': 'http://v.example/', '@base': 'http://b.example/dir/', '@language': 'en', schema: 'http://schema.org/', author: { '@id': 'schema:author', '@type': '@id' }, items: { '@id': 'http://v.example/items', '@container': '@list' } },
    '@id': 'doc1',
    '@type': 'Thing',
    'schema:name': 'Title',
    author: 'people/ana',
    items: ['a', 'b'],
    other: { '@value': 'bonjour', '@language': 'fr' },
  } as Json;
  const [n] = await expand(doc);
  assert.equal(n?.['@id'], 'http://b.example/dir/doc1');
  assert.deepEqual(n?.['@type'], ['http://v.example/Thing']);
  assert.deepEqual(n?.['http://schema.org/name'], [{ '@value': 'Title', '@language': 'en' }]);
  assert.deepEqual(n?.['http://schema.org/author'], [{ '@id': 'http://b.example/dir/people/ana' }]);
  assert.deepEqual(n?.['http://v.example/items'], [{ '@list': [{ '@value': 'a', '@language': 'en' }, { '@value': 'b', '@language': 'en' }] }]);
  assert.deepEqual(n?.['http://v.example/other'], [{ '@value': 'bonjour', '@language': 'fr' }]);
  const back = await compact([n as NonNullable<typeof n>], doc && (doc as Record<string, Json>)['@context'] as Json);
  assert.equal(back['schema:name'] === undefined, false);
  assert.deepEqual(back.items, ['a', 'b']);
  assert.equal(back.author, 'http://b.example/dir/people/ana');
  assert.equal(back.type === undefined && back['@type'] === 'Thing', true);
});

test('ordered collections keep their order as a list', async () => {
  const doc = { '@context': AS, id: 'https://a.example/outbox', type: 'OrderedCollection', totalItems: 2, orderedItems: [{ id: 'https://a.example/2', type: 'Note' }, 'https://a.example/1'] } as Json;
  const out = await normalise(doc);
  assert.equal(out.totalItems, 2);
  assert.deepEqual(out.orderedItems, [{ id: 'https://a.example/2', type: 'Note' }, 'https://a.example/1']);
  const single = await normalise({ ...(doc as object), orderedItems: ['https://a.example/1'] } as Json);
  assert.deepEqual(single.orderedItems, ['https://a.example/1']); // a list of one stays a list
});

test('several top level nodes make a graph, and a document with @graph expands to its nodes', async () => {
  const graph = { '@context': AS, '@graph': [{ id: 'https://a.example/1', type: 'Note' }, { id: 'https://a.example/2', type: 'Note' }] } as Json;
  assert.equal((await expand(graph)).length, 2);
  const out = await normalise(graph);
  assert.deepEqual((out['@graph'] as Record<string, Json>[]).map((n) => n.id), ['https://a.example/1', 'https://a.example/2']);
  assert.deepEqual(await expand([{ '@context': AS, id: 'https://a.example/1', type: 'Note' }, { '@context': AS, id: 'https://a.example/2', type: 'Note' }]).then((x) => x.length), 2);
  await assert.rejects(normalise({ '@context': AS } as Json), code('empty'));
});

test('invalid documents are refused: bad ids, types, value objects, keywords', async () => {
  const bad = (doc: Json, c: string) => assert.rejects(expand({ '@context': AS, ...(doc as object) } as Json), code(c), JSON.stringify(doc));
  await bad({ id: 5 }, 'invalid-id');
  await bad({ id: 'https://a.example/x', type: 5 }, 'invalid-type');
  await bad({ id: 'https://a.example/x', name: { '@value': { no: 1 } } }, 'invalid-value-object');
  await bad({ id: 'https://a.example/x', name: { '@value': 'x', '@language': 'en', '@type': 'http://t.example/' } }, 'invalid-value-object');
  await bad({ id: 'https://a.example/x', name: { '@value': 5, '@language': 'en' } }, 'invalid-language-tagged-value');
  await bad({ id: 'https://a.example/x', '@bogus': 1 }, 'invalid-keyword');
  await bad({ id: 'https://a.example/x', '@reverse': {} }, 'unsupported');
  await bad({ id: 'https://a.example/x', contentMap: { en: 5 } }, 'invalid-language-map');
  await assert.rejects(expand('nope' as unknown as Json), code('invalid-document'));
});

test('limits stop a document that nests too deep or has too many nodes', async () => {
  let deep: Json = { id: 'https://a.example/leaf', type: 'Note' };
  for (let i = 0; i < 40; i++) deep = { id: `https://a.example/${i}`, type: 'Note', object: deep };
  await assert.rejects(expand({ '@context': AS, ...(deep as object) } as Json), code('too-deep'));
  await expand({ '@context': AS, ...(deep as object) } as Json, { limits: { maxDepth: 100 } });
  const wide = { '@context': AS, id: 'https://a.example/c', type: 'Collection', items: Array.from({ length: 100 }, (_, i) => ({ id: `https://a.example/${i}`, type: 'Note' })) } as Json;
  await assert.rejects(expand(wide, { limits: { maxNodes: 50 } }), code('too-too-large'.slice(4)));
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`t${i}`, `http://x.example/${i}`]));
  await assert.rejects(expand({ '@context': many, id: 'https://a.example/x' }, { limits: { maxTerms: 10 } }), code('context-too-large'));
});

test('helpers read ids and types the way the normal form has them, or the raw form', () => {
  assert.equal(idOf('https://a.example/1'), 'https://a.example/1');
  assert.equal(idOf({ id: 'https://a.example/2' }), 'https://a.example/2');
  assert.equal(idOf({ '@id': 'https://a.example/3' }), 'https://a.example/3');
  assert.equal(idOf({ name: 'x' }), undefined);
  assert.equal(idOf(5), undefined);
  assert.deepEqual(typesOf({ type: 'Note' }), ['Note']);
  assert.deepEqual(typesOf({ '@type': ['Note', 'Mention'] }), ['Note', 'Mention']);
  assert.deepEqual(typesOf('x'), []);
  assert.equal(hasType({ type: ['Person', 'Service'] }, 'Application', 'Service'), true);
  assert.equal(hasType({ type: 'Note' }, 'Person'), false);
  assert.deepEqual(idsOf(['https://a.example/1', { id: 'https://a.example/2' }, { name: 'no id' }, 7]), ['https://a.example/1', 'https://a.example/2']);
  assert.deepEqual(idsOf(undefined), []);
  assert.deepEqual(asArray(null), []);
  assert.deepEqual(asArray(['a']), ['a']);
  assert.deepEqual(asArray('a'), ['a']);
});

test('a document may only claim an id on the origin it came from', () => {
  assertSameOrigin({ id: 'https://remote.example/users/ana' }, 'https://remote.example/users/ana');
  assertSameOrigin({ id: 'https://remote.example/users/ana' }, 'https://remote.example/inbox#frag');
  assert.throws(() => assertSameOrigin({ id: 'https://evil.example/users/ana' }, 'https://remote.example/users/ana'), code('origin-mismatch'));
  assert.throws(() => assertSameOrigin({ id: 'http://remote.example/users/ana' }, 'https://remote.example/users/ana'), code('origin-mismatch'));
  assert.throws(() => assertSameOrigin({ id: 'https://remote.example:8443/x' }, 'https://remote.example/x'), code('origin-mismatch'));
  assert.throws(() => assertSameOrigin({ name: 'x' }, 'https://remote.example/'), code('no-id'));
  assert.throws(() => assertSameOrigin({ id: 'not a url' }, 'https://remote.example/'), code('bad-id'));
});

test('a public key block normalises with the security context', async () => {
  const actor = {
    '@context': [AS, SECURITY],
    id: 'https://remote.example/users/ana',
    type: 'Person',
    preferredUsername: 'ana',
    inbox: 'https://remote.example/users/ana/inbox',
    endpoints: { sharedInbox: 'https://remote.example/inbox' },
    publicKey: { id: 'https://remote.example/users/ana#main-key', owner: 'https://remote.example/users/ana', publicKeyPem: '-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----\n' },
  } as Json;
  const n = await normalise(actor);
  const key = n.publicKey as Record<string, Json>;
  assert.deepEqual([key.id, key.owner], ['https://remote.example/users/ana#main-key', 'https://remote.example/users/ana']);
  assert.match(String(key.publicKeyPem), /^-----BEGIN PUBLIC KEY-----/);
  assert.equal((n.endpoints as Record<string, Json>).sharedInbox, 'https://remote.example/inbox');
  assert.equal(n.inbox, 'https://remote.example/users/ana/inbox');
});

// ------------------------------------------------------------ context processing, in detail

const fails = (c: string, message?: RegExp) => (e: unknown) => {
  if (!(e instanceof JsonLdError) || e.code !== c) return false;
  return message === undefined || message.test(e.message);
};
const V = 'http://v.example/';
const exp = (context: Json, doc: Record<string, Json> = {}, o: Parameters<typeof expand>[1] = {}) => expand({ '@context': context, '@id': 'http://a.example/n', ...doc } as Json, o);
const refuse = (context: Json, c: string, message?: RegExp, doc: Record<string, Json> = {}) => assert.rejects(exp(context, doc), fails(c, message), JSON.stringify(context));

test('context errors say what is wrong, in words', async () => {
  await refuse({ '@vocab': 5 }, 'context-invalid', /@vocab must be a string or null/);
  await refuse({ '@base': 5 }, 'context-invalid', /@base must be a string or null/);
  await refuse({ '@language': 5 }, 'context-invalid', /@language must be a string or null/);
  await refuse(5 as unknown as Json, 'context-invalid', /a context is a URL, an object, null or an array of those/);
  await refuse({ '@protected': 'yes' }, 'context-invalid', /@protected must be true or false/);
  await refuse({ a: 5 }, 'invalid-term', /the definition of a is not a string, object or null/);
  await refuse({ '@foo': 'http://x.example/' }, 'keyword-redefinition', /@foo is a keyword and cannot be redefined/);
  await refuse({ '': 'http://x.example/' }, 'invalid-term', /a term cannot be empty/);
  await refuse({ __proto__x: 1, prototype: 'http://x.example/p' }, 'invalid-term', /prototype cannot be a term|__proto__x/);
  await refuse({ prototype: 'http://x.example/p' }, 'invalid-term', /prototype cannot be a term/);
  await refuse({ a: 'b', b: 'a' }, 'cyclic-iri-mapping', /the term (a|b) is defined in terms of itself/);
  await refuse({ a: 'a' }, 'cyclic-iri-mapping', /a maps to itself/);
  await refuse({ a: { '@id': 'http://x.example/a', '@reverse': 'x' } }, 'unsupported', /@reverse in a term definition is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@context': {} } }, 'unsupported', /@context in a term definition is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@language': 'en' } }, 'unsupported', /@language in a term definition is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@index': 'p' } }, 'unsupported', /@index in a term definition is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', bogus: 1 } }, 'invalid-term', /bogus is not valid in the definition of a/);
  await refuse({ a: { '@id': 5 } }, 'invalid-term', /@id must be a string/);
  await refuse({ a: { '@id': 'http://x.example/a', '@type': 5 } }, 'invalid-term', /@type must be a string/);
  await refuse({ a: { '@id': 'http://x.example/a', '@type': '@none' } }, 'unsupported', /a term type of @none is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@type': '@json' } }, 'unsupported', /a term type of @json is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@container': '@index' } }, 'unsupported', /a container of "@index" is not supported/);
  await refuse({ a: { '@id': 'http://x.example/a', '@container': '@graph' } }, 'unsupported', /"@graph"/);
  await refuse({ a: { '@id': 'http://x.example/a', '@protected': 1 } }, 'invalid-term', /@protected must be true or false/);
  await refuse({ a: { '@id': '@foo' } }, 'invalid-iri', /@foo is not a keyword/);
  await refuse({ a: 'relative' }, 'invalid-iri', /relative does not expand to an IRI/);
  await refuse({ plain: {} }, 'invalid-term', /plain has no IRI: give it an @id or set @vocab/);
  await refuse({ a: { '@id': 'http://x.example/a', '@type': 'relative' } }, 'invalid-iri', /relative does not expand to an IRI/);
});

test('context depth: four contexts deep is allowed, five is not', async () => {
  const chain = (n: number) => {
    const documents: Record<string, Json> = {};
    for (let i = 1; i <= n; i++) documents[`https://ex.example/${i}`] = { '@context': i === n ? { '@vocab': V } : `https://ex.example/${i + 1}` };
    return new ContextLoader({ documents });
  };
  const [ok] = await expand({ '@context': 'https://ex.example/1', '@id': 'http://a.example/n', p: 1 } as Json, { loader: chain(4) });
  assert.deepEqual(ok?.[`${V}p`], [{ '@value': 1 }]);
  await assert.rejects(expand({ '@context': 'https://ex.example/1', '@id': 'http://a.example/n' } as Json, { loader: chain(5) }), fails('context-depth', /contexts refer to contexts too deeply/));
  let nest: Json = { '@vocab': V };
  for (let i = 0; i < 6; i++) nest = [nest];
  await assert.rejects(exp(nest), fails('context-depth'), 'arrays inside arrays count as depth');
  assert.equal((await exp([{ '@vocab': V }, [{ p: 'http://x.example/p' }]], { p: 1 })).length, 1, 'a little nesting is fine');
});

test('a context that includes itself, or is not a context, is refused with its URL in the message', async () => {
  const a = 'https://ex.example/a';
  const loader = new ContextLoader({ documents: { [a]: { '@context': a } } });
  await assert.rejects(exp(a, {}, { loader }), fails('context-cycle', /https:\/\/ex\.example\/a includes itself/));
  const odd = new ContextLoader({ documents: { 'https://ex.example/odd': { nope: 1 } } });
  await assert.rejects(exp('https://ex.example/odd', {}, { loader: odd }), fails('context-invalid', /https:\/\/ex\.example\/odd is not a context document/));
  const arr = new ContextLoader({ documents: { 'https://ex.example/arr': [] } });
  await assert.rejects(exp('https://ex.example/arr', {}, { loader: arr }), fails('context-invalid', /is not a context document/));
  const disallowed = new ContextLoader();
  await assert.rejects(exp('https://evil.example/c', {}, { loader: disallowed }), fails('context-not-allowed', /https:\/\/evil\.example\/c is not an allowed context/));
  const noFetch = new ContextLoader({ allow: ['https://ex.example/f'] });
  await assert.rejects(exp('https://ex.example/f', {}, { loader: noFetch }), fails('context-unavailable', /https:\/\/ex\.example\/f is allowed but there is no way to fetch it/));
  const big = new ContextLoader({ allow: ['https://ex.example/f'], maxBytes: 10, fetch: async () => ({ '@context': { a: 'http://x.example/aaaaaaaa' } }) });
  await assert.rejects(exp('https://ex.example/f', {}, { loader: big }), fails('context-too-large', /https:\/\/ex\.example\/f is larger than the limit/));
  const exact = JSON.stringify({ '@context': { a: 'http://x.example/a' } }).length;
  const fits = new ContextLoader({ allow: ['https://ex.example/f'], maxBytes: exact, fetch: async () => ({ '@context': { a: 'http://x.example/a' } }) });
  assert.equal((await exp('https://ex.example/f', { a: 1 }, { loader: fits })).length, 1, 'exactly at the limit is allowed');
  const wrong = new ContextLoader({ allow: ['https://ex.example/f'], fetch: async () => [] as Json });
  await assert.rejects(exp('https://ex.example/f', {}, { loader: wrong }), fails('context-invalid', /https:\/\/ex\.example\/f is not a context document/));
  assert.equal(new ContextLoader().isAllowed(AS), true);
  assert.equal(new ContextLoader().isAllowed('https://evil.example/c'), false);
  assert.equal(new ContextLoader({ allow: ['https://ex.example/f'] }).isAllowed('https://ex.example/f'), true);
  assert.equal(new ContextLoader({ documents: { 'https://ex.example/d': { '@context': {} } } }).isAllowed('https://ex.example/d'), true, 'a given document is allowed');
});

test('the loader keeps at most `max` contexts and each for `ttlMs`, and a failed fetch is not remembered', async () => {
  let t = 0;
  let fetched: string[] = [];
  const urls = ['https://ex.example/1', 'https://ex.example/2', 'https://ex.example/3'];
  const loader = new ContextLoader({ allow: urls, max: 2, ttlMs: 1000, now: () => t, fetch: async (u) => (fetched.push(u), { '@context': { '@vocab': V } }) });
  for (const u of urls) await loader.load(u);
  assert.equal(loader.size(), 2, 'the oldest was dropped');
  fetched = [];
  await loader.load(urls[2]!);
  await loader.load(urls[1]!);
  assert.deepEqual(fetched, [], 'the newest two are still held');
  await loader.load(urls[0]!);
  assert.deepEqual(fetched, [urls[0]]);
  t = 999;
  fetched = [];
  await loader.load(urls[0]!);
  assert.deepEqual(fetched, [], 'not yet expired at 999 of 1000');
  t = 1000;
  await loader.load(urls[0]!);
  assert.deepEqual(fetched, [urls[0]], 'expired when the time is up');
  let fail = true;
  const flaky = new ContextLoader({ allow: [urls[0]!], fetch: async () => { if (fail) throw new Error('down'); return { '@context': {} }; } });
  await assert.rejects(flaky.load(urls[0]!), /down/);
  fail = false;
  assert.deepEqual(await flaky.load(urls[0]!), { '@context': {} }, 'a failure is not cached and does not stay in flight');
  const defaults = new ContextLoader({ allow: [urls[0]!], fetch: async () => ({ '@context': {} }), now: () => 0 });
  await defaults.load(urls[0]!);
  assert.equal(defaults.size(), 1);
});

test('@vocab, @base and @language in a context: set, cleared with null, kept by an empty @vocab, language lower-cased', async () => {
  const p = (context: Json) => exp(context, { p: 'x' });
  assert.deepEqual((await p({ '@vocab': V }))[0]?.[`${V}p`], [{ '@value': 'x' }]);
  assert.equal((await p([{ '@vocab': V }, { '@vocab': null }]))[0]?.[`${V}p`], undefined, 'null clears the vocabulary');
  assert.deepEqual((await p([{ '@vocab': V }, { '@vocab': '' }]))[0]?.[`${V}p`], [{ '@value': 'x' }], 'an empty vocabulary changes nothing');
  assert.equal((await p({ '@vocab': '' }))[0]?.['p'], undefined, 'and with nothing before it there is no vocabulary');
  assert.deepEqual((await p([{ '@vocab': V }, { '@vocab': 'http://w.example/' }]))[0]?.['http://w.example/p'], [{ '@value': 'x' }]);
  const rel = (context: Json) => expand({ '@context': context, '@id': 'doc', 'http://x.example/p': { '@id': 'other' } } as Json);
  assert.equal((await rel({ '@base': 'http://b.example/dir/' }))[0]?.['@id'], 'http://b.example/dir/doc');
  assert.equal((await rel([{ '@base': 'http://b.example/dir/' }, { '@base': null }]))[0]?.['@id'], 'doc', 'null clears the base');
  assert.equal((await expand({ '@id': 'doc', 'http://x.example/p': 1 } as Json, { base: 'http://given.example/' }))[0]?.['@id'], 'http://given.example/doc', 'the base option is the starting base');
  assert.equal((await expand({ '@context': { '@base': 'http://own.example/' }, '@id': 'doc', 'http://x.example/p': 1 } as Json, { base: 'http://given.example/' }))[0]?.['@id'], 'http://own.example/doc');
  assert.equal((await expand({ '@context': null, '@id': 'doc', 'http://x.example/p': 1 } as Json, { base: 'http://given.example/' }))[0]?.['@id'], 'http://given.example/doc', 'a null context keeps the document base');
  const lang = (context: Json) => expand({ '@context': context, '@id': 'http://a.example/n', 'http://x.example/p': 'x' } as Json);
  assert.deepEqual((await lang({ '@language': 'EN-gb' }))[0]?.['http://x.example/p'], [{ '@value': 'x', '@language': 'en-gb' }]);
  assert.deepEqual((await lang([{ '@language': 'en' }, { '@language': null }]))[0]?.['http://x.example/p'], [{ '@value': 'x' }]);
  assert.deepEqual((await lang([{ '@language': 'en' }, { '@version': 1.1, '@propagate': true }]))[0]?.['http://x.example/p'], [{ '@value': 'x', '@language': 'en' }], 'later contexts keep the language');
  assert.deepEqual((await lang([{ '@base': 'http://b.example/' }, { '@language': 'de' }]))[0]?.['http://x.example/p'], [{ '@value': 'x', '@language': 'de' }]);
  assert.deepEqual((await lang([{ '@vocab': V }, { '@language': 'de' }, { '@version': 1.1 }]))[0]?.['http://x.example/p'], [{ '@value': 'x', '@language': 'de' }]);
});

test('the number of terms is limited across contexts, up to and including the limit', async () => {
  const terms = (n: number, from = 0) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`t${from + i}`, `http://x.example/${from + i}`]));
  assert.equal((await exp(terms(10), {}, { limits: { maxTerms: 10 } })).length, 0);
  await assert.rejects(exp(terms(11), {}, { limits: { maxTerms: 10 } }), fails('context-too-large', /the context defines too many terms/));
  await assert.rejects(exp([terms(6), terms(6, 6)], {}, { limits: { maxTerms: 10 } }), fails('context-too-large'));
  assert.equal((await exp([terms(5), terms(5, 5)], {}, { limits: { maxTerms: 10 } })).length, 0);
  assert.equal((await exp({ '@vocab': V, '@version': 1.1, '@base': 'http://b.example/', '@language': 'en', '@protected': false, '@propagate': true, ...terms(1) }, {}, { limits: { maxTerms: 1 } })).length, 0, 'the settings are not terms');
});

test('terms can depend on prefixes defined later in the same context, and cycles are refused', async () => {
  const [a] = await exp({ a: 'b:x', b: 'http://b.example/' }, { a: 1 });
  assert.deepEqual(a?.['http://b.example/x'], [{ '@value': 1 }]);
  const [c] = await exp({ c: { '@id': 'd:y', '@type': 'd:T' }, d: 'http://d.example/' }, { c: 'v' });
  assert.deepEqual(c?.['http://d.example/y'], [{ '@value': 'v', '@type': 'http://d.example/T' }]);
  const [e] = await exp({ e: 'f', f: 'http://f.example/z' }, { e: 1 });
  assert.deepEqual(e?.['http://f.example/z'], [{ '@value': 1 }], 'a term may be defined as another term');
  await assert.rejects(exp({ a: 'b:x', b: 'a:y' }), fails('cyclic-iri-mapping'));
  const [g] = await exp({ 'ex:name': 'http://x.example/name', ex: 'http://ex.example/' }, { 'ex:name': 1 });
  assert.deepEqual(g?.['http://x.example/name'], [{ '@value': 1 }], 'a term that looks like a compact IRI is a term first');
  const [h] = await exp({ ex: 'http://ex.example/', 'ex:name': { '@type': '@id' } }, { 'ex:name': 'http://z.example/' });
  assert.deepEqual(h?.['http://ex.example/name'], [{ '@id': 'http://z.example/' }], 'with no @id the compact IRI is expanded');
  const [i] = await exp({ '@vocab': V, '_:b': { '@type': '@id' } }, { '_:b': 'http://z.example/' });
  assert.equal(i?.[`${V}_:b`] === undefined && i?.['_:b'] === undefined, false, 'a blank-node-looking key is a term under the vocabulary');
  const [j] = await exp({ ex: 'http://ex.example/', a: { '@id': 'ex:a' } }, { a: 1 });
  assert.deepEqual(j?.['http://ex.example/a'], [{ '@value': 1 }]);
  const [k] = await exp({ a: { '@id': 'http://x.example//double' } }, { a: 1 });
  assert.deepEqual(k?.['http://x.example//double'], [{ '@value': 1 }], 'an IRI with // after the colon is not a prefix');
  const [l] = await exp({ a: '_:blank' }, { a: 1 });
  assert.deepEqual(l?.['_:blank'], [{ '@value': 1 }], 'a blank node identifier is a fine IRI mapping');
});

test('a term is a prefix when its IRI ends in a delimiter, or when it says so', async () => {
  const back = async (context: Json, iri: string) => (await compact([{ '@id': 'http://a.example/n', [iri]: [{ '@value': 1 }] }], context))[iri.replace(/^.*[/#]/, '')] ?? null;
  const c = async (context: Json) => (await compact([{ '@id': 'http://a.example/n', 'http://p.example/ns#thing': [{ '@value': 1 }] }], context)) as Record<string, Json>;
  assert.equal((await c({ p: 'http://p.example/ns#' }))['p:thing'], 1, 'a # makes a prefix');
  assert.equal((await c({ p: 'http://p.example/' }))['p:ns#thing'], 1, 'a / makes a prefix');
  assert.equal((await c({ p: 'http://p.example/ns' }))['http://p.example/ns#thing'], 1, 'a plain word does not');
  assert.equal((await c({ p: { '@id': 'http://p.example/ns#' } }))['http://p.example/ns#thing'], 1, 'an expanded definition is not a prefix unless it says so');
  assert.equal((await c({ p: { '@id': 'http://p.example/ns#', '@prefix': true } }))['p:thing'], 1);
  assert.equal((await c({ p: { '@id': 'http://p.example/ns' , '@prefix': true } }))['p:#thing'], 1, 'a prefix by choice');
  assert.equal((await c({ p: 'http://p.example/ns#', 'p:x': { '@id': 'http://q.example/' } }))['p:thing'], 1, 'a term with a colon is not a prefix');
  assert.equal(await back({ p: { '@id': 'http://p.example/ns#', '@prefix': false } }, 'http://p.example/ns#thing'), null);
  await refuse({ p: { '@id': 'http://p.example/ns#', '@prefix': 'yes' } }, 'invalid-term', /@prefix must be true or false/);
});

test('expandIri: keywords, terms, compact IRIs, blank nodes, absolute IRIs, the vocabulary and the base', () => {
  const t = (id: string, prefix = false, extra = {}) => ({ id, prefix, ...extra });
  const ctx: Context = {
    terms: new Map<string, ReturnType<typeof t> | null>([['ex', t('http://ex.example/', true)], ['np', t('http://np.example/', false)], ['name', t('http://x.example/name')], ['gone', null], ['http', t('http://hijack.example/', true)]]),
    vocab: 'http://v.example/',
    base: 'http://b.example/dir/',
  };
  assert.equal(expandIri(ctx, '@id'), '@id');
  assert.equal(expandIri(ctx, '@whatever', { vocab: true }), '@whatever', 'anything with an @ is left alone');
  assert.equal(expandIri(ctx, 'name', { vocab: true }), 'http://x.example/name');
  assert.equal(expandIri(ctx, 'name'), 'http://b.example/dir/name', 'terms only count in the vocabulary position');
  assert.equal(expandIri(ctx, 'gone', { vocab: true }), undefined, 'a blocked term expands to nothing');
  assert.equal(expandIri(ctx, 'ex:thing'), 'http://ex.example/thing');
  assert.equal(expandIri(ctx, 'ex:thing', { vocab: true }), 'http://ex.example/thing');
  assert.equal(expandIri(ctx, 'np:thing'), 'np:thing', 'a term that is not a prefix is not used as one; it is then an absolute IRI');
  assert.equal(expandIri(ctx, 'urn:isbn:1'), 'urn:isbn:1');
  assert.equal(expandIri(ctx, 'http://x.example/a'), 'http://x.example/a', '// after the colon means it is already an IRI');
  assert.equal(expandIri(ctx, 'http://x.example/a', { vocab: true }), 'http://x.example/a');
  assert.equal(expandIri(ctx, '_:b1'), '_:b1');
  assert.equal(expandIri(ctx, '_:b1', { vocab: true }), '_:b1');
  assert.equal(expandIri(ctx, 'plain', { vocab: true }), 'http://v.example/plain');
  assert.equal(expandIri(ctx, 'plain'), 'http://b.example/dir/plain');
  assert.equal(expandIri(ctx, '../up'), 'http://b.example/up');
  assert.equal(expandIri(ctx, ':odd', { vocab: true }), 'http://v.example/:odd', 'a leading colon is not a prefix');
  assert.equal(expandIri(ctx, 'a b:c', { vocab: true }), 'http://v.example/a b:c', 'not an absolute IRI, so under the vocabulary');
  assert.equal(expandIri({ terms: new Map() }, 'plain'), 'plain', 'no base, no vocabulary: unchanged');
  assert.equal(expandIri({ terms: new Map() }, 'plain', { vocab: true }), 'plain');
  assert.equal(expandIri({ terms: new Map(), base: 'not a base' }, 'plain'), 'plain', 'an unusable base leaves it as it was');
  assert.equal(expandIri({ terms: new Map(), vocab: 'http://v.example/', base: 'http://b.example/' }, 'x', { vocab: true }), 'http://v.example/x', 'the base is for identifiers, not for properties');
  assert.equal(expandIri({ terms: new Map(), vocab: 'http://v.example/', base: 'http://b.example/' }, 'x'), 'http://b.example/x', 'the vocabulary is for properties, not for identifiers');
});

test('protected terms cannot be given another meaning by a later context, and a null context cannot drop them', async () => {
  const protectedCtx: Json = { '@protected': true, '@vocab': V, to: { '@id': 'http://x.example/to', '@type': '@id' }, id: '@id' };
  const loader = new ContextLoader({ documents: { 'https://ex.example/p': { '@context': protectedCtx } } });
  const run = (later: Json) => exp(['https://ex.example/p', later], { to: 'http://z.example/' }, { loader });
  await assert.rejects(run({ to: 'http://evil.example/to' }), fails('protected-term-redefinition', /to is protected and cannot be redefined/));
  await assert.rejects(run({ to: { '@id': 'http://x.example/to' } }), fails('protected-term-redefinition'), 'the type is part of the meaning');
  await assert.rejects(run({ to: { '@id': 'http://x.example/to', '@type': '@id', '@container': '@set' } }), fails('protected-term-redefinition'));
  await assert.rejects(run({ to: null }), fails('protected-term-redefinition', /to is protected and cannot be blocked/));
  await assert.rejects(run({ to: { '@id': null } }), fails('protected-term-redefinition', /cannot be blocked/));
  await assert.rejects(run(null), fails('invalid-context-nullification', /a null context would drop the protected term/));
  const [same] = await run({ to: { '@id': 'http://x.example/to', '@type': '@id' }, other: 'http://x.example/other' });
  assert.deepEqual(same?.['http://x.example/to'], [{ '@id': 'http://z.example/' }], 'saying the same thing again is fine');
  const [again] = await run({ to: { '@id': 'http://x.example/to', '@type': '@id', '@protected': false } });
  assert.deepEqual(again?.['http://x.example/to'], [{ '@id': 'http://z.example/' }]);
  await assert.rejects(exp([{ x: { '@id': 'http://x.example/x', '@protected': true } }, { x: 'http://evil.example/x' }]), fails('protected-term-redefinition'), 'one term can be protected on its own');
  await exp([{ x: { '@id': 'http://x.example/x', '@protected': false } }, { x: 'http://other.example/x' }]);
  await exp([{ '@protected': true, x: { '@id': 'http://x.example/x', '@protected': false } }, { x: 'http://other.example/x' }]);
  await exp([{ x: 'http://x.example/x' }, null, { x: 'http://other.example/x' }]);
  await assert.rejects(exp([{ '@protected': true, x: 'http://x.example/x' }, { x: { '@id': 'http://x.example/x', '@prefix': true } }]), fails('protected-term-redefinition'), 'being a prefix is part of the meaning');
  await assert.rejects(exp([{ '@protected': true, x: 'http://x.example/x' }, { '@vocab': V, x: { '@id': 'http://x.example/x', '@type': 'http://t.example/' } }]), fails('protected-term-redefinition'));
  await assert.rejects(exp([{ '@protected': true, x: 'http://x.example/x' }, { x: 'http://x.example/x#other' }]), fails('protected-term-redefinition'));
  await assert.rejects(exp([{ '@protected': true, x: 'http://x.example/x' }, { x: 'http://x.example/x', y: 'x:y' }, { x: 'http://z.example/' }]), fails('protected-term-redefinition'), 'and it stays protected');
});

test('values in expansion: references, vocabulary references, typed values, language, native types, lists, sets and language maps', async () => {
  const ctx: Json = {
    '@vocab': V,
    '@base': 'http://b.example/dir/',
    '@language': 'en',
    ref: { '@id': 'http://x.example/ref', '@type': '@id' },
    voc: { '@id': 'http://x.example/voc', '@type': '@vocab' },
    when: { '@id': 'http://x.example/when', '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' },
    list: { '@id': 'http://x.example/list', '@container': '@list' },
    reflist: { '@id': 'http://x.example/reflist', '@container': '@list', '@type': '@id' },
    set: { '@id': 'http://x.example/set', '@container': '@set' },
    label: { '@id': 'http://x.example/label', '@container': '@language' },
    term: 'http://x.example/Term',
  };
  const [n] = await exp(ctx, {
    ref: ['a', 'http://abs.example/b', '_:b1'],
    voc: ['term', 'Other'],
    when: '2024-01-01T00:00:00Z',
    list: ['x', 1, true],
    reflist: ['p', 'q'],
    set: [1, 2],
    label: { EN: 'one', fr: ['deux', 'trois'], de: null },
    plain: ['s', 2, false, null],
    typed: { '@value': 'v', '@type': 'term' },
    langd: { '@value': 'hi', '@language': 'DE' },
    nolang: { '@value': 'hi' },
  });
  assert.deepEqual(n?.['http://x.example/ref'], [{ '@id': 'http://b.example/dir/a' }, { '@id': 'http://abs.example/b' }, { '@id': '_:b1' }]);
  assert.deepEqual(n?.['http://x.example/voc'], [{ '@id': 'http://x.example/Term' }, { '@id': `${V}Other` }]);
  assert.deepEqual(n?.['http://x.example/when'], [{ '@value': '2024-01-01T00:00:00Z', '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' }], 'a typed term gets no language');
  assert.deepEqual(n?.['http://x.example/list'], [{ '@list': [{ '@value': 'x', '@language': 'en' }, { '@value': 1 }, { '@value': true }] }], 'only strings take the default language');
  assert.deepEqual(n?.['http://x.example/reflist'], [{ '@list': [{ '@id': 'http://b.example/dir/p' }, { '@id': 'http://b.example/dir/q' }] }]);
  assert.deepEqual(n?.['http://x.example/set'], [{ '@value': 1 }, { '@value': 2 }]);
  assert.deepEqual(n?.['http://x.example/label'], [{ '@value': 'one', '@language': 'en' }, { '@value': 'deux', '@language': 'fr' }, { '@value': 'trois', '@language': 'fr' }]);
  assert.deepEqual(n?.[`${V}plain`], [{ '@value': 's', '@language': 'en' }, { '@value': 2 }, { '@value': false }]);
  assert.deepEqual(n?.[`${V}typed`], [{ '@value': 'v', '@type': 'http://x.example/Term' }]);
  assert.deepEqual(n?.[`${V}langd`], [{ '@value': 'hi', '@language': 'de' }]);
  assert.deepEqual(n?.[`${V}nolang`], [{ '@value': 'hi' }], 'a value object without a language has none, whatever the default');
});

test('a list given as an object, a list of lists, a set object and the term of the property they sit in', async () => {
  const ctx: Json = { '@vocab': V, ref: { '@id': 'http://x.example/ref', '@type': '@id' }, ls: { '@id': 'http://x.example/ls', '@container': '@list' } };
  const [n] = await exp(ctx, {
    ref: { '@list': ['http://a.example/1', 'http://a.example/2'] },
    p: { '@list': [] },
    q: { '@list': 'one' },
    r: { '@set': ['a', 'b'] },
    rr: { '@set': 'x' },
    s: [{ '@set': ['c'] }, 'd'],
    set2: { '@set': [] },
    ls: [['x', 'y'], ['z'], 'w'],
  });
  assert.deepEqual(n?.['http://x.example/ref'], [{ '@list': [{ '@id': 'http://a.example/1' }, { '@id': 'http://a.example/2' }] }], 'the property still says its members are references');
  assert.deepEqual(n?.[`${V}p`], [{ '@list': [] }], 'an empty list is kept');
  assert.deepEqual(n?.[`${V}q`], [{ '@list': [{ '@value': 'one' }] }]);
  assert.deepEqual(n?.[`${V}r`], [{ '@value': 'a' }, { '@value': 'b' }], 'a set object is only a way of writing its members');
  assert.deepEqual(n?.[`${V}rr`], [{ '@value': 'x' }]);
  assert.deepEqual(n?.[`${V}s`], [{ '@value': 'c' }, { '@value': 'd' }]);
  assert.equal(n?.[`${V}set2`], undefined, 'nothing to say, so nothing said');
  assert.deepEqual(n?.['http://x.example/ls'], [{ '@list': [{ '@list': [{ '@value': 'x' }, { '@value': 'y' }] }, { '@list': [{ '@value': 'z' }] }, { '@value': 'w' }] }], 'JSON-LD 1.1 keeps a list inside a list');
});

test('a set or a list in a document with a set at the top is read the way the spec says', async () => {
  assert.deepEqual(await expand({ '@context': { '@vocab': V }, '@set': [{ '@id': 'http://a.example/1', p: 1 }, { '@id': 'http://a.example/2' }, { '@value': 'x' }, { '@list': [1] }, {}] } as Json), [{ '@id': 'http://a.example/1', [`${V}p`]: [{ '@value': 1 }] }]);
  assert.deepEqual(await expand([{ '@list': [1] }, { '@value': 1 }, { '@id': 'http://a.example/2' }, {}, 5, null, 'text'] as Json), [], 'free floating values and bare references are dropped');
});

test('what is free floating in a graph is dropped, and the rest kept', async () => {
  const graph = { '@context': { '@vocab': V }, '@graph': [{ '@id': 'http://a.example/bare' }, { '@value': 'x' }, { '@list': [1] }, { '@id': 'http://a.example/n', p: 1 }, {}] } as Json;
  assert.deepEqual(await expand(graph), [{ '@id': 'http://a.example/n', [`${V}p`]: [{ '@value': 1 }] }]);
  const named = { '@context': { '@vocab': V }, '@id': 'http://a.example/g', '@graph': [{ '@id': 'http://a.example/bare' }, { '@id': 'http://a.example/n', p: 1 }] } as Json;
  assert.deepEqual(await expand(named), [{ '@id': 'http://a.example/g', '@graph': [{ '@id': 'http://a.example/n', [`${V}p`]: [{ '@value': 1 }] }] }], 'a named graph keeps its members');
  const mixed = { '@context': { '@vocab': V }, '@id': 'http://a.example/g', p: 1, '@graph': [{ '@id': 'http://a.example/n', q: 1 }] } as Json;
  assert.equal((await expand(mixed))[0]?.['@id'], 'http://a.example/g');
  assert.deepEqual(await expand({ '@context': { '@vocab': V }, '@id': 'http://a.example/n' } as Json), [], 'a node with only an id says nothing');
  assert.deepEqual(await expand({ '@context': { '@vocab': V }, '@id': 'http://a.example/n', p: null } as Json), []);
  assert.deepEqual(await expand({ '@context': { '@vocab': V }, p: 1 } as Json), [{ [`${V}p`]: [{ '@value': 1 }] }], 'a node without an id is kept');
  assert.deepEqual(await expand({ '@context': { '@vocab': V }, '@type': 'T' } as Json), [{ '@type': [`${V}T`] }]);
});

test('keywords: aliases, @type read first, @index ignored, and what is invalid or unsupported is refused with a reason', async () => {
  const [a] = await expand({ '@context': { '@vocab': V, ident: '@id', kind: '@type', Thing: 'http://x.example/Thing' }, ident: 'http://a.example/n', kind: ['Thing', 'Other'], p: 1 } as Json);
  assert.deepEqual(a, { '@type': ['http://x.example/Thing', `${V}Other`], '@id': 'http://a.example/n', [`${V}p`]: [{ '@value': 1 }] });
  assert.deepEqual(Object.keys(a ?? {})[0], '@type', 'the type comes first');
  const [b] = await exp({ '@vocab': V, Local: 'http://x.example/Local' }, { '@type': 'Local', p: { '@id': 'http://a.example/m', '@type': 'Local', q: 1 }, '@index': 'ignored' });
  assert.deepEqual(b?.['@type'], ['http://x.example/Local']);
  const bad = (doc: Record<string, Json>, c: string, message: RegExp) => assert.rejects(exp({ '@vocab': V }, doc), fails(c, message), JSON.stringify(doc));
  await bad({ '@id': 5 }, 'invalid-id', /@id must be a string/);
  await bad({ '@type': 5 }, 'invalid-type', /@type must be a string or strings/);
  await bad({ '@type': ['T', 5] }, 'invalid-type', /@type must be a string or strings/);
  await bad({ '@foo': 1 }, 'invalid-keyword', /@foo is not a keyword/);
  await bad({ '@nest': {} }, 'unsupported', /@nest is not supported/);
  await bad({ '@reverse': {} }, 'unsupported', /@reverse is not supported/);
  await bad({ '@included': [] }, 'unsupported', /@included is not supported/);
  await bad({ '@json': 1 }, 'unsupported', /@json is not supported/);
  await bad({ '@import': 'x' }, 'unsupported', /@import is not supported/);
  await bad({ '@direction': 'ltr' }, 'unsupported', /@direction is not supported/);
  await bad({ '@language': 'en' }, 'invalid-value-object', /@language is only valid in a value object/);
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 1, '@id': 'http://a.example/x' } } as Json), fails('invalid-value-object', /a value object cannot have @id/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 1, q: 1 } } as Json), fails('invalid-value-object', new RegExp(`a value object cannot have ${V}q`)));
  await assert.rejects(expand({ '@context': { '@vocab': V, gone: null }, p: { '@value': 1, gone: 1 } } as Json), fails('invalid-value-object', /a value object cannot have that key/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': { a: 1 } } } as Json), fails('invalid-value-object', /@value must be a scalar/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': [1] } } as Json), fails('invalid-value-object', /@value must be a scalar/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 'x', '@type': ['http://t.example/'] } } as Json), fails('invalid-typed-value', /a value object has one @type/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 'x', '@language': 5 } } as Json), fails('invalid-language', /@language must be a string/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 'x', '@language': 'en', '@type': 'http://t.example/' } } as Json), fails('invalid-value-object', /a value object has a language or a type, not both/));
  await assert.rejects(expand({ '@context': { '@vocab': V }, p: { '@value': 5, '@language': 'en' } } as Json), fails('invalid-language-tagged-value', /only a string has a language/));
  await assert.rejects(expand({ '@context': { '@vocab': V, l: { '@id': 'http://x.example/l', '@container': '@language' } }, l: { en: 5 } } as Json), fails('invalid-language-map', /a language map has strings/));
  await assert.rejects(expand(5 as unknown as Json), fails('invalid-document', /a JSON-LD document is an object or an array/));
  await assert.rejects(expand(null as unknown as Json), fails('invalid-document'));
  const [typed] = await exp({ '@vocab': V, T: 'http://x.example/T' }, { p: { '@value': 'x', '@type': 'T', '@index': 'i' } });
  assert.deepEqual(typed?.[`${V}p`], [{ '@value': 'x', '@type': 'http://x.example/T' }]);
  const [none] = await exp({ '@vocab': V }, { p: [{ '@value': null }, { '@value': 'kept' }, null] });
  assert.deepEqual(none?.[`${V}p`], [{ '@value': 'kept' }], 'a null value object is nothing');
  assert.deepEqual(await expand({ '@value': 'x' } as Json), []);
});

test('properties that mean the same IRI are merged in key order, and unusable ones are dropped', async () => {
  const [n] = await exp({ '@vocab': V, b: 'http://x.example/same', a: 'http://x.example/same', c: 'http://x.example/c' }, { b: 'from b', c: 'c1', a: 'from a', 'http://x.example/same': 'full' });
  assert.deepEqual(n?.['http://x.example/same'], [{ '@value': 'from a' }, { '@value': 'from b' }, { '@value': 'full' }], 'keys are read in lexicographic order');
  const [m] = await exp({ ex: 'http://ex.example/', gone: null, rel: { '@id': 'http://x.example/rel' } }, { 'ex:ok': 1, gone: 2, undefinedterm: 3, 'bad term': 4, rel: [] });
  assert.deepEqual(Object.keys(m ?? {}).sort(), ['@id', 'http://ex.example/ok']);
  const [k] = await exp({ '@vocab': V }, { '_:blank': 1, 'urn:x:y': 2, 'http://x.example/z': [3, 4] });
  assert.deepEqual(Object.keys(k ?? {}).sort(), ['@id', '_:blank', 'http://x.example/z', 'urn:x:y']);
  assert.deepEqual(k?.['http://x.example/z'], [{ '@value': 3 }, { '@value': 4 }]);
});

test('a document is expanded node by node: arrays, non-objects, and a context on a nested node', async () => {
  const out = await expand([{ '@id': 'http://a.example/1', 'http://x.example/p': 1 }, 5, 'x', null, [1], { '@id': 'http://a.example/2', 'http://x.example/p': 2 }] as Json);
  assert.deepEqual(out.map((n) => n['@id']), ['http://a.example/1', 'http://a.example/2']);
  const [n] = await expand({ '@context': { '@vocab': V }, '@id': 'http://a.example/n', child: { '@context': { '@vocab': 'http://other.example/' }, '@id': 'http://a.example/c', q: 1 }, sibling: { '@id': 'http://a.example/s', r: 1 } } as Json);
  const child = (n?.[`${V}child`] as Record<string, Json>[])[0]!;
  assert.deepEqual(child['http://other.example/q'], [{ '@value': 1 }], 'a nested context applies to its node');
  const sibling = (n?.[`${V}sibling`] as Record<string, Json>[])[0]!;
  assert.deepEqual(sibling[`${V}r`], [{ '@value': 1 }], 'and not beyond it');
});

test('limits are exact: a document at the limit passes, one over it is refused', async () => {
  const chain = (n: number): Json => {
    let node: Json = { '@id': 'http://a.example/leaf', 'http://x.example/p': 1 };
    for (let i = 0; i < n; i++) node = { '@id': `http://a.example/${i}`, 'http://x.example/c': node };
    return node;
  };
  assert.equal((await expand(chain(3), { limits: { maxDepth: 3 } })).length, 1, 'four nodes nest three levels');
  await assert.rejects(expand(chain(4), { limits: { maxDepth: 3 } }), fails('too-deep', /the document nests deeper than 3/));
  assert.equal((await expand(chain(3), { limits: { maxNodes: 4 } })).length, 1);
  await assert.rejects(expand(chain(3), { limits: { maxNodes: 3 } }), fails('too-large', /the document has more than 3 nodes/));
  let arrays: Json = 'x';
  for (let i = 0; i < 40; i++) arrays = [arrays];
  await assert.rejects(expand({ '@id': 'http://a.example/n', 'http://x.example/p': arrays } as Json), fails('too-deep'), 'arrays inside arrays count as depth');
  const shallow: Json = [[[['x']]]];
  assert.equal(((await expand({ '@id': 'http://a.example/n', 'http://x.example/p': shallow } as Json))[0]?.['http://x.example/p'] as Json[]).length, 1, 'a few levels are fine');
  assert.equal((await expand(chain(3), { limits: { maxDepth: 3, maxNodes: 4, maxTerms: 1, maxContextDepth: 1 } })).length, 1);
});

// ------------------------------------------------------------ compaction, in detail

const N = 'http://a.example/n';
const node = (props: Record<string, Json>, extra: Record<string, Json> = {}) => ({ '@id': N, ...extra, ...props }) as Record<string, Json>;
const comp = (expanded: Record<string, Json>[], context: Json, o: Parameters<typeof compact>[2] = {}) => compact(expanded, context, o) as Promise<Record<string, Json>>;

test('property names: an exact term, the shortest one, the vocabulary, a compact IRI, or the whole IRI', async () => {
  const P = 'http://x.example/prop';
  const one = (context: Json, iri = P) => comp([node({ [iri]: [{ '@value': 1 }] })], context);
  assert.equal((await one({ prop: P }))['prop'], 1);
  assert.equal((await one({ zz: P, aa: P }))['aa'], 1, 'among equals the alphabetically first');
  assert.equal((await one({ longer: P, ab: P }))['ab'], 1, 'the shortest');
  assert.equal((await one({ zz: P, aa: P, 'a': P }))['a'], 1);
  assert.equal((await one({ typed: { '@id': P, '@type': '@id' }, plain: P }))['plain'], 1, 'a term with a type or container is not the plain name');
  assert.equal((await one({ typed: { '@id': P, '@type': '@id' } }))[P], 1, 'so with only that one the whole IRI is used');
  assert.deepEqual((await one({ ctr: { '@id': P, '@container': '@set' } }))['ctr'], [1], 'a set term takes a single value, in an array');
  assert.equal((await one({ ctr: { '@id': P, '@container': '@language' } }))[P], 1, 'a language map does not take a plain value');
  assert.equal((await one({ ctr: { '@id': P, '@container': '@list' } }))[P], 1, 'nor does a list term');
  assert.equal((await one({ '@vocab': 'http://x.example/' }))['prop'], 1);
  assert.equal((await one({ '@vocab': 'http://x.example/prop' }))[P], 1, 'the vocabulary itself is not a name');
  assert.equal((await one({ '@vocab': 'http://x.example/', prop: 'http://other.example/prop' }, P))['prop'], undefined, 'a name that is another term is not used');
  assert.equal((await one({ '@vocab': 'http://x.example/' }, 'http://x.example/a:b'))['http://x.example/a:b'], 1, 'a vocabulary name with a colon would read as a compact IRI');
  assert.equal((await one({ ex: 'http://x.example/' }))['ex:prop'], 1);
  assert.equal((await one({ ex: 'http://x.example/', e: 'http://x.example/' }))['e:prop'], 1, 'the shortest compact IRI');
  assert.equal((await one({ ey: 'http://x.example/', ex: 'http://x.example/' }))['ex:prop'], 1, 'then the first alphabetically');
  assert.equal((await one({ ex: 'http://x.example/', 'ex:prop': 'http://other.example/p' }))['ex:prop'], undefined, 'a compact IRI that is a term is not used');
  assert.equal((await one({ ex: { '@id': 'http://x.example/' } }))[P], 1, 'a term that is not a prefix is not used as one');
  assert.equal((await one({ ex: 'http://x.example/prop' }, 'http://x.example/prop'))['ex'], 1);
  assert.equal((await one({ ex: 'http://x.example/prop/' }, 'http://x.example/prop/'))['ex'], 1, 'a prefix that is exactly the IRI is the plain name, never ex:');
  assert.equal((await one({ ex: 'http://x.example/prop/' }, 'http://x.example/prop/'))['ex:'], undefined);
  assert.equal((await one({}))[P], 1);
  const keywords = await comp([node({}, { '@type': ['http://x.example/T'] })], { 'tt': '@type', t: '@type', ident: '@id', id: '@id', T: 'http://x.example/T' });
  assert.deepEqual([keywords['t'], keywords['id'], keywords['@id']], ['T', N, undefined], 'keyword aliases: the shortest wins');
  const same = await comp([node({}, { '@type': ['http://x.example/T'] })], { b: '@id', a: '@id', y: '@type', x: '@type' });
  assert.deepEqual([same['a'], same['x']], [N, 'http://x.example/T'], 'ties go to the alphabetically first alias');
});

test('values pick the term that fits them best; the closest fit wins, then the shorter name, then the alphabetically first', async () => {
  const P = 'http://x.example/p';
  const ctx: Json = {
    plain: P,
    ref: { '@id': P, '@type': '@id' },
    dt: { '@id': P, '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' },
    list: { '@id': P, '@container': '@list' },
    lang: { '@id': P, '@container': '@language' },
  };
  const one = async (value: Json) => comp([node({ [P]: [value] })], ctx);
  assert.equal((await one({ '@value': 'x' }))['plain'], 'x');
  assert.equal((await one({ '@id': 'http://z.example/' }))['ref'], 'http://z.example/', 'a reference to a term that coerces references');
  assert.equal((await one({ '@value': 'x', '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' }))['dt'], 'x');
  assert.deepEqual((await one({ '@value': 'x', '@type': 'http://other.example/T' }))['plain'], { '@value': 'x', '@type': 'http://other.example/T' }, 'a type that no term has stays on the value');
  assert.deepEqual((await one({ '@list': [{ '@value': 'a' }, { '@value': 'b' }] }))['list'], ['a', 'b']);
  assert.deepEqual((await one({ '@value': 'bonjour', '@language': 'fr' }))['lang'], { fr: 'bonjour' });
  assert.deepEqual((await one({ '@value': 5 }))['plain'], 5);
  assert.deepEqual((await one({ '@value': true }))['plain'], true);
  const typedOnly = await comp([node({ [P]: [{ '@value': 'x' }] })], { dt: { '@id': P, '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' } });
  assert.deepEqual(typedOnly[P], 'x', 'a value without a type does not fit a typed term, so the IRI is the name');
  const langOnly = await comp([node({ [P]: [{ '@value': 'x' }] })], { lang: { '@id': P, '@container': '@language' } });
  assert.deepEqual(langOnly[P], 'x', 'a value without a language does not fit a language map');
  const listOnly = await comp([node({ [P]: [{ '@value': 'x' }] })], { list: { '@id': P, '@container': '@list' } });
  assert.deepEqual(listOnly[P], 'x', 'a value that is not a list does not fit a list term');
  const refOnTyped = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { dt: { '@id': P, '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' } });
  assert.deepEqual(refOnTyped[P], { '@id': 'http://z.example/' }, 'a reference does not fit a date term');
  const refOnLang = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { lang: { '@id': P, '@container': '@language' } });
  assert.deepEqual(refOnLang[P], { '@id': 'http://z.example/' });
  const refOnList = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { list: { '@id': P, '@container': '@list' } });
  assert.deepEqual(refOnList[P], { '@id': 'http://z.example/' });
  const langOnTyped = await comp([node({ [P]: [{ '@value': 'x', '@language': 'en' }] })], { dt: { '@id': P, '@type': 'http://www.w3.org/2001/XMLSchema#dateTime' } });
  assert.deepEqual(langOnTyped[P], { '@value': 'x', '@language': 'en' }, 'a language-tagged string does not fit a typed term');
  const valueOnLang = await comp([node({ [P]: [{ '@value': 'x', '@type': 'http://other.example/T' }] })], { lang: { '@id': P, '@container': '@language' } });
  assert.deepEqual(valueOnLang[P], { '@value': 'x', '@type': 'http://other.example/T' });
  const bestOf = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { plain: P, ref: { '@id': P, '@type': '@id' } });
  assert.equal(bestOf['ref'], 'http://z.example/', 'the term made for references beats the plain one');
  const lengths = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { rrr: { '@id': P, '@type': '@id' }, rr: { '@id': P, '@type': '@id' } });
  assert.equal(lengths['rr'], 'http://z.example/');
  const alpha = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { rb: { '@id': P, '@type': '@id' }, ra: { '@id': P, '@type': '@id' } });
  assert.equal(alpha['ra'], 'http://z.example/');
  const alpha2 = await comp([node({ [P]: [{ '@id': 'http://z.example/' }] })], { ra: { '@id': P, '@type': '@id' }, rb: { '@id': P, '@type': '@id' } });
  assert.equal(alpha2['ra'], 'http://z.example/', 'whichever order the terms were defined in');
  const scoring = await comp([node({ [P]: [{ '@value': 'x' }] })], { typed: { '@id': P, '@type': 'http://other.example/T' }, plain: P });
  assert.equal(scoring['plain'], 'x', 'a plain value is not squeezed into a typed term');
  const loose = await comp([node({ [P]: [{ '@value': 'x', '@type': 'http://other.example/T' }] })], { plain: P });
  assert.deepEqual(loose['plain'], { '@value': 'x', '@type': 'http://other.example/T' }, 'a term with no type takes a typed value, keeping the type on it');
  const vocabRef = await comp([node({ [P]: [{ '@id': 'http://x.example/Term' }] })], { v: { '@id': P, '@type': '@vocab' }, '@vocab': 'http://x.example/' });
  assert.equal(vocabRef['v'], 'Term', 'a vocabulary reference is shortened like a type');
  const mix = await comp([node({ [P]: [{ '@id': 'http://z.example/' }, { '@value': 'x' }] })], { ref: { '@id': P, '@type': '@id' }, plain: P });
  assert.deepEqual([mix['ref'], mix['plain']], ['http://z.example/', 'x'], 'each value picks its own term');
});

test('language maps, lists, sets and defaults when compacting', async () => {
  const P = 'http://x.example/p';
  const lang = { '@id': P, '@container': '@language' };
  const maps = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }, { '@value': 'b', '@language': 'en' }, { '@value': 'c', '@language': 'fr' }, { '@value': 'd', '@language': 'en' }] })], { l: lang });
  assert.deepEqual(maps['l'], { en: ['a', 'b', 'd'], fr: 'c' });
  const mixed = await comp([node({ [P]: [{ '@value': 'plain' }, { '@value': 'a', '@language': 'en' }] })], { l: lang, p: P });
  assert.deepEqual([mixed['p'], mixed['l']], ['plain', { en: 'a' }], 'plain and tagged values under the same property go to different terms');
  const dflt = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }, { '@value': 'b', '@language': 'fr' }] })], { '@language': 'en', p: P });
  assert.deepEqual(dflt['p'], ['a', { '@value': 'b', '@language': 'fr' }], 'the default language is dropped, others kept');
  const dfltTyped = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }] })], { '@language': 'en', p: { '@id': P, '@type': '@id' }, q: P });
  assert.deepEqual(dfltTyped['q'], 'a');
  const lst = await comp([node({ [P]: [{ '@list': [{ '@value': 'a' }, { '@id': 'http://z.example/' }] }] })], { l: { '@id': P, '@container': '@list' } });
  assert.deepEqual(lst['l'], ['a', { '@id': 'http://z.example/' }]);
  const lstRefs = await comp([node({ [P]: [{ '@list': [{ '@id': 'http://z.example/1' }, { '@id': 'http://z.example/2' }] }] })], { l: { '@id': P, '@container': '@list', '@type': '@id' } });
  assert.deepEqual(lstRefs['l'], ['http://z.example/1', 'http://z.example/2'], 'items of a list use the list term\'s type');
  const lstNo = await comp([node({ [P]: [{ '@list': [{ '@value': 'a' }] }] })], { p: P });
  assert.deepEqual(lstNo['http://x.example/p'] ?? lstNo['p'], { '@list': ['a'] }, 'with no list term the list object is kept');
  const lstNested = await comp([node({ [P]: [{ '@list': [{ '@list': [{ '@value': 1 }] }, { '@value': 2 }] }] })], { l: { '@id': P, '@container': '@list' } });
  assert.deepEqual(lstNested['l'], [{ '@list': [1] }, 2], 'a list inside a list stays a list object');
  const empty = await comp([node({ [P]: [{ '@list': [] }] })], { l: { '@id': P, '@container': '@list' } });
  assert.deepEqual(empty['l'], []);
  const set = await comp([node({ [P]: [{ '@value': 'a' }] })], { s: { '@id': P, '@container': '@set' } });
  assert.deepEqual(set['s'], ['a'], 'a set term keeps a single value in an array');
  const set2 = await comp([node({ [P]: [{ '@value': 'a' }] })], { s: { '@id': P, '@container': '@set' } }, { compactArrays: false });
  assert.deepEqual(set2['s'], ['a']);
  const two = await comp([node({ [P]: [{ '@value': 'a' }, { '@value': 'b' }] })], { s: P });
  assert.deepEqual(two['s'], ['a', 'b']);
  const arr = await comp([node({ [P]: [{ '@value': 'a' }] })], { s: P }, { compactArrays: false });
  assert.deepEqual(arr['s'], ['a'], 'compactArrays false keeps every value in an array');
  const arrT = await comp([node({}, { '@type': ['http://x.example/T'] })], { T: 'http://x.example/T' }, { compactArrays: false });
  assert.deepEqual(arrT['@type'], ['T']);
  const types = await comp([node({}, { '@type': ['http://x.example/T', 'http://x.example/U'] })], { '@vocab': 'http://x.example/' });
  assert.deepEqual(types['@type'], ['T', 'U']);
  const one = await comp([node({}, { '@type': ['http://x.example/T'] })], { '@vocab': 'http://x.example/' });
  assert.equal(one['@type'], 'T');
});

test('values with types, references and nodes compact the way their term says', async () => {
  const P = 'http://x.example/p';
  const XSD = 'http://www.w3.org/2001/XMLSchema#';
  const typed = await comp([node({ [P]: [{ '@value': '5', '@type': `${XSD}integer` }] })], { xsd: XSD, p: P });
  assert.deepEqual(typed['p'], { '@value': '5', '@type': 'xsd:integer' }, 'the type of a value is a compact IRI');
  const refs = await comp([node({ [P]: [{ '@id': 'http://z.example/1' }] })], { p: P });
  assert.deepEqual(refs['p'], { '@id': 'http://z.example/1' });
  const aliased = await comp([node({ [P]: [{ '@id': 'http://z.example/1' }] })], { p: P, ident: '@id' });
  assert.deepEqual(aliased['p'], { ident: 'http://z.example/1' }, 'the alias for @id is used');
  assert.deepEqual(aliased['ident'], N);
  const vocab = await comp([node({ [P]: [{ '@id': 'http://x.example/Term' }] })], { '@vocab': 'http://x.example/', p: { '@id': P, '@type': '@vocab' } });
  assert.equal(vocab['p'], 'Term');
  const nodes = await comp([node({ [P]: [{ '@id': 'http://z.example/1', 'http://x.example/q': [{ '@value': 1 }] }] })], { p: P, q: 'http://x.example/q' });
  assert.deepEqual(nodes['p'], { '@id': 'http://z.example/1', q: 1 });
  const ids = await comp([node({ [P]: [{ '@id': 'http://x.example/Term' }] })], { '@vocab': 'http://x.example/', p: { '@id': P, '@type': '@id' } });
  assert.equal(ids['p'], 'http://x.example/Term', 'an id is never shortened');
  const merged = await comp([node({ [P]: [{ '@value': 'a' }, { '@id': 'http://z.example/1' }, { '@value': 'b' }] })], { p: P, ref: { '@id': P, '@type': '@id' } });
  assert.deepEqual(merged['p'], ['a', 'b']);
  assert.equal(merged['ref'], 'http://z.example/1');
});

test('the whole expanded document goes back: @id, @type, @graph, several nodes and the context itself', async () => {
  const context: Json = { '@vocab': 'http://x.example/', ident: '@id', kind: '@type', graph: '@graph' };
  const [a, b] = [{ '@id': 'http://a.example/1', '@type': ['http://x.example/T'], 'http://x.example/p': [{ '@value': 1 }] }, { '@id': 'http://a.example/2' }];
  const one = await comp([a as Record<string, Json>], context);
  assert.deepEqual(one, { '@context': context, ident: 'http://a.example/1', kind: 'T', p: 1 });
  const several = await comp([a as Record<string, Json>, b as Record<string, Json>], context);
  assert.deepEqual(several, { '@context': context, graph: [{ ident: 'http://a.example/1', kind: 'T', p: 1 }, { ident: 'http://a.example/2' }] });
  const plain = await comp([a as Record<string, Json>, b as Record<string, Json>], {});
  assert.deepEqual(Object.keys(plain), ['@context', '@graph']);
  const named = await comp([{ '@id': 'http://a.example/g', '@graph': [{ '@id': 'http://a.example/1', 'http://x.example/p': [{ '@value': 1 }] }] }], context);
  assert.deepEqual(named, { '@context': context, ident: 'http://a.example/g', graph: [{ ident: 'http://a.example/1', p: 1 }] });
  assert.deepEqual(await comp([], {}), { '@context': {}, '@graph': [] });
  assert.deepEqual(Object.keys(await comp([{ 'http://x.example/p': [{ '@value': 1 }] }], {})), ['@context', 'http://x.example/p'], 'a node without an id');
  await assert.rejects(comp([a as Record<string, Json>], { x: { '@id': 'http://x.example/x', '@type': '@json' } }), fails('unsupported'));
});

test('compaction does not trip over names that exist on every object, and refuses what it cannot safely name', async () => {
  const P = 'http://x.example/';
  const names = ['constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', '__defineGetter__'];
  for (const name of names) {
    const out = await comp([node({ [`${P}${name}`]: [{ '@value': 'v' }, { '@value': 'w' }] })], { '@vocab': P });
    assert.deepEqual(Object.keys(out).filter((k) => k !== '@context' && k !== '@id'), [name === 'constructor' ? `${P}constructor` : name], name);
    assert.deepEqual(out[name === 'constructor' ? `${P}constructor` : name], ['v', 'w'], `${name} holds its values and nothing inherited`);
  }
  const proto = await comp([node({ [`${P}__proto__`]: [{ '@value': 'v' }], [`${P}prototype`]: [{ '@value': 'v' }] })], { '@vocab': P });
  assert.deepEqual(Object.keys(proto).sort(), ['@context', '@id', `${P}__proto__`, `${P}prototype`], 'names that could be prototype keys stay full IRIs');
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  const lang = { '@id': `${P}n`, '@container': '@language' };
  for (const tag of ['constructor', '__proto__', 'toString', 'a b', '', 'x'.repeat(9), 'en_US']) {
    const out = await comp([node({ [`${P}n`]: [{ '@value': 'v', '@language': tag }] })], { n: lang });
    const map = out['n'] as Record<string, Json> | undefined;
    if (map !== undefined) {
      assert.deepEqual(Object.keys(map), [tag], tag);
      assert.equal(Object.getPrototypeOf(map), Object.prototype);
    } else assert.deepEqual(out[`${P}n`], { '@value': 'v', '@language': tag }, `${tag}: an odd language stays on the value`);
    assert.equal(Object.getPrototypeOf(out), Object.prototype, tag);
  }
  const two = await comp([node({ [`${P}n`]: [{ '@value': 'a', '@language': 'toString' }, { '@value': 'b', '@language': 'toString' }, { '@value': 'c', '@language': 'en-GB' }] })], { n: lang });
  assert.deepEqual(two['n'], { toString: ['a', 'b'], 'en-GB': 'c' });
  const valueOf = await comp([node({ [`${P}n`]: [{ '@value': 'a', '@language': 'valueOf' }, { '@value': 'b', '@language': 'valueOf' }] })], { n: lang });
  assert.deepEqual(valueOf['n'], { valueOf: ['a', 'b'] });
});

test('hostile documents cannot exhaust the stack while compacting or expanding', async () => {
  let deep: Record<string, Json> = { '@id': 'http://a.example/0' };
  for (let i = 1; i < 200; i++) deep = { '@id': `http://a.example/${i}`, 'http://x.example/p': [deep] };
  await assert.rejects(comp([deep], {}), fails('too-deep'));
  assert.equal((await comp([deep], {}, { limits: { maxDepth: 1000 } }))['@id'], 'http://a.example/199');
  let lists: Json = { '@value': 1 };
  for (let i = 0; i < 100; i++) lists = { '@list': [lists] };
  await assert.rejects(comp([node({ 'http://x.example/p': [lists] })], {}), fails('too-deep'));
  const wide = Array.from({ length: 30 }, (_, i) => ({ '@id': `http://a.example/${i}` }));
  await assert.rejects(comp(wide, {}, { limits: { maxNodes: 10 } }), fails('too-large'));
  assert.equal(((await comp(wide, {}, { limits: { maxNodes: 30 } }))['@graph'] as Json[]).length, 30);
  let nested: Json = 'http://a.example/x';
  for (let i = 0; i < 100_000; i++) nested = [nested];
  await assert.rejects(expand({ '@context': nested, '@id': 'http://a.example/n' } as Json), fails('context-depth'));
  await assert.rejects(expand({ '@id': 'http://a.example/n', 'http://x.example/p': nested } as Json), fails('too-deep'));
});

test('an inherited name in a context is not a term: toString and constructor are ordinary words', async () => {
  const [a] = await exp({ '@vocab': V, a: 'toString' }, { a: 1 });
  assert.deepEqual(a?.[`${V}toString`], [{ '@value': 1 }], 'a term that maps to a plain word means that word under the vocabulary');
  const [b] = await exp({ ex: 'http://ex.example/', c: 'constructor:x' }, { c: 1 });
  assert.deepEqual(b?.['constructor:x'], [{ '@value': 1 }], 'constructor: is just a scheme here');
  await assert.rejects(exp({ a: 'toString' }), fails('invalid-iri'), 'with no vocabulary it is not an IRI');
});

test('a term named like a compact IRI keeps its @id-less meaning, and the top-level context is read once', async () => {
  let loads = 0;
  const loader = new ContextLoader({ allow: ['https://ex.example/c'], fetch: async () => (loads++, { '@context': { '@vocab': V } }) });
  await exp('https://ex.example/c', { p: 1 }, { loader });
  assert.equal(loads, 1);
  const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`t${i}`, `http://x.example/${i}`]));
  assert.equal((await exp(many, {}, { limits: { maxTerms: 8 } })).length, 0, 'a context of exactly the allowed size is not counted twice');
});

// ------------------------------------------------------------ the built-in contexts, the loader and the details of choosing names

test('the built-in ActivityStreams and security contexts give each term its IRI and its coercion', async () => {
  assert.equal(SECURITY, 'https://w3id.org/security/v1');
  assert.equal(AS_PUBLIC, 'https://www.w3.org/ns/activitystreams#Public');
  const AS_NS = 'https://www.w3.org/ns/activitystreams#';
  const XSD = 'http://www.w3.org/2001/XMLSchema#';
  const SEC = 'https://w3id.org/security#';
  const refTerms: [string, string][] = [['url', 'url'], ['href', 'href'], ['inbox', 'http://www.w3.org/ns/ldp#inbox'], ['outbox', 'outbox'], ['actor', 'actor'], ['to', 'to'], ['cc', 'cc'], ['bcc', 'bcc'], ['bto', 'bto'], ['object', 'object'], ['target', 'target'], ['tag', 'tag'], ['icon', 'icon'], ['image', 'image'], ['inReplyTo', 'inReplyTo'], ['attributedTo', 'attributedTo'], ['followers', 'followers'], ['following', 'following'], ['sharedInbox', 'sharedInbox'], ['replies', 'replies']];
  for (const [term, iri] of refTerms) {
    const [n] = await expand({ '@context': AS, id: 'https://a.example/n', [term]: 'https://z.example/x' } as Json);
    assert.deepEqual(n?.[iri.startsWith('http') ? iri : `${AS_NS}${iri}`], [{ '@id': 'https://z.example/x' }], term);
  }
  const dateTerms = ['published', 'updated', 'startTime', 'endTime', 'deleted', 'closed'];
  for (const term of dateTerms) {
    const [n] = await expand({ '@context': AS, id: 'https://a.example/n', [term]: '2024-01-01T00:00:00Z' } as Json);
    assert.deepEqual(n?.[`${AS_NS}${term}`], [{ '@value': '2024-01-01T00:00:00Z', '@type': `${XSD}dateTime` }], term);
  }
  for (const term of ['totalItems', 'width', 'height']) {
    const [n] = await expand({ '@context': AS, id: 'https://a.example/n', [term]: 3 } as Json);
    assert.deepEqual(n?.[`${AS_NS}${term}`], [{ '@value': 3, '@type': `${XSD}nonNegativeInteger` }], term);
  }
  const [dur] = await expand({ '@context': AS, id: 'https://a.example/n', duration: 'PT5S' } as Json);
  assert.deepEqual(dur?.[`${AS_NS}duration`], [{ '@value': 'PT5S', '@type': `${XSD}duration` }]);
  for (const term of ['name', 'summary']) {
    const [n] = await expand({ '@context': AS, id: 'https://a.example/n', [`${term}Map`]: { en: 'x', DE: ['y'] } } as Json);
    assert.deepEqual(n?.[`${AS_NS}${term}`], [{ '@value': 'x', '@language': 'en' }, { '@value': 'y', '@language': 'de' }], term);
  }
  const [items] = await expand({ '@context': AS, id: 'https://a.example/n', orderedItems: ['https://a.example/1'] } as Json);
  assert.deepEqual(items?.[`${AS_NS}items`], [{ '@list': [{ '@id': 'https://a.example/1' }] }]);
  const key = { id: 'https://a.example/k', type: 'CryptographicKey', owner: 'https://a.example/u', creator: 'https://a.example/c', created: '2024-01-01T00:00:00Z', revoked: '2024-02-01T00:00:00Z', expires: '2025-01-01T00:00:00Z', publicKeyPem: 'PEM' };
  const [k] = await expand({ '@context': SECURITY, ...key } as Json);
  assert.deepEqual(k?.['@type'], [`${SEC}Key`]);
  assert.deepEqual(k?.[`${SEC}owner`], [{ '@id': 'https://a.example/u' }]);
  assert.deepEqual(k?.['http://purl.org/dc/terms/creator'], [{ '@id': 'https://a.example/c' }]);
  assert.deepEqual(k?.['http://purl.org/dc/terms/created'], [{ '@value': '2024-01-01T00:00:00Z', '@type': `${XSD}dateTime` }]);
  assert.deepEqual(k?.[`${SEC}revoked`], [{ '@value': '2024-02-01T00:00:00Z', '@type': `${XSD}dateTime` }]);
  assert.deepEqual(k?.[`${SEC}expiration`], [{ '@value': '2025-01-01T00:00:00Z', '@type': `${XSD}dateTime` }]);
  assert.deepEqual(k?.[`${SEC}publicKeyPem`], [{ '@value': 'PEM' }]);
  const [u] = await expand({ '@context': SECURITY, id: 'https://a.example/u', publicKey: 'https://a.example/k' } as Json);
  assert.deepEqual(u?.[`${SEC}publicKey`], [{ '@id': 'https://a.example/k' }]);
  const [p] = await expand({ '@context': AS, id: 'https://a.example/n', quoteUrl: 'x', Note: 'y' } as Json);
  assert.deepEqual(p?.['_:quoteUrl'], [{ '@value': 'x' }], 'terms the subset does not know become blank node properties');
});

test('the loader shares one fetch between concurrent callers, and checks a document the moment it is fetched', async () => {
  let fetched = 0;
  const url = 'https://ex.example/c';
  const loader = new ContextLoader({ allow: [url], fetch: async () => { fetched += 1; await new Promise((r) => setTimeout(r, 5)); return { '@context': {} }; } });
  const [a, b] = await Promise.all([loader.load(url), loader.load(url)]);
  assert.equal(fetched, 1);
  assert.equal(a, b);
  const gone = new ContextLoader({ allow: [url], fetch: async () => undefined as unknown as Json });
  await assert.rejects(gone.load(url), fails('context-invalid', /is not a context document/));
  const bad = new ContextLoader({ allow: [url], fetch: async () => ({ nope: 1 }) });
  await assert.rejects(bad.load(url), fails('context-invalid', /https:\/\/ex\.example\/c is not a context document/));
  assert.equal(bad.size(), 0, 'a bad document is not kept');
  const text = new ContextLoader({ allow: [url], fetch: async () => 'text' as unknown as Json });
  await assert.rejects(text.load(url), fails('context-invalid'));
  assert.equal(new ContextLoader({ allow: ['Stryker was here'] }).isAllowed('Stryker was here'), true);
  assert.equal(new ContextLoader().isAllowed('Stryker was here'), false);
});

test('every keyword may be named as the meaning of a term, and the ones a node may carry do not make it fail', async () => {
  const keywords = ['@context', '@id', '@type', '@value', '@language', '@list', '@set', '@graph', '@vocab', '@base', '@container', '@index', '@reverse', '@nest', '@included', '@json', '@none', '@prefix', '@protected', '@version', '@direction', '@import', '@propagate'];
  for (const kw of keywords) await exp({ alias: kw }, {}).then(() => undefined, (e) => assert.fail(`${kw}: ${String(e)}`));
  await assert.rejects(exp({ alias: '@nonsense' }), fails('invalid-iri'));
  for (const kw of ['@vocab', '@base', '@container', '@none', '@prefix', '@protected', '@version', '@propagate']) {
    await assert.doesNotReject(expand({ '@id': 'http://a.example/n', 'http://x.example/p': 1, [kw]: 'x' } as Json), kw);
  }
  await assert.rejects(expand({ '@id': 'http://a.example/n', '@nonsense': 1 } as Json), fails('invalid-keyword'));
  await assert.rejects(expand({ '@id': 'http://a.example/n', '@version': 1.1, '@nonsense': 1 } as Json), fails('invalid-keyword'));
});

test('a term that mentions a scheme-like word does not drag a term of that name into its definition', async () => {
  const [a] = await exp({ a: 'http://x.example/y', http: 'a:z' }, { a: 1, http: 2 });
  assert.deepEqual(a?.['http://x.example/y'], [{ '@value': 1 }]);
  assert.deepEqual(a?.['a:z'], [{ '@value': 2 }], 'http is a term meaning a:z, and a is not a prefix because its IRI does not end in a delimiter');
  const [b] = await exp({ a: '_:blank', _: 'a:z' }, { a: 1 });
  assert.deepEqual(b?.['_:blank'], [{ '@value': 1 }], 'a blank node identifier is not a compact IRI');
  const [c] = await exp({ ex: 'http://ex.example/', a: 'ex:x' }, { a: 1 });
  assert.deepEqual(c?.['http://ex.example/x'], [{ '@value': 1 }]);
});

test('expandIri: a scheme-relative reference is resolved against the base, a vocabulary value ignores the base', () => {
  const ctx: Context = { terms: new Map(), base: 'http://b.example/dir/' };
  assert.equal(expandIri(ctx, '//other.example/p'), 'http://other.example/p');
  assert.equal(expandIri(ctx, 'plain', { vocab: true }), 'plain', 'with a base but no vocabulary a property name is left as written');
  assert.equal(expandIri(ctx, 'plain'), 'http://b.example/dir/plain');
});

test('top-level free-floating values and null lists', async () => {
  assert.deepEqual(await expand({ '@value': null } as Json), []);
  assert.deepEqual(await expand([{ '@value': null }, { '@id': 'http://a.example/n', 'http://x.example/p': 1 }] as Json), [{ '@id': 'http://a.example/n', 'http://x.example/p': [{ '@value': 1 }] }]);
  const [n] = await exp({ '@vocab': V }, { p: { '@list': null } });
  assert.deepEqual(n?.[`${V}p`], [{ '@list': [] }], 'a list of nothing is an empty list');
  const [m] = await exp({ '@vocab': V }, { k: { '@id': 'http://a.example/c', '@graph': [] } });
  assert.deepEqual(m?.[`${V}k`], [{ '@id': 'http://a.example/c', '@graph': [] }]);
});

test('the node reads its type keys first even when an alias sorts last', async () => {
  const [n] = await exp({ '@vocab': V, zkind: '@type' }, { a: 1, b: 2, c: 3, d: 4, zkind: 'T' });
  assert.equal(Object.keys(n ?? {})[0], '@type');
  const [m] = await exp({ '@vocab': V, zkind: '@type' }, { zkind: 'T', a: 1, b: 2, c: 3 });
  assert.equal(Object.keys(m ?? {})[0], '@type');
  const [o] = await exp({ '@vocab': V, zkind: '@type', ykind: '@type', T: 'http://x.example/T' }, { a: 1, ykind: 'T', b: 2, zkind: 'T' });
  assert.deepEqual(o?.['@type'], ['http://x.example/T', 'http://x.example/T'], 'both type keys are read, in key order');
});

test('compaction against a context with blocked terms, and name choice when several terms mean the same', async () => {
  const P = 'http://x.example/p';
  const back = async (context: Json, iri = P, value: Json = { '@value': 1 }) => comp([node({ [iri]: [value] })], context);
  assert.equal((await back({ blocked: null, p: P }))['p'], 1, 'a blocked term is skipped');
  assert.equal((await back({ blocked: null }))[P], 1);
  assert.equal((await back({ zz: P, a1b: P }))['zz'], 1, 'a shorter name beats an alphabetically earlier one');
  assert.equal((await back({ a1b: P, zz: P }))['zz'], 1);
  assert.equal((await back({ b: P, a: P }))['a'], 1);
  assert.equal((await back({ a: P, b: P }))['a'], 1);
  assert.equal((await back({ zz: '@id', a1b: '@id' }, P))['zz'], N, 'the same for keyword aliases');
  assert.equal((await back({ a1b: '@id', zz: '@id' }, P))['zz'], N);
  assert.equal((await back({ a: '@id', b: '@id' }, P))['a'], N);
  assert.equal((await back({ b: '@id', a: '@id' }, P))['a'], N);
  assert.equal((await back({ zz: 'http://x.example/', a1b: 'http://x.example/' }, 'http://x.example/q'))['zz:q'], 1, 'and for prefixes');
  assert.equal((await back({ a1b: 'http://x.example/', zz: 'http://x.example/' }, 'http://x.example/q'))['zz:q'], 1);
  assert.equal((await back({ b: 'http://x.example/', a: 'http://x.example/' }, 'http://x.example/q'))['a:q'], 1);
  assert.equal((await back({ a: 'http://x.example/', b: 'http://x.example/' }, 'http://x.example/q'))['a:q'], 1);
  assert.equal((await back({ long: 'http://x.example/', p: 'http://x.example/' }, 'http://x.example/q'))['p:q'], 1);
  assert.equal((await back({ p: 'http://x.example/', long: 'http://x.example/' }, 'http://x.example/q'))['p:q'], 1);
  assert.equal((await back({ ex: 'http://x.example/', exa: 'http://x.example/q/' }, 'http://x.example/q/r'))['exa:r'], 1, 'the prefix that gives the shortest result wins');
  const nest = await back({ a: 'http://x.example/', 'a:q': 'http://other.example/' }, 'http://x.example/q');
  assert.equal(nest['a:q'], undefined);
  assert.equal(nest['http://x.example/q'], 1);
});

test('the best-fitting term is chosen by score, then by name length, then alphabetically, however they are ordered', async () => {
  const P = 'http://x.example/p';
  const id = (v: string): Json => ({ '@id': v });
  const pick = async (context: Json, v: Json) => Object.keys(await comp([node({ [P]: [v] })], context)).filter((k) => k !== '@context' && k !== '@id')[0];
  const ref = { '@id': P, '@type': '@id' };
  assert.equal(await pick({ plain: P, rr: ref }, id('http://z.example/')), 'rr');
  assert.equal(await pick({ rr: ref, plain: P }, id('http://z.example/')), 'rr');
  assert.equal(await pick({ plain: P, vv: { '@id': P, '@type': '@vocab' } }, id('http://z.example/')), 'vv', 'a vocabulary term takes a reference, ahead of a plain one');
  assert.equal(await pick({ rr: ref, vv: { '@id': P, '@type': '@vocab' } }, id('http://z.example/')), 'rr', 'but behind a reference term');
  assert.equal(await pick({ vv: { '@id': P, '@type': '@vocab' }, rr: ref }, id('http://z.example/')), 'rr');
  assert.equal(await pick({ zz: ref, a1b: ref }, id('http://z.example/')), 'zz');
  assert.equal(await pick({ a1b: ref, zz: ref }, id('http://z.example/')), 'zz');
  assert.equal(await pick({ b: ref, a: ref }, id('http://z.example/')), 'a');
  assert.equal(await pick({ a: ref, b: ref }, id('http://z.example/')), 'a');
  assert.equal(await pick({ plain: P, rr: ref }, { '@value': 'x' }), 'plain');
  const XSD = 'http://www.w3.org/2001/XMLSchema#string';
  assert.equal(await pick({ plain: P, tt: { '@id': P, '@type': XSD } }, { '@value': 'x', '@type': XSD }), 'tt', 'a term with the value\'s type is the best fit');
  assert.equal(await pick({ tt: { '@id': P, '@type': XSD }, plain: P }, { '@value': 'x', '@type': XSD }), 'tt');
  assert.equal(await pick({ tt: { '@id': P, '@type': 'http://other.example/T' }, plain: P }, { '@value': 'x', '@type': XSD }), 'plain', 'a term with another type is no fit');
  assert.equal(await pick({ tt: { '@id': P, '@type': '@id' }, plain: P }, { '@value': 'x', '@type': XSD }), 'plain');
  assert.equal(await pick({ ll: { '@id': P, '@container': '@language' }, plain: P }, { '@value': 'x', '@language': 'en' }), 'll');
  assert.equal(await pick({ plain: P, ll: { '@id': P, '@container': '@language' } }, { '@value': 'x', '@language': 'en' }), 'll');
  assert.equal(await pick({ typed: { '@id': P, '@type': XSD }, ll: { '@id': P, '@container': '@language' } }, { '@value': 'x', '@language': 'en' }), 'll', 'a language map is better than a typed term for tagged text');
  assert.equal(await pick({ typed: { '@id': P, '@type': XSD }, plain: P }, { '@value': 'x', '@language': 'en' }), 'plain');
  assert.equal(await pick({ ls: { '@id': P, '@container': '@list' }, plain: P }, { '@list': [{ '@value': 1 }] }), 'ls');
  assert.equal(await pick({ plain: P, ls: { '@id': P, '@container': '@list' } }, { '@list': [{ '@value': 1 }] }), 'ls');
  assert.equal(await pick({ plain: P, ls: { '@id': P, '@container': '@list' } }, { '@value': 1 }), 'plain', 'a list term does not take a lone value');
  assert.equal(await pick({ plain: P, ls: { '@id': P, '@container': '@list' } }, id('http://z.example/')), 'plain');
  assert.equal(await pick({ plain: P, ll: { '@id': P, '@container': '@language' } }, id('http://z.example/')), 'plain', 'a language map does not take a reference');
  assert.equal(await pick({ plain: P, tt: { '@id': P, '@type': XSD } }, id('http://z.example/')), 'plain', 'a typed term does not take a reference');
  assert.equal(await pick({ plain: P, ll: { '@id': P, '@container': '@language' } }, { '@value': 'x', '@type': XSD }), 'plain');
  assert.equal(await pick({ plain: P, ll: { '@id': P, '@container': '@language' } }, { '@id': 'http://z.example/', 'http://x.example/q': [{ '@value': 1 }] }), 'plain', 'a language map does not take a node');
  assert.equal(await pick({ rr: ref, plain: P }, { '@id': 'http://z.example/', 'http://x.example/q': [{ '@value': 1 }] }), 'rr', 'a reference term also takes a nested node');
  assert.equal(await pick({ tt: { '@id': P, '@type': XSD }, plain: P }, { '@id': 'http://z.example/', 'http://x.example/q': [{ '@value': 1 }] }), 'plain', 'a typed term does not take a node');
  assert.equal(await pick({ plain: P, ll: { '@id': P, '@container': '@language' } }, { '@value': 'x', '@language': 'en' }), 'll');
  assert.equal(await pick({ ls: { '@id': P, '@container': '@list' }, ll: { '@id': P, '@container': '@language' } }, { '@value': 'x', '@language': 'en' }), 'll');
  assert.equal(await pick({ ls: { '@id': P, '@container': '@list' }, plain: P }, { '@value': 'x', '@language': 'en' }), 'plain');
});

test('values compact by the language of the context, the type of the term and the container', async () => {
  const P = 'http://x.example/p';
  const XSD = 'http://www.w3.org/2001/XMLSchema#date';
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }] })], { '@language': 'en', typed: { '@id': P, '@type': XSD }, p: P }))['p'], 'a');
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@language': 'fr' }] })], { '@language': 'en', p: P }))['p'], { '@value': 'a', '@language': 'fr' });
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }] })], { p: P }))['p'], { '@value': 'a', '@language': 'en' }, 'with no default language the tag stays');
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@type': XSD }] })], { d: { '@id': P, '@type': XSD } }))['d'], 'a');
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@type': XSD }] })], { d: { '@id': P, '@type': XSD }, '@vocab': 'http://www.w3.org/2001/XMLSchema#' }))['d'], 'a');
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@type': XSD }] })], { p: P, '@vocab': 'http://www.w3.org/2001/XMLSchema#' }))['p'], { '@value': 'a', '@type': 'date' });
  assert.deepEqual((await comp([node({ [P]: [{ '@value': 'a', '@type': XSD }] })], { p: P }))['p'], { '@value': 'a', '@type': XSD });
  const sets = await comp([node({ [P]: [{ '@value': 'a' }, { '@value': 'b' }] })], { s: { '@id': P, '@container': '@set' } });
  assert.deepEqual(sets['s'], ['a', 'b']);
  const setOne = await comp([node({ [P]: [{ '@value': 'a' }] })], { s: { '@id': P, '@container': '@set' }, plain: 'http://x.example/other' });
  assert.deepEqual(setOne['s'], ['a'], 'a set term keeps one value in an array, even when arrays are compacted');
  const listTwo = await comp([node({ [P]: [{ '@list': [{ '@value': 'a' }] }, { '@list': [{ '@value': 'b' }] }] })], { l: { '@id': P, '@container': '@list' } });
  assert.deepEqual(listTwo['l'], ['a'], 'a list term holds one list');
  const merged = await comp([node({ [P]: [{ '@value': 'a' }, { '@id': 'http://z.example/' }, { '@value': 'c' }] })], { plain: P, ref: { '@id': P, '@type': '@id' } });
  assert.deepEqual(merged['plain'], ['a', 'c']);
  assert.equal(merged['ref'], 'http://z.example/');
  const three = await comp([node({ [P]: [{ '@id': 'http://z.example/1' }, { '@value': 'x' }, { '@id': 'http://z.example/2' }, { '@value': 'y' }] })], { plain: P });
  assert.deepEqual(three['plain'], [{ '@id': 'http://z.example/1' }, 'x', { '@id': 'http://z.example/2' }, 'y']);
  const langs = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }, { '@value': 'b', '@language': 'en' }, { '@value': 'c', '@language': 'en' }] })], { l: { '@id': P, '@container': '@language' } });
  assert.deepEqual(langs['l'], { en: ['a', 'b', 'c'] }, 'a language map accumulates');
  const twoGroups = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }, { '@value': 'x' }, { '@value': 'b', '@language': 'fr' }] })], { l: { '@id': P, '@container': '@language' }, p: P });
  assert.deepEqual([twoGroups['l'], twoGroups['p']], [{ en: 'a', fr: 'b' }, 'x']);
  const mapThenOther = await comp([node({ [P]: [{ '@value': 'a', '@language': 'en' }] })], { l: { '@id': P, '@container': '@language' } }, { compactArrays: false });
  assert.deepEqual(mapThenOther['l'], { en: 'a' });
  const many = await comp([node({ [P]: [{ '@value': 'a' }, { '@value': 'b' }, { '@value': 'c' }] })], { plain: P });
  assert.deepEqual(many['plain'], ['a', 'b', 'c']);
  const graphCtx = await comp([node({}, { '@graph': [{ '@id': 'http://a.example/1', [P]: [{ '@value': 1 }] }] })], { p: P });
  assert.deepEqual(graphCtx['@graph'], [{ '@id': 'http://a.example/1', p: 1 }]);
});

test('helpers and the normal form: empty documents, odd values, and exact messages', async () => {
  await assert.rejects(normalise({ '@context': AS } as Json), fails('empty', /the document has no nodes/));
  assert.deepEqual(asArray(undefined), []);
  assert.deepEqual(asArray(0), [0]);
  assert.deepEqual(asArray(''), ['']);
  assert.equal(idOf({ id: 5 }), undefined);
  assert.equal(idOf({ '@id': 5 }), undefined);
  assert.equal(idOf(null), undefined);
  assert.equal(idOf(['a']), undefined, 'an array is not a node');
  assert.deepEqual(typesOf({ type: ['A', 5, 'B', null] }), ['A', 'B']);
  assert.deepEqual(typesOf({ '@type': 'A' }), ['A']);
  assert.deepEqual(typesOf(null), []);
  assert.deepEqual(typesOf(['A']), [], 'an array has no types');
  assert.deepEqual(typesOf({ type: 5 }), []);
  assert.deepEqual(idsOf(['a', { id: 'b' }, ['c'], null, { '@id': 'd' }]), ['a', 'b', 'd']);
  assert.throws(() => assertSameOrigin({ name: 'x' }, 'https://a.example/'), fails('no-id', /the document has no id/));
  assert.throws(() => assertSameOrigin({ id: '' }, 'https://a.example/'), fails('no-id'));
  assert.throws(() => assertSameOrigin({ id: 'nope' }, 'https://a.example/'), fails('bad-id', /nope or https:\/\/a\.example\/ is not a URL/));
  assert.throws(() => assertSameOrigin({ id: 'https://a.example/x' }, 'also nope'), fails('bad-id', /https:\/\/a\.example\/x or also nope is not a URL/));
  assert.throws(() => assertSameOrigin({ id: 'https://evil.example/x' }, 'https://a.example:8080/y'), fails('origin-mismatch', /the document says its id is on evil\.example, but it came from a\.example:8080/));
});

// ---------------------------------------------------------------- the built-in ActivityStreams context, term by term

test('every term of the built-in ActivityStreams context expands to its full ActivityStreams IRI', async () => {
  const ns = 'https://www.w3.org/ns/activitystreams#';
  const defs = (BUILT_IN[AS]?.['@context'] ?? {}) as Record<string, Json>;
  // The terms that do not simply map to <ns><term>: keyword aliases, prefixes, shared properties and the LDP inbox.
  const special: Record<string, string> = {
    id: '@id', type: '@type',
    orderedItems: `${ns}items`, contentMap: `${ns}content`, nameMap: `${ns}name`, summaryMap: `${ns}summary`,
    inbox: 'http://www.w3.org/ns/ldp#inbox',
  };
  const prefixes: Record<string, string> = { xsd: 'http://www.w3.org/2001/XMLSchema#', as: ns, ldp: 'http://www.w3.org/ns/ldp#' };
  const types = new Set(Object.entries(defs).filter(([k, d]) => typeof d === 'string' && d === `as:${k}` && /^[A-Z]/.test(k)).map(([k]) => k));
  assert.ok(types.size >= 50, 'the object and activity types are in the context');
  const properties = Object.keys(defs).filter((k) => !k.startsWith('@') && !(k in prefixes) && !types.has(k) && k !== 'id' && k !== 'type');
  assert.ok(properties.length >= 60, 'the properties are in the context');

  for (const [p, iri] of Object.entries(prefixes)) {
    const [n] = await expand({ '@context': AS, [`${p}:z`]: 'v' });
    assert.deepEqual(Object.keys(n ?? {}), [`${iri}z`], `prefix ${p}`);
  }
  for (const t of types) {
    const [n] = await expand({ '@context': AS, type: t });
    assert.deepEqual(n?.['@type'], [`${ns}${t}`], `type ${t}`);
    const [m] = await expand({ '@context': AS, '@type': t });
    assert.deepEqual(m?.['@type'], [`${ns}${t}`], `type ${t} under @type`);
  }
  const [aliases] = await expand({ '@context': AS, id: 'https://a.example/1', type: 'Note' });
  assert.equal(aliases?.['@id'], 'https://a.example/1');
  for (const term of properties) {
    const def = defs[term];
    const container = typeof def === 'object' && def !== null && !Array.isArray(def) ? def['@container'] : undefined;
    const value: Json = container === '@language' ? { en: 'x' } : container === '@list' ? ['https://a.example/1'] : 'https://a.example/1';
    const expected = special[term] ?? `${ns}${term}`;
    const [n] = await expand({ '@context': AS, [term]: value });
    assert.deepEqual(Object.keys(n ?? {}), [expected], `term ${term} expands to ${expected}`);
    assert.ok(!Object.keys(n ?? {}).some((k) => k.startsWith('_:')), `term ${term} must not fall to a blank node property`);
    // the same through the federation context, which is how documents name it
    const [f] = await expand({ '@context': FEDERATION_CONTEXT, [term]: value });
    assert.deepEqual(Object.keys(f ?? {}), [expected], `term ${term} through FEDERATION_CONTEXT`);
  }
});

test('a term whose IRI is empty: refused without a vocabulary, vocabulary-relative with one (JSON-LD 1.1 IRI expansion)', async () => {
  await assert.rejects(expand({ '@context': { x: '' }, x: 'v' }), code('invalid-iri'));
  await assert.rejects(expand({ '@context': { x: { '@id': '' } }, x: 'v' }), code('invalid-iri'));
  // With @vocab the empty string is a vocabulary-relative IRI reference and means the vocabulary itself, as the spec says.
  const [n] = await expand({ '@context': { '@vocab': 'https://v.example/', x: '' }, x: 'v' });
  assert.deepEqual(Object.keys(n ?? {}), ['https://v.example/']);
});
