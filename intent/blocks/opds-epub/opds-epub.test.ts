import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listZip, zipBuffer } from '../zip-write/index.ts';
import {
  EpubError, OpdsError, OPDS_ACQ, OPDS_NAV, acquisitionFeed, buildEpub, chapters, entryFromEpub, isValidIsbn10, isValidIsbn13, navigationFeed, openEpub, openSearchDescription, opds2, pageLinks, parseClock, parseOpds, resolveHref, safeHref, toIsbn13,
} from './index.ts';
import type { BookEntry } from './index.ts';

const T = Date.parse('2026-03-01T10:00:00Z');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

const book = (o: Partial<Parameters<typeof buildEpub>[0]> = {}) =>
  buildEpub({
    title: 'The Long Way & Back', identifier: 'urn:uuid:11111111-2222-3333-4444-555555555555', language: 'en-GB', creators: ['Ada Lovelace', 'Grace Hopper'], publisher: 'Small Press', date: '2019-03-04', description: 'A <b>fine</b> book.',
    subjects: ['Travel', 'Fiction'], series: { name: 'Roads', index: 2 }, modified: T, cover: { data: PNG, mediaType: 'image/png' },
    chapters: [{ title: 'Start', body: '<p>one</p>' }, { title: 'Middle & End', body: '<p>two</p>' }], ...o,
  });

const raw = (files: Record<string, string | Buffer>, order?: string[]) =>
  zipBuffer((order ?? Object.keys(files)).map((name) => ({ name, data: files[name]!, method: name === 'mimetype' ? ('store' as const) : ('deflate' as const) })), { now: new Date(T) });

const CONTAINER = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const epub2 = (opf: string, extra: Record<string, string | Buffer> = {}) => raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER, 'OPS/book.opf': opf, ...extra });

const OPF2 = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:title>Old Book</dc:title><dc:creator opf:role="aut" opf:file-as="Doe, Jane">Jane Doe</dc:creator><dc:creator opf:role="trl">T. Ranslator</dc:creator>
<dc:identifier id="bid" opf:scheme="ISBN">0-306-40615-2</dc:identifier><dc:language>fr_CA</dc:language>
<meta name="cover" content="img"/><meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="3.5"/></metadata>
<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="text/c%201.html" media-type="application/xhtml+xml"/><item id="c2" href="text/c2.html" media-type="application/xhtml+xml"/><item id="img" href="cover.jpg" media-type="image/jpeg"/></manifest>
<spine toc="ncx"><itemref idref="c1"/><itemref idref="c2" linear="no"/><itemref idref="ghost"/></spine></package>`;
const NCX = `<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd"><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><navMap>
<navPoint id="a" playOrder="1"><navLabel><text>Part One</text></navLabel><content src="text/c%201.html"/><navPoint id="b" playOrder="2"><navLabel><text>Deep</text></navLabel><content src="text/c2.html#sec"/></navPoint></navPoint></navMap></ncx>`;

test('ISBN: validation and conversion', () => {
  assert.equal(toIsbn13('0-306-40615-2'), '9780306406157');
  assert.equal(toIsbn13('urn:isbn:978-0-306-40615-7'), '9780306406157');
  assert.equal(toIsbn13('080442957X'), '9780804429573');
  assert.equal(toIsbn13('0-306-40615-3'), undefined);
  assert.equal(toIsbn13('hello'), undefined);
});

test('resolveHref: relative, encoded, fragments, and no climbing out', () => {
  assert.deepEqual(resolveHref('OPS/book.opf', 'text/c%201.html#a'), { path: 'OPS/text/c 1.html', fragment: 'a' });
  assert.deepEqual(resolveHref('OPS/text/c.html', '../img/x.png?v=1'), { path: 'OPS/img/x.png' });
  assert.deepEqual(resolveHref('OPS/book.opf', '/abs.xhtml'), { path: 'abs.xhtml' });
  assert.deepEqual(resolveHref('a.opf', 'https://x.test/b'), { external: 'https://x.test/b' });
  assert.throws(() => resolveHref('a.opf', '../../etc/passwd'), EpubError);
  assert.throws(() => resolveHref('a/b.opf', 'x\\y'), EpubError);
  assert.throws(() => resolveHref('a.opf', '%ZZ'), EpubError);
});

test('parseClock reads the duration forms audiobooks use', () => {
  assert.equal(parseClock('1:02:03.5'), 3723.5);
  assert.equal(parseClock('02:03'), 123);
  assert.equal(parseClock('1949.357s'), 1949.357);
  assert.equal(parseClock('1h2min3s'), 3723);
  assert.equal(parseClock('1500ms'), 1.5);
  assert.equal(parseClock('soon'), undefined);
});

test('a built EPUB reads back: metadata, spine, cover, nav', async () => {
  const e = openEpub(await book());
  assert.equal(e.version, '3.0');
  assert.equal(e.metadata.title, 'The Long Way & Back');
  assert.deepEqual(e.metadata.creators.map((c) => c.name), ['Ada Lovelace', 'Grace Hopper']);
  assert.equal(e.metadata.language, 'en-gb');
  assert.equal(e.metadata.publisher, 'Small Press');
  assert.equal(e.metadata.date, '2019-03-04');
  assert.equal(e.metadata.description, 'A <b>fine</b> book.'.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  assert.deepEqual(e.metadata.subjects, ['Travel', 'Fiction']);
  assert.deepEqual(e.metadata.series, { name: 'Roads', index: 2 });
  assert.equal(e.metadata.modified, '2026-03-01T10:00:00Z');
  assert.equal(e.metadata.uniqueIdentifier, 'urn:uuid:11111111-2222-3333-4444-555555555555');
  assert.deepEqual(e.spine.map((s) => s.path), ['OEBPS/ch1.xhtml', 'OEBPS/ch2.xhtml']);
  assert.equal(e.cover?.path, 'OEBPS/cover.png');
  assert.deepEqual(e.read(e.cover!.path), PNG);
  assert.equal(e.tocSource, 'nav');
  assert.deepEqual(e.toc.map((t) => t.title), ['Start', 'Middle & End']);
  assert.deepEqual(chapters(e).map((c) => c.title), ['Start', 'Middle & End']);
  assert.deepEqual(e.warnings, []);
  assert.equal(e.drm, false);
  assert.equal(e.isAudiobook, false);
});

test('an EPUB 2 book: roles, file-as, ISBN, calibre series, meta cover, NCX with fragments', async () => {
  const e = openEpub(await epub2(OPF2, { 'OPS/toc.ncx': NCX, 'OPS/cover.jpg': 'jpg', 'OPS/text/c 1.html': '<html/>', 'OPS/text/c2.html': '<html/>' }));
  assert.equal(e.version, '2.0');
  assert.deepEqual(e.metadata.creators, [{ name: 'Jane Doe', role: 'aut', fileAs: 'Doe, Jane' }, { name: 'T. Ranslator', role: 'trl' }]);
  assert.equal(e.metadata.isbn, '9780306406157');
  assert.equal(e.metadata.uniqueIdentifier, '0-306-40615-2');
  assert.equal(e.metadata.language, 'fr-ca');
  assert.deepEqual(e.metadata.series, { name: 'Saga', index: 3.5 });
  assert.equal(e.cover?.path, 'OPS/cover.jpg');
  assert.deepEqual(e.spine.map((s) => [s.path, s.linear]), [['OPS/text/c 1.html', true], ['OPS/text/c2.html', false]]);
  assert.ok(e.warnings.some((w) => /ghost/.test(w)));
  assert.equal(e.tocSource, 'ncx');
  assert.equal(e.toc[0]!.title, 'Part One');
  assert.equal(e.toc[0]!.path, 'OPS/text/c 1.html');
  assert.deepEqual(e.toc[0]!.children.map((c) => [c.title, c.path, c.fragment]), [['Deep', 'OPS/text/c2.html', 'sec']]);
});

test('EPUB 3 refinements: subtitle, collection, narrator, duration, file-as, role', async () => {
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="u">urn:isbn:9780306406157</dc:identifier><dc:title id="t1">Big Title</dc:title><meta refines="#t1" property="title-type">main</meta>
<dc:title id="t2">The Small Part</dc:title><meta refines="#t2" property="title-type">subtitle</meta>
<dc:creator id="a1">Zed Writer</dc:creator><meta refines="#a1" property="role" scheme="marc:relators">aut</meta><meta refines="#a1" property="file-as">Writer, Zed</meta>
<dc:contributor id="n1">Una Voice</dc:contributor><meta refines="#n1" property="role">nrt</meta>
<dc:language>en</dc:language><meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="collection-type">series</meta><meta refines="#c" property="group-position">1</meta>
<meta property="media:duration">1:30:00</meta><meta refines="#a1" property="media:duration">0:10:00</meta></metadata>
<manifest><item id="a1x" href="a.mp3" media-type="audio/mpeg"/><item id="a2x" href="b.mp3" media-type="audio/mpeg"/></manifest><spine><itemref idref="a1x"/><itemref idref="a2x"/></spine></package>`;
  const e = openEpub(await epub2(opf));
  assert.equal(e.metadata.title, 'Big Title');
  assert.equal(e.metadata.subtitle, 'The Small Part');
  assert.deepEqual(e.metadata.creators, [{ name: 'Zed Writer', role: 'aut', fileAs: 'Writer, Zed' }]);
  assert.deepEqual(e.metadata.narrators, ['Una Voice']);
  assert.deepEqual(e.metadata.series, { name: 'Epics', index: 1 });
  assert.equal(e.metadata.durationSec, 5400);
  assert.equal(e.metadata.isbn, '9780306406157');
  assert.equal(e.isAudiobook, true);
  assert.equal(entryFromEpub(e, { id: 'x', updated: T, downloadHref: '/b' }).title, 'Big Title: The Small Part');
});

test('container problems are named', async () => {
  assert.throws(() => openEpub(Buffer.from('not a zip')), EpubError);
  await assert.rejects(async () => openEpub(await raw({ 'META-INF/container.xml': CONTAINER })), /no mimetype/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'text/plain' })), /not application\/epub\+zip/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip' })), /container\.xml/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': '<container><rootfiles/></container>' })), /names no package/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER })), /not in the archive/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER, 'OPS/book.opf': '<package' })), /not well-formed/);
  const c2 = CONTAINER.replace('OPS/book.opf', '../../x.opf');
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': c2 })), /climbs out/);
});

test('a mimetype that is not first or is compressed only warns', async () => {
  const z = await raw({ 'META-INF/container.xml': CONTAINER, mimetype: 'application/epub+zip', 'OPS/book.opf': OPF2 }, ['META-INF/container.xml', 'mimetype', 'OPS/book.opf']);
  assert.ok(openEpub(z).warnings.some((w) => /not the first/.test(w)));
});

test('hostile XML and archives: DTD with entities, bombs, big entries', async () => {
  const evil = OPF2.replace('<?xml version="1.0"?>', '<?xml version="1.0"?><!DOCTYPE package [<!ENTITY x SYSTEM "file:///etc/passwd">]>');
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER, 'OPS/book.opf': evil })), /not well-formed/);
  const bomb = await epub2(OPF2, { 'OPS/zeros.bin': Buffer.alloc(5_000_000) });
  const e = openEpub(bomb);
  assert.throws(() => e.read('OPS/zeros.bin'), /thousand times/);
  assert.throws(() => openEpub(bomb, { maxEntryBytes: 1000 }).read('OPS/zeros.bin'), /larger than/);
  assert.throws(() => openEpub(bomb, { maxEntries: 2 }), /too many files/);
  assert.throws(() => openEpub(bomb, { maxTotalBytes: 1000 }), /larger than allowed/);
  assert.throws(() => e.read('nope'), /not in the archive/);
});

test('encryption: font obfuscation is not DRM, anything else is', async () => {
  const enc = (alg: string) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="${alg}"/><enc:CipherData><enc:CipherReference URI="x"/></enc:CipherData></enc:EncryptedData></encryption>`;
  assert.equal(openEpub(await epub2(OPF2, { 'META-INF/encryption.xml': enc('http://www.idpf.org/2008/embedding') })).drm, false);
  assert.equal(openEpub(await epub2(OPF2, { 'META-INF/encryption.xml': enc('http://www.w3.org/2001/04/xmlenc#aes128-cbc') })).drm, true);
  assert.equal(openEpub(await epub2(OPF2, { 'META-INF/rights.xml': '<rights/>' })).drm, true);
});

test('writing refuses a book with nothing to read', async () => {
  await assert.rejects(book({ chapters: [] }), EpubError);
  await assert.rejects(book({ title: ' ' }), EpubError);
  await assert.rejects(book({ language: 'not a tag' }), EpubError);
  await assert.rejects(book({ modified: 'yesterday' }), EpubError);
});

const bk = (n: number, o: Partial<BookEntry> = {}): BookEntry => ({
  id: `urn:book:${n}`, title: `Book ${n} <1>`, updated: T, authors: [{ name: 'A & B' }], summary: 'Fun & games', categories: ['Fiction'], language: 'en', publisher: 'P', issued: '2020',
  identifiers: ['urn:isbn:9780306406157'], cover: '/c/1.png', thumbnail: '/t/1.jpg', series: { name: 'Roads', index: 2, href: '/series/roads' },
  acquisitions: [{ href: '/dl/1.epub', type: 'application/epub+zip', length: 1234 }, { href: '/buy/1', type: 'text/html', kind: 'buy', price: { value: '4.99', currency: 'EUR' } }], ...o,
});
const HEAD = { id: 'urn:cat:all', title: 'All "books"', updated: T, self: '/opds/all?page=2', start: '/opds', up: '/opds', search: '/opds/search.xml' };

test('navigation feed: escapes, kinds, rels, counts, and reads back', () => {
  const x = navigationFeed(HEAD, [
    { id: 'urn:n:1', title: 'New & noteworthy', updated: T, href: '/opds/new', kind: 'acquisition', rel: 'new', content: '5 <books>', count: 5 },
    { id: 'urn:n:2', title: 'Authors', updated: T, href: '/opds/authors' },
  ]);
  assert.match(x, /title>All "books"<\/title>/);
  assert.match(x, /New &amp; noteworthy/);
  assert.match(x, /rel="http:\/\/opds-spec\.org\/sort\/new"/);
  assert.match(x, /thr:count="5"/);
  const f = parseOpds(x, 'https://lib.test/opds');
  assert.equal(f.kind, 'navigation');
  assert.equal(f.title, 'All "books"');
  assert.deepEqual(f.entries.map((e) => e.title), ['New & noteworthy', 'Authors']);
  assert.equal(f.entries[0]!.links[0]!.href, 'https://lib.test/opds/new');
  assert.equal(f.entries[0]!.links[0]!.count, 5);
  assert.equal(f.entries[0]!.isBook, false);
});

test('acquisition feed: books, facets, paging, and reads back', () => {
  const paging = { page: 2, pageSize: 2, total: 5, href: (n: number) => `/opds/all?page=${n}` };
  const x = acquisitionFeed(HEAD, [bk(1), bk(2, { cover: '', thumbnail: '', series: undefined as never })], { paging, facets: [{ title: 'English', href: '/opds/all?lang=en', group: 'Language', active: true, count: 3 }, { title: 'French', href: '/opds/all?lang=fr', group: 'Language' }] });
  assert.match(x, /opensearch:totalResults>5</);
  assert.match(x, /opensearch:startIndex>3</);
  assert.match(x, /opds:facetGroup="Language" opds:activeFacet="true" thr:count="3"/);
  assert.match(x, /<opds:price currencycode="EUR">4\.99<\/opds:price>/);
  assert.match(x, /length="1234"/);
  const f = parseOpds(x, 'https://lib.test/opds/all?page=2');
  assert.equal(f.kind, 'acquisition');
  assert.equal(f.totalResults, 5);
  assert.equal(f.next, 'https://lib.test/opds/all?page=3');
  assert.deepEqual(f.entries[0]!.authors, ['A & B']);
  assert.equal(f.entries[0]!.title, 'Book 1 <1>');
  assert.ok(f.entries[0]!.isBook);
  const dl = f.entries[0]!.links.find((l) => l.rel === 'http://opds-spec.org/acquisition')!;
  assert.deepEqual([dl.href, dl.type, dl.length], ['https://lib.test/dl/1.epub', 'application/epub+zip', 1234]);
  assert.equal(f.links.filter((l) => l.facetGroup === 'Language').length, 2);
  assert.equal(f.links.find((l) => l.title === 'English')!.active, true);
  assert.equal(f.dropped, 0);
});

test('paging links: edges and errors', () => {
  const h = (n: number) => `/p/${n}`;
  assert.deepEqual(pageLinks({ page: 1, pageSize: 10, total: 0, href: h }).map((l) => l.rel), ['first', 'last']);
  assert.deepEqual(pageLinks({ page: 1, pageSize: 10, total: 25, href: h }).map((l) => l.rel), ['first', 'next', 'last']);
  assert.deepEqual(pageLinks({ page: 3, pageSize: 10, total: 25, href: h }).map((l) => l.rel), ['first', 'previous', 'last']);
  assert.throws(() => pageLinks({ page: 4, pageSize: 10, total: 25, href: h }), OpdsError);
  assert.throws(() => pageLinks({ page: 0, pageSize: 10, total: 25, href: h }), OpdsError);
});

test('links are checked on the way out and the way in', () => {
  assert.equal(safeHref('/a b'.replace(' ', '%20')), '/a%20b');
  assert.throws(() => safeHref('javascript:alert(1)'), OpdsError);
  assert.throws(() => safeHref('data:text/html,x'), OpdsError);
  assert.throws(() => safeHref('/a b'), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { cover: 'javascript:x' })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { acquisitions: [] })]), /nothing to download/);
  assert.throws(() => acquisitionFeed({ ...HEAD, updated: 'someday' }, []), OpdsError);
  const bad = acquisitionFeed(HEAD, [bk(1)]).replace('/dl/1.epub', 'file:///etc/passwd').replace('/c/1.png', 'javascript:alert(1)'.replace(/:/, '&#58;'));
  const f = parseOpds(bad, 'https://lib.test/');
  assert.equal(f.dropped, 2);
  assert.ok(!f.entries[0]!.links.some((l) => /^(file|javascript)/.test(l.href)));
});

test('parseOpds refuses what is not a catalogue and DTDs', () => {
  assert.throws(() => parseOpds('<rss/>', 'https://x.test/'), /not an Atom feed/);
  assert.throws(() => parseOpds('nope', 'https://x.test/'), OpdsError);
  assert.throws(() => parseOpds('<!DOCTYPE feed [<!ENTITY a "b">]><feed xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/'), OpdsError);
});

test('OpenSearch description and an entry made from a real EPUB', async () => {
  const d = openSearchDescription('My "Library"', '/opds/search?q={searchTerms}&p={startPage?}');
  assert.match(d, /ShortName>My "Library"</);
  assert.match(d, /template="\/opds\/search\?q=\{searchTerms\}&amp;p=\{startPage\?\}"/);
  assert.throws(() => openSearchDescription('x', '/search'), OpdsError);
  const e = openEpub(await book());
  const entry = entryFromEpub(e, { id: 'urn:b:1', updated: T, downloadHref: '/dl/1', length: 99, coverHref: '/c/1.png' });
  assert.deepEqual(entry.authors, [{ name: 'Ada Lovelace' }, { name: 'Grace Hopper' }]);
  assert.deepEqual(entry.series, { name: 'Roads', index: 2 });
  const f = parseOpds(acquisitionFeed(HEAD, [entry]), 'https://lib.test/');
  assert.equal(f.entries[0]!.title, 'The Long Way & Back');
  assert.ok(f.entries[0]!.links.some((l) => l.rel === 'http://opds-spec.org/image' && l.type === 'image/png'));
  assert.equal(OPDS_ACQ.includes('acquisition'), true);
});

test('OPDS 2.0 JSON carries the same feed', () => {
  const j = opds2(HEAD, { books: [bk(1)], paging: { page: 1, pageSize: 2, total: 5, href: (n) => `/o?page=${n}` }, facets: [{ title: 'English', href: '/o?l=en', group: 'Language', count: 3 }], nav: [{ id: 'x', title: 'Home', updated: T, href: '/o', rel: 'start' }] });
  assert.equal(j.metadata.numberOfItems, 5);
  assert.deepEqual(j.links.map((l) => l.rel), ['self', 'first', 'next', 'last']);
  assert.equal(j.publications![0]!.metadata.title, 'Book 1 <1>');
  assert.deepEqual(j.publications![0]!.links.map((l) => l.rel), ['http://opds-spec.org/acquisition', 'http://opds-spec.org/acquisition/buy']);
  assert.equal(j.publications![0]!.images!.length, 2);
  assert.equal(j.facets![0]!.links[0]!.properties!.numberOfItems, 3);
  assert.equal(j.navigation![0]!.rel, 'start');
  assert.throws(() => opds2({ ...HEAD, self: 'javascript:1' }, {}), OpdsError);
});

// pinned output, reviewed by eye against OPDS 1.2 and 2.0
const NAV_XML = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<feed xmlns=\"http://www.w3.org/2005/Atom\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opds=\"http://opds-spec.org/2010/catalog\" xmlns:thr=\"http://purl.org/syndication/thread/1.0\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:opensearch=\"http://a9.com/-/spec/opensearch/1.1/\"><id>urn:cat:all</id><title>All \"books\"</title><updated>2026-03-01T10:00:00Z</updated><author><name>Lib &amp; Co</name></author><icon>/i.png</icon><link rel=\"self\" href=\"/opds/all?page=2\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/><link rel=\"start\" href=\"/opds\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/><link rel=\"up\" href=\"/up\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/><link rel=\"search\" href=\"/opds/search.xml\" type=\"application/opensearchdescription+xml\"/><entry><title>New &amp; noteworthy</title><id>urn:n:1</id><updated>2026-03-01T10:00:00Z</updated><content type=\"text\">5 &lt;books&gt;</content><link rel=\"http://opds-spec.org/sort/new\" href=\"/opds/new\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" thr:count=\"5\"/></entry><entry><title>Authors</title><id>urn:n:2</id><updated>2026-03-01T10:00:00Z</updated><link rel=\"http://x/y:z\" href=\"/opds/authors\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/></entry><entry><title>Plain</title><id>urn:n:3</id><updated>2026-03-01T10:00:00Z</updated><link href=\"/p\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/></entry></feed>\n";
const ACQ_XML = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<feed xmlns=\"http://www.w3.org/2005/Atom\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:opds=\"http://opds-spec.org/2010/catalog\" xmlns:thr=\"http://purl.org/syndication/thread/1.0\" xmlns:dcterms=\"http://purl.org/dc/terms/\" xmlns:opensearch=\"http://a9.com/-/spec/opensearch/1.1/\"><id>urn:cat:all</id><title>All \"books\"</title><updated>2026-03-01T10:00:00Z</updated><author><name>Lib &amp; Co</name></author><icon>/i.png</icon><link rel=\"self\" href=\"/opds/all?page=2\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\"/><link rel=\"start\" href=\"/opds\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/><link rel=\"up\" href=\"/up\" type=\"application/atom+xml;profile=opds-catalog;kind=navigation\"/><link rel=\"search\" href=\"/opds/search.xml\" type=\"application/opensearchdescription+xml\"/><link rel=\"first\" href=\"/opds/all?page=1\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\"/><link rel=\"previous\" href=\"/opds/all?page=1\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\"/><link rel=\"next\" href=\"/opds/all?page=3\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\"/><link rel=\"last\" href=\"/opds/all?page=3\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\"/><opensearch:totalResults>5</opensearch:totalResults><opensearch:itemsPerPage>2</opensearch:itemsPerPage><opensearch:startIndex>3</opensearch:startIndex><link rel=\"http://opds-spec.org/facet\" href=\"/l?en\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" title=\"En&quot;glish\" opds:facetGroup=\"Lang\" opds:activeFacet=\"true\" thr:count=\"3\"/><link rel=\"http://opds-spec.org/facet\" href=\"/l?fr\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" title=\"Fr\" opds:facetGroup=\"L2\"/><entry><title>Book &lt;1&gt;</title><id>urn:book:1</id><updated>2026-03-01T10:00:00Z</updated><author><name>A &amp; B</name><uri>/a/1</uri></author><author><name>C</name></author><dc:language>en</dc:language><dc:publisher>P</dc:publisher><dcterms:issued>2020</dcterms:issued><dc:identifier>urn:isbn:9780306406157</dc:identifier><dc:identifier>x</dc:identifier><category term=\"Fic&quot;tion\" label=\"Fic&quot;tion\"/><category term=\"Sci\" label=\"Sci\"/><summary type=\"text\">Fun &amp; games</summary><link rel=\"http://opds-spec.org/image\" href=\"/c/1.png\" type=\"image/png\"/><link rel=\"http://opds-spec.org/image/thumbnail\" href=\"/t/1.webp\" type=\"image/webp\"/><link rel=\"alternate\" href=\"/d/1\" type=\"application/atom+xml;profile=opds-catalog;type=entry;kind=acquisition\"/><link rel=\"related\" href=\"/series/roads\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" title=\"Roads #2\"/><link rel=\"http://opds-spec.org/acquisition\" href=\"/dl/1.epub\" type=\"application/epub+zip\" length=\"1234\"/><link rel=\"http://opds-spec.org/acquisition/buy\" href=\"/buy/1\" type=\"text/html\"><opds:price currencycode=\"EUR\">4.99</opds:price></link><link rel=\"http://opds-spec.org/acquisition/sample\" href=\"/s\" type=\"a/b\"/><link rel=\"http://opds-spec.org/acquisition/borrow\" href=\"/b\" type=\"a/b\"/><link rel=\"http://opds-spec.org/acquisition/open-access\" href=\"/o\" type=\"a/b\"/><link rel=\"http://opds-spec.org/acquisition/subscribe\" href=\"/su\" type=\"a/b\"/></entry><entry><title>t</title><id>i</id><updated>2026-03-01T10:00:00Z</updated><link rel=\"http://opds-spec.org/image\" href=\"/a.jpg?x=1\" type=\"image/jpeg\"/><link rel=\"http://opds-spec.org/image/thumbnail\" href=\"/b.gif#f\" type=\"image/gif\"/><link rel=\"related\" href=\"#\" type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" title=\"S\"/><link rel=\"http://opds-spec.org/acquisition\" href=\"/x\" type=\"y\"/></entry></feed>\n";
const SEARCH_XML = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<OpenSearchDescription xmlns=\"http://a9.com/-/spec/opensearch/1.1/\"><ShortName>My \"Lib\" &amp; more</ShortName><Description>Search My \"Lib\" &amp; more</Description><InputEncoding>UTF-8</InputEncoding><Url type=\"application/atom+xml;profile=opds-catalog;kind=acquisition\" template=\"/s?q={searchTerms}\"/></OpenSearchDescription>\n";
const OPDS2_JSON = {
 "metadata": {
  "title": "All \"books\"",
  "numberOfItems": 5,
  "itemsPerPage": 2,
  "currentPage": 2
 },
 "links": [
  {
   "rel": "self",
   "href": "/opds/all?page=2",
   "type": "application/opds+json"
  },
  {
   "rel": "first",
   "href": "/o?page=1",
   "type": "application/opds+json"
  },
  {
   "rel": "previous",
   "href": "/o?page=1",
   "type": "application/opds+json"
  },
  {
   "rel": "next",
   "href": "/o?page=3",
   "type": "application/opds+json"
  },
  {
   "rel": "last",
   "href": "/o?page=3",
   "type": "application/opds+json"
  }
 ],
 "navigation": [
  {
   "title": "Home",
   "href": "/o",
   "type": "application/opds+json",
   "rel": "start"
  },
  {
   "title": "H2",
   "href": "/o2",
   "type": "application/opds+json"
  }
 ],
 "publications": [
  {
   "metadata": {
    "@type": "http://schema.org/Book",
    "identifier": "urn:book:1",
    "title": "Book <1>",
    "modified": "2026-03-01T10:00:00Z",
    "author": [
     "A & B",
     "C"
    ],
    "language": "en",
    "publisher": "P",
    "description": "Fun & games",
    "subject": [
     "Fic\"tion",
     "Sci"
    ],
    "belongsTo": {
     "series": {
      "name": "Roads",
      "position": 2
     }
    }
   },
   "links": [
    {
     "rel": "http://opds-spec.org/acquisition",
     "href": "/dl/1.epub",
     "type": "application/epub+zip",
     "properties": {
      "length": 1234
     }
    },
    {
     "rel": "http://opds-spec.org/acquisition/buy",
     "href": "/buy/1",
     "type": "text/html"
    },
    {
     "rel": "http://opds-spec.org/acquisition/sample",
     "href": "/s",
     "type": "a/b"
    },
    {
     "rel": "http://opds-spec.org/acquisition/borrow",
     "href": "/b",
     "type": "a/b"
    },
    {
     "rel": "http://opds-spec.org/acquisition/open-access",
     "href": "/o",
     "type": "a/b"
    },
    {
     "rel": "http://opds-spec.org/acquisition/subscribe",
     "href": "/su",
     "type": "a/b"
    }
   ],
   "images": [
    {
     "href": "/c/1.png",
     "type": "image/png"
    },
    {
     "href": "/t/1.webp",
     "type": "image/webp"
    }
   ]
  }
 ],
 "facets": [
  {
   "metadata": {
    "title": "Language"
   },
   "links": [
    {
     "title": "English",
     "href": "/o?l=en",
     "type": "application/opds+json",
     "properties": {
      "numberOfItems": 3
     }
    },
    {
     "title": "F2",
     "href": "/o?l=f",
     "type": "application/opds+json"
    }
   ]
  },
  {
   "metadata": {
    "title": "Other"
   },
   "links": [
    {
     "title": "G",
     "href": "/o?g",
     "type": "application/opds+json"
    }
   ]
  }
 ]
};

// ---------------------------------------------------------------- pinned output and the cases the first tests do not reach

const NSPKG = 'xmlns="http://www.idpf.org/2007/opf"';
const DCNS = 'xmlns:dc="http://purl.org/dc/elements/1.1/"';
const pkg = (md: string, manifest = '', spine = '', o: { version?: string; uid?: string | null; spineAttrs?: string; extra?: string } = {}) =>
  `<?xml version="1.0"?><package ${NSPKG} version="${o.version ?? '3.0'}"${o.uid === null ? '' : ` unique-identifier="${o.uid ?? 'u'}"`}><metadata ${DCNS} xmlns:opf="http://www.idpf.org/2007/opf">${md}</metadata><manifest>${manifest}</manifest><spine${o.spineAttrs ?? ''}>${spine}</spine>${o.extra ?? ''}</package>`;
const open = async (opf: string, extra: Record<string, string | Buffer> = {}) => openEpub(await epub2(opf, extra));
const MD = '<dc:identifier id="u">urn:uuid:1</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>';

test('isbn: both checksums, prefixes, and the ten-to-thirteen conversion', () => {
  assert.equal(isValidIsbn10('0306406152'), true);
  assert.equal(isValidIsbn10('080442957X'), true);
  assert.equal(isValidIsbn10('0306406153'), false);
  assert.equal(isValidIsbn10('030640615'), false);
  assert.equal(isValidIsbn10('03064061520'), false);
  assert.equal(isValidIsbn10('X306406152'), false);
  assert.equal(isValidIsbn10('030640615a'), false);
  assert.equal(isValidIsbn10('a306406152'), false);
  assert.equal(isValidIsbn10('0306406152\n'), false);
  assert.equal(isValidIsbn13('9780306406157'), true);
  assert.equal(isValidIsbn13('9790306406156'), true);
  assert.equal(isValidIsbn13('9780306406158'), false);
  assert.equal(isValidIsbn13('9770306406157'), false);
  assert.equal(isValidIsbn13('978030640615'), false);
  assert.equal(isValidIsbn13('97803064061570'), false);
  assert.equal(isValidIsbn13('978030640615X'), false);
  assert.equal(isValidIsbn13('x9780306406157'), false);
  assert.equal(toIsbn13('ISBN 978-0-306-40615-7'), '9780306406157');
  assert.equal(toIsbn13('isbn:0306406152'), '9780306406157');
  assert.equal(toIsbn13('ISBN0306406152'), '9780306406157');
  assert.equal(toIsbn13('URN:ISBN:0 306 40615 2'), '9780306406157');
  assert.equal(toIsbn13('080442957x'), '9780804429573');
  assert.equal(toIsbn13('9790306406156'), '9790306406156');
  assert.equal(toIsbn13('0000000000'), '9780000000002');
  assert.equal(toIsbn13('978030640615X'), undefined);
  assert.equal(toIsbn13(''), undefined);
});

test('resolveHref: every kind of link', () => {
  assert.deepEqual(resolveHref('OPS/book.opf', 'mailto:a@b.c'), { external: 'mailto:a@b.c' });
  assert.deepEqual(resolveHref('OPS/book.opf', 'HTTP://x'), { external: 'HTTP://x' });
  assert.deepEqual(resolveHref('OPS/book.opf', 'c:/x'), { external: 'c:/x' });
  assert.deepEqual(resolveHref('OPS/book.opf', 'a.b+c-d:x'), { external: 'a.b+c-d:x' });
  assert.deepEqual(resolveHref('OPS/book.opf', '1a:x'), { path: 'OPS/1a:x' });
  assert.deepEqual(resolveHref('OPS/book.opf', './a//b/./c.xhtml'), { path: 'OPS/a/b/c.xhtml' });
  assert.deepEqual(resolveHref('book.opf', 'a.xhtml'), { path: 'a.xhtml' });
  assert.deepEqual(resolveHref('OPS/a/b.opf', '../../x.xhtml'), { path: 'x.xhtml' });
  assert.deepEqual(resolveHref('OPS/a/b.opf', 'x/../y/../z.xhtml'), { path: 'OPS/a/z.xhtml' });
});

test('resolveHref: fragments, queries, and a link with no path of its own', () => {
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'd.xhtml#sec?x'), { path: 'OPS/d.xhtml', fragment: 'sec?x' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'd.xhtml?x=1#sec'), { path: 'OPS/d.xhtml', fragment: 'sec' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'd.xhtml#'), { path: 'OPS/d.xhtml', fragment: '' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', '#sec'), { path: 'OPS/c.xhtml', fragment: 'sec' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', '?q=1'), { path: 'OPS/c.xhtml' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', ''), { path: 'OPS/c.xhtml' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'd%20e.xhtml#a%20b'), { path: 'OPS/d e.xhtml', fragment: 'a%20b' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'd.xhtml%3Fx'), { path: 'OPS/d.xhtml?x' });
  assert.deepEqual(resolveHref('OPS/c.xhtml', 'caf%C3%A9.xhtml'), { path: 'OPS/café.xhtml' });
});

test('resolveHref refuses every way out of the package, encoded or not', () => {
  for (const bad of ['../x', '../../x', 'a/../../x', '%2e%2e/x', '%2E%2E/x', 'a/%2e%2e/%2e%2e/x', '/../x', '..']) assert.throws(() => resolveHref('a.opf', bad), /climbs out/, bad);
  assert.throws(() => resolveHref('OPS/a.opf', '../../x'), /climbs out/);
  assert.throws(() => resolveHref('OPS/a.opf', '/../x'), /climbs out/);
  for (const bad of ['a\\b', '..\\x', '..%5c..%5cx', '%5C', 'a%5Cb']) assert.throws(() => resolveHref('a/b.opf', bad), /backslash/, bad);
  for (const bad of ['a%00b', 'a%0Ab', '%1fx', 'a\nb', 'a\u0000']) assert.throws(() => resolveHref('a.opf', bad), /control character|percent/, bad);
  assert.throws(() => resolveHref('a.opf', '%E0%A4%A'), /percent-encoding/);
  assert.throws(() => resolveHref('a.opf', 'x\u0001'), /control character/);
  assert.throws(() => resolveHref('a.opf', '%ff'), /percent-encoding/);
  // the message quotes at most sixty characters of the link
  assert.throws(() => resolveHref('a.opf', `${'x'.repeat(100)}\\`), (e: Error) => e.message.length < 100 && /"x{60}" uses a backslash$/.test(e.message));
  assert.throws(() => resolveHref('a.opf', `${'../'.repeat(30)}`), (e: Error) => /"(\.\.\/){20}" climbs out of the package$/.test(e.message));
});

test('parseClock: every form, and nothing else', () => {
  const ok: [string, number][] = [['5', 5], ['5s', 5], ['5 s', 5], ['2.5s', 2.5], ['5ms', 0.005], ['3min', 180], ['3 min', 180], ['2h', 7200], ['1.5h', 5400], ['12:34', 754], ['01:02:03', 3723], ['1:2:3', 3723], ['100:00:00', 360000], ['0:30', 30], ['  2:03  ', 123], ['1:02:03.25', 3723.25], ['1h', 3600], ['1h30m', 5400], ['1h 30min', 5400], ['1h30min15s', 5415], ['45min', 2700], ['90m', 5400], ['90m30s', 5430], ['30s', 30], ['1.5min', 90], ['0.5h', 1800], ['1h0.5s', 3600.5]];
  for (const [s, v] of ok) assert.equal(parseClock(s), v, s);
  for (const bad of ['', ' ', 'soon', 'abc', '1:2:3:4', '1:', ':30', '1::30', '12:345', '1:2.5.5', '5x', '1h2', 'h', '1m2h', '-5', '5 hours', '1h 5x']) assert.equal(parseClock(bad), undefined, JSON.stringify(bad));
  assert.equal(parseClock('1'.repeat(400)), undefined);
  assert.equal(parseClock(`${'9'.repeat(400)}h`), undefined);
  assert.equal(parseClock(`${'9'.repeat(400)}:00:00`), undefined);
});

test('the package document: what is required, what only warns', async () => {
  const run = (opf: string, extra?: Record<string, string>) => open(opf, extra);
  await assert.rejects(run('<notpackage/>'), /does not start with <package>/);
  await assert.rejects(run(`<package ${NSPKG}><spine/><metadata/></package>`), /has no manifest/);
  await assert.rejects(run(`<package ${NSPKG}><manifest/><metadata/></package>`), /has no spine/);
  await assert.rejects(run(`<package ${NSPKG}><manifest/><spine/></package>`), /has no metadata/);
  const e = await run(`<package ${NSPKG}><metadata/><manifest/><spine/></package>`);
  assert.equal(e.version, '2.0');
  assert.equal(e.packagePath, 'OPS/book.opf');
  assert.equal(e.metadata.title, '');
  assert.deepEqual([...e.warnings].sort(), ['the book has no title', 'the spine is empty']);
  assert.equal(e.tocSource, 'none');
  assert.deepEqual(e.toc, []);
  assert.equal(e.cover, undefined);
  assert.equal('cover' in e, false);
  assert.deepEqual([e.metadata.creators, e.metadata.contributors, e.metadata.narrators, e.metadata.languages, e.metadata.subjects, e.metadata.identifiers], [[], [], [], [], [], []]);
  for (const k of ['subtitle', 'language', 'publisher', 'date', 'description', 'rights', 'uniqueIdentifier', 'isbn', 'series', 'modified', 'durationSec']) assert.equal(k in e.metadata, false, k);
});

test('the manifest: attributes, duplicates, outside links, media types, fallbacks', async () => {
  const e = await open(pkg(MD, [
    '<item id="a" href="a.xhtml" media-type="Application/XHTML+xml" properties=" scripted  svg " fallback="b"/>',
    '<item id="a" href="dup.xhtml" media-type="x/y"/>',
    '<item id="b" href="b.xhtml" media-type="x/y"/>', '<item href="n.xhtml" media-type="x/y"/>', '<item id="n" media-type="x/y"/>', '<item id="m" href="m.xhtml"/>',
    '<item id="web" href="https://x.test/y" media-type="x/y"/>', '<item id="e" href="" media-type="x/y"/>',
  ].join(''), '<itemref idref="a"/><itemref idref="b" linear="yes"/><itemref idref="b" linear="no"/><itemref/><itemref idref="nope"/>'));
  assert.deepEqual(e.manifest, [
    { id: 'a', path: 'OPS/a.xhtml', mediaType: 'application/xhtml+xml', properties: ['scripted', 'svg'], fallback: 'b' },
    { id: 'b', path: 'OPS/b.xhtml', mediaType: 'x/y', properties: [] },
  ]);
  assert.equal('fallback' in e.manifest[1]!, false);
  assert.deepEqual(e.spine, [{ id: 'a', path: 'OPS/a.xhtml', linear: true }, { id: 'b', path: 'OPS/b.xhtml', linear: true }, { id: 'b', path: 'OPS/b.xhtml', linear: false }]);
  const w = e.warnings.join('|');
  assert.match(w, /the manifest id a is used twice/);
  assert.match(w, /the manifest item web is outside the book/);
  assert.equal((w.match(/lacks id, href or media-type/g) ?? []).length, 4);
  assert.match(w, /the spine names "", which is not in the manifest/);
  assert.match(w, /the spine names "nope"/);
  assert.doesNotMatch(w, /the spine is empty/);
  // a manifest item that climbs out of the package is refused outright
  await assert.rejects(open(pkg(MD, '<item id="x" href="../../../x" media-type="a/b"/>', '')), /climbs out/);
  // a long idref is quoted to forty characters
  const long = await open(pkg(MD, '', `<itemref idref="${'z'.repeat(80)}"/>`));
  assert.ok(long.warnings.includes(`the spine names "${'z'.repeat(40)}", which is not in the manifest`));
  assert.ok(long.warnings.includes('the spine is empty'));
});

test('metadata: titles, subtitle and collection, creators, contributors, narrators', async () => {
  const e = await open(pkg([
    '<dc:identifier id="u">x</dc:identifier>',
    '<dc:title id="t0">  Spaced \n  Out </dc:title><dc:title id="t1">Main Title</dc:title><meta refines="#t1" property="title-type">main</meta>',
    '<dc:title id="t2">Sub</dc:title><meta refines="#t2" property="title-type">subtitle</meta>',
    '<dc:title id="t3">The Collection</dc:title><meta refines="#t3" property="title-type">collection</meta>',
    '<dc:creator id="c1">Ann</dc:creator><meta refines="#c1" property="role">TRL</meta><meta refines="#c1" property="file-as">Ann, A.</meta>',
    '<dc:creator opf:role="ILL" opf:file-as="Bee, B.">Bee</dc:creator><dc:creator>   </dc:creator><dc:creator>Cee</dc:creator>',
    '<dc:contributor id="n1">Narr One</dc:contributor><meta refines="#n1" property="role">nrt</meta><dc:contributor opf:role="nrt">Narr Two</dc:contributor><dc:contributor opf:role="edt">Edith</dc:contributor>',
    '<meta property="media:narrator">Meta Narr</meta><meta name="calibre:narrator" content="Cal Narr"/><meta name="narrator" content="Plain Narr"/><meta property="media:narrator">  </meta><meta name="other" content="no"/>',
    '<dc:language>en</dc:language>',
  ].join('')));
  assert.equal(e.metadata.title, 'Main Title');
  assert.equal(e.metadata.subtitle, 'Sub');
  assert.deepEqual(e.metadata.series, { name: 'The Collection' });
  assert.deepEqual(e.metadata.creators, [{ name: 'Ann', role: 'trl', fileAs: 'Ann, A.' }, { name: 'Bee', role: 'ill', fileAs: 'Bee, B.' }, { name: 'Cee', role: 'aut' }]);
  assert.deepEqual(e.metadata.contributors, [{ name: 'Narr One', role: 'nrt' }, { name: 'Narr Two', role: 'nrt' }, { name: 'Edith', role: 'edt' }]);
  assert.deepEqual(e.metadata.narrators, ['Narr One', 'Narr Two', 'Meta Narr', 'Cal Narr', 'Plain Narr']);
  assert.equal((await open(pkg('<dc:title>  Spaced \n  Out </dc:title><dc:title>Second</dc:title>'))).metadata.title, 'Spaced Out');
  assert.equal((await open(pkg('<dc:title id="t1">One</dc:title><meta refines="#t1" property="title-type">subtitle</meta><dc:title>Two</dc:title>'))).metadata.title, 'One');
  assert.equal((await open(pkg('<dc:title id="t1">One</dc:title><meta refines="t1" property="title-type">main</meta><dc:title id="t2">Two</dc:title><meta refines="#t2" property="title-type">main</meta>'))).metadata.title, 'One');
  assert.equal((await open(pkg('<dc:title id="t1">One</dc:title><meta refines="#t1" property="role">main</meta><dc:title>Two</dc:title>'))).metadata.title, 'One');
  assert.equal((await open(pkg('<dc:title>   </dc:title>'))).warnings.includes('the book has no title'), true);
  assert.equal((await open(pkg('<dc:title>  </dc:title><dc:title>Real</dc:title>'))).metadata.title, '');
  assert.equal((await open(pkg('<dc:title>Plain</dc:title><title>no namespace</title>'))).metadata.title, 'Plain');
});

test('metadata: identifiers, the ISBN hunt, unique identifier', async () => {
  const e = await open(pkg([
    '<dc:identifier id="u">urn:uuid:abc</dc:identifier>', '<dc:identifier opf:scheme="DOI">10.1/x</dc:identifier>', '<dc:identifier id="i3">book-3</dc:identifier><meta refines="#i3" property="identifier-type">Custom</meta>',
    '<dc:identifier>  </dc:identifier><dc:identifier>978-0-306-40615-7</dc:identifier><dc:title>T</dc:title>',
  ].join('')));
  assert.deepEqual(e.metadata.identifiers, [{ value: 'urn:uuid:abc' }, { value: '10.1/x', scheme: 'DOI' }, { value: 'book-3', scheme: 'Custom' }, { value: '978-0-306-40615-7' }]);
  assert.equal(e.metadata.uniqueIdentifier, 'urn:uuid:abc');
  assert.equal(e.metadata.isbn, '9780306406157');
  const isbn = async (id: string, attrs = '') => (await open(pkg(`<dc:identifier ${attrs}>${id}</dc:identifier>${MD.replace('<dc:identifier id="u">urn:uuid:1</dc:identifier>', '')}`))).metadata.isbn;
  assert.equal(await isbn('0306406152'), '9780306406157');
  assert.equal(await isbn('0-306-40615-2'), '9780306406157');
  assert.equal(await isbn('0-306-40615-X'), undefined);
  assert.equal(await isbn('080442957X'), '9780804429573');
  assert.equal(await isbn('080442957x'), '9780804429573');
  assert.equal(await isbn('9780306406157'), '9780306406157');
  assert.equal(await isbn('9780306406158'), undefined);
  assert.equal(await isbn('ISBN 9780306406157'), '9780306406157');
  assert.equal(await isbn('9780306406157', 'opf:scheme="ISBN"'), '9780306406157');
  assert.equal(await isbn('abc'), undefined);
  assert.equal(await isbn('12345678'), undefined);
  assert.equal(await isbn('12345678901234567890'), undefined);
  assert.equal(await isbn('urn:uuid:11111111-2222-3333-4444-555555555555'), undefined);
  assert.equal(await isbn('9780306406157', 'opf:scheme="uuid"'), '9780306406157');
  assert.equal(await isbn('0306406152 and more'), undefined);
  // the unique identifier is the one the package names, and nothing without a name for it
  assert.equal((await open(pkg('<dc:identifier id="a">A</dc:identifier><dc:identifier id="b">B</dc:identifier>', '', '', { uid: 'b' }))).metadata.uniqueIdentifier, 'B');
  assert.equal('uniqueIdentifier' in (await open(pkg('<dc:identifier id="a">A</dc:identifier>', '', '', { uid: 'zz' }))).metadata, false);
  assert.equal('uniqueIdentifier' in (await open(pkg('<dc:identifier id="a">A</dc:identifier>', '', '', { uid: null }))).metadata, false);
  assert.equal('uniqueIdentifier' in (await open(pkg('<dc:identifier>A</dc:identifier>', '', '', { uid: '' }))).metadata, false);
});

test('metadata: series from collections, calibre and the collection title', async () => {
  const coll = (inner: string) => open(pkg(`${MD}${inner}`));
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="group-position">2.5</meta>')).metadata.series, { name: 'Epics', index: 2.5 });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="collection-type">series</meta>')).metadata.series, { name: 'Epics' });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="group-position">zero</meta>')).metadata.series, { name: 'Epics' });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="group-position">0</meta>')).metadata.series, { name: 'Epics', index: 0 });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="group-position">1e999</meta>')).metadata.series, { name: 'Epics' });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#c" property="group-position"></meta>')).metadata.series, { name: 'Epics' });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="c" property="group-position">3</meta>')).metadata.series, { name: 'Epics', index: 3 });
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta refines="#other" property="group-position">3</meta>')).metadata.series, { name: 'Epics' });
  assert.equal((await coll('<meta property="belongs-to-collection" id="c">Set</meta><meta refines="#c" property="collection-type">set</meta>')).metadata.series, undefined);
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c1">Set</meta><meta refines="#c1" property="collection-type">set</meta><meta property="belongs-to-collection" id="c2">Real</meta>')).metadata.series, { name: 'Real' });
  assert.equal((await coll('<meta property="belongs-to-collection" id="c">   </meta>')).metadata.series, undefined);
  assert.deepEqual((await coll('<meta name="calibre:series" content="  Saga  "/><meta name="calibre:series_index" content="0"/>')).metadata.series, { name: 'Saga', index: 0 });
  assert.deepEqual((await coll('<meta name="calibre:series" content="Saga"/>')).metadata.series, { name: 'Saga' });
  assert.deepEqual((await coll('<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="x"/>')).metadata.series, { name: 'Saga' });
  assert.deepEqual((await coll('<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content=""/>')).metadata.series, { name: 'Saga', index: 0 });
  assert.equal((await coll('<meta name="calibre:series" content="  "/>')).metadata.series, undefined);
  assert.deepEqual((await coll('<meta property="belongs-to-collection" id="c">Epics</meta><meta name="calibre:series" content="Saga"/>')).metadata.series, { name: 'Epics' });
});

test('metadata: duration, languages, text fields, subjects, rights, modified', async () => {
  const e = await open(pkg([
    '<dc:identifier id="u">u</dc:identifier><dc:title>T</dc:title>',
    '<dc:language>EN_us</dc:language><dc:language>bad lang!</dc:language><dc:language>x</dc:language><dc:language>fra</dc:language><dc:language>zh-Hant-TW</dc:language><dc:language>toolong-</dc:language>',
    '<dc:publisher>  Pub  \n Co </dc:publisher><dc:date> 2019-03 </dc:date><dc:rights> (c) me </dc:rights>',
    '<dc:description>  Some &lt;b&gt;bold&lt;/b&gt; text\n and <i>more</i>  </dc:description>',
    '<dc:subject>One</dc:subject><dc:subject> </dc:subject><dc:subject>Two  Three</dc:subject>',
    '<meta property="dcterms:modified"> 2024-01-02T03:04:05Z </meta>',
    '<meta property="media:duration" refines="#x">9:00:00</meta><meta property="media:duration">0:02:30</meta>',
  ].join('')));
  assert.deepEqual(e.metadata.languages, ['en-us', 'fra', 'zh-hant-tw']);
  assert.equal(e.metadata.language, 'en-us');
  assert.equal(e.metadata.publisher, 'Pub Co');
  assert.equal(e.metadata.date, '2019-03');
  assert.equal(e.metadata.rights, '(c) me');
  assert.equal(e.metadata.description, 'Some bold text and more');
  assert.deepEqual(e.metadata.subjects, ['One', 'Two Three']);
  assert.equal(e.metadata.modified, '2024-01-02T03:04:05Z');
  assert.equal(e.metadata.durationSec, 150);
  const none = await open(pkg(`${MD}<meta property="media:duration" refines="#x">1:00:00</meta><meta property="media:duration">soon</meta>`));
  assert.equal('durationSec' in none.metadata, false);
  const emptyDesc = await open(pkg(`${MD}<dc:description> <br/> </dc:description><dc:publisher> </dc:publisher><dc:date></dc:date>`));
  assert.equal('description' in emptyDesc.metadata, false);
  assert.equal('publisher' in emptyDesc.metadata, false);
  assert.equal('date' in emptyDesc.metadata, false);
  assert.equal('language' in (await open(pkg('<dc:language>!!</dc:language>'))).metadata, false);
  assert.deepEqual((await open(pkg('<dc:language>ab-12345678</dc:language><dc:language>ab-123456789</dc:language><dc:language>a</dc:language><dc:language>abcd</dc:language><dc:language>abc</dc:language>'))).metadata.languages, ['ab-12345678', 'abc']);
});

test('the cover: by property, by meta, by guide, by id; each only as an image', async () => {
  const items = '<item id="p" href="p.png" media-type="image/png" properties="cover-image"/><item id="m" href="m.jpg" media-type="image/jpeg"/><item id="g" href="g.gif" media-type="image/gif"/><item id="cover" href="c.jpg" media-type="image/jpeg"/><item id="x" href="x.html" media-type="text/html"/>';
  const cov = async (md: string, manifest = items, extra = '') => (await open(pkg(MD + md, manifest, '', { extra }))).cover?.id;
  assert.equal(await cov('<meta name="cover" content="m"/>'), 'p');
  assert.equal(await cov('<meta name="cover" content="m"/>', items.replace(' properties="cover-image"', '')), 'm');
  assert.equal(await cov('<meta name="cover" content="x"/>', items.replace(' properties="cover-image"', '')), 'cover');
  assert.equal(await cov('<meta name="cover" content="nope"/>', items.replace(' properties="cover-image"', '')), 'cover');
  const noProp = items.replace(' properties="cover-image"', '');
  assert.equal(await cov('', noProp, '<guide><reference type="cover" href="g.gif"/></guide>'), 'g');
  assert.equal(await cov('', noProp, '<guide><reference type="other" href="g.gif"/><reference type="cover" href="m.jpg"/></guide>'), 'm');
  assert.equal(await cov('', noProp, '<guide><reference type="cover" href="x.html"/></guide>'), 'cover');
  assert.equal(await cov('', noProp, '<guide><reference type="cover" href="nowhere.png"/></guide>'), 'cover');
  assert.equal(await cov('', noProp, '<guide><reference type="cover"/></guide>'), 'cover');
  assert.equal(await cov('', noProp, '<guide><reference type="cover" href="http://x/y.png"/></guide>'), 'cover');
  assert.equal(await cov('', noProp, '<guide/>'), 'cover');
  assert.equal(await cov('', noProp.replace('id="cover"', 'id="cover-image"')), 'cover-image');
  assert.equal(await cov('', noProp.replace('id="cover"', 'id="coverimage"')), 'coverimage');
  assert.equal(await cov('', noProp.replace('id="cover"', 'id="Cover"')), 'Cover');
  assert.equal(await cov('', noProp.replace('id="cover"', 'id="mycover"')), undefined);
  assert.equal(await cov('', noProp.replace('id="cover"', 'id="cover2"')), undefined);
  assert.equal(await cov('', noProp.replace('image/jpeg"/><item id="x"', 'text/html"/><item id="x"')), undefined);
});

test('the table of contents: nav first, NCX when there is none or it is empty or broken', async () => {
  const NAVDOC = (inner: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${inner}</body></html>`;
  const man = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>';
  const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text> From  NCX </text></navLabel><content src="c1.xhtml#a"/></navPoint></navMap></ncx>';
  const nav = (n: string) => NAVDOC(n);
  const go = (navXml: string | undefined, o: { withNcx?: boolean; spineToc?: string; manifest?: string } = {}) =>
    open(pkg(MD, o.manifest ?? man, '<itemref idref="c1"/>', { spineAttrs: o.spineToc ? ` toc="${o.spineToc}"` : '' }), { ...(navXml !== undefined ? { 'OPS/nav.xhtml': navXml } : {}), ...(o.withNcx === false ? {} : { 'OPS/toc.ncx': ncx }) });
  const good = nav('<nav epub:type="toc"><ol><li><a href="c1.xhtml#s1">One</a><ol><li><span>Group</span><ol><li><a href="http://x.test/y">Out</a></li></ol></li><li><a href="#top">Self</a></li></ol></li><li><span> </span></li><li></li><li><a>No link</a></li><li><span>Only span</span></li></ol></nav>');
  const a = await go(good);
  assert.equal(a.tocSource, 'nav');
  assert.deepEqual(a.toc, [
    { title: 'One', path: 'OPS/c1.xhtml', fragment: 's1', children: [{ title: 'Group', children: [{ title: 'Out', href: 'http://x.test/y', children: [] }] }, { title: 'Self', path: 'OPS/nav.xhtml', fragment: 'top', children: [] }] },
    { title: 'No link', children: [] }, { title: 'Only span', children: [] },
  ]);
  assert.equal('path' in a.toc[1]!, false);
  assert.deepEqual(a.warnings.filter((w) => !/Spine|spine/.test(w)), []);
  // nav of another type, or two navs: the toc one is used; the type is a token list
  assert.equal((await go(nav('<nav epub:type="landmarks"><ol><li><a href="c1.xhtml">L</a></li></ol></nav><nav epub:type="page-list toc"><ol><li><a href="c1.xhtml">Real</a></li></ol></nav>'))).toc[0]!.title, 'Real');
  assert.equal((await go(nav('<div><section><nav epub:type="toc"><ol><li><a href="c1.xhtml">Deep</a></li></ol></nav></section></div>'))).toc[0]!.title, 'Deep');
  assert.equal((await go(nav('<nav epub:type="toc"><h1>No list</h1></nav>'))).tocSource, 'ncx');
  assert.equal((await go(nav('<nav epub:type="toctop"><ol><li><a href="c1.xhtml">X</a></li></ol></nav>'))).tocSource, 'ncx');
  assert.equal((await go(nav('<nav><ol><li><a href="c1.xhtml">X</a></li></ol></nav>'))).tocSource, 'ncx');
  assert.equal((await go(nav('<nav epub:type="toc"><ol><li><span> </span></li></ol></nav>'))).tocSource, 'ncx');
  const b = await go(nav('<nav epub:type="landmarks"/>'));
  assert.deepEqual([b.tocSource, b.toc[0]!.title, b.toc[0]!.path, b.toc[0]!.fragment], ['ncx', 'From NCX', 'OPS/c1.xhtml', 'a']);
  // a broken nav document warns, then the NCX is used; a missing file is skipped without a warning
  const c = await go('<html><body><nav');
  assert.equal(c.tocSource, 'ncx');
  assert.ok(c.warnings.some((w) => /the navigation document is not well-formed XML/.test(w)));
  const d = await go(undefined);
  assert.equal(d.tocSource, 'ncx');
  assert.deepEqual(d.warnings, []);
  // NCX named by the spine, or found by type; a broken NCX warns and leaves none
  const e = await go(undefined, { spineToc: 'other', manifest: man.replace('id="ncx"', 'id="other"') });
  assert.equal(e.tocSource, 'ncx');
  const f = await go(undefined, { spineToc: 'ghost' });
  assert.equal(f.tocSource, 'ncx');
  const g = await open(pkg(MD, man, '', {}), { 'OPS/toc.ncx': '<ncx' });
  assert.equal(g.tocSource, 'none');
  assert.ok(g.warnings.some((w) => /the NCX is not well-formed XML/.test(w)));
  const h = await open(pkg(MD, man.replace(' properties="nav"', ''), ''), { 'OPS/nav.xhtml': good, 'OPS/toc.ncx': '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"/>' });
  assert.deepEqual([h.tocSource, h.toc], ['none', []]);
  assert.equal((await go(nav('<nav epub:type="toc"><ol/></nav>'), { withNcx: false })).tocSource, 'none');
  const i = await open(pkg(MD, '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>', ''), { 'OPS/nav.xhtml': good });
  assert.equal(i.tocSource, 'nav');
  // nesting is cut at 24 levels, in both forms
  const deepNav = (n: number) => nav(`<nav epub:type="toc">${'<ol><li><a href="c1.xhtml">L</a>'.repeat(n)}${'</li></ol>'.repeat(n)}</nav>`);
  const depthOf = (t: readonly { children: readonly unknown[] }[]): number => (t.length ? 1 + depthOf(t[0]!.children as never) : 0);
  assert.equal(depthOf((await go(deepNav(26))).toc), 25);
  assert.equal(depthOf((await go(deepNav(10))).toc), 10);
  const deepNcx = (n: number) => `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>${'<navPoint><navLabel><text>L</text></navLabel><content src="c1.xhtml"/>'.repeat(n)}${'</navPoint>'.repeat(n)}</navMap></ncx>`;
  const withNcx = async (x: string) => open(pkg(MD, man.replace(' properties="nav"', ''), ''), { 'OPS/toc.ncx': x });
  assert.equal(depthOf((await withNcx(deepNcx(30))).toc), 25);
  assert.equal(depthOf((await withNcx(deepNcx(5))).toc), 5);
  const noMap = await withNcx('<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><head/></ncx>');
  assert.deepEqual(noMap.toc, []);
  const bare = await withNcx('<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint/><navPoint><navLabel/><content/></navPoint><navPoint><navLabel><text>T</text></navLabel><content src="http://x.test/"/></navPoint><navPoint><content src="../../../x"/></navPoint></navMap></ncx>');
  assert.deepEqual(bare.toc, [{ title: '', children: [] }, { title: '', children: [] }, { title: 'T', href: 'http://x.test/', children: [] }, { title: '', children: [] }]);
});

test('chapters() pairs spine items with the titles the table of contents gives them', async () => {
  const man = '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>';
  const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>First</text></navLabel><content src="a.xhtml"/><navPoint><navLabel><text>Nested B</text></navLabel><content src="b.xhtml"/></navPoint></navPoint><navPoint><navLabel><text>Again A</text></navLabel><content src="a.xhtml#x"/></navPoint><navPoint><navLabel><text></text></navLabel><content src="c.xhtml"/></navPoint><navPoint><navLabel><text>No file</text></navLabel></navPoint></navMap></ncx>';
  const e = await open(pkg(MD, man, '<itemref idref="a"/><itemref idref="b" linear="no"/><itemref idref="c"/>'), { 'OPS/toc.ncx': ncx });
  assert.deepEqual(chapters(e), [{ path: 'OPS/a.xhtml', linear: true, title: 'First' }, { path: 'OPS/b.xhtml', linear: false, title: 'Nested B' }, { path: 'OPS/c.xhtml', linear: true }]);
  assert.equal('title' in chapters(e)[2]!, false);
});

test('encryption: font obfuscation, anything else, and a broken file', async () => {
  const enc = (...algs: (string | undefined)[]) => `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">${algs.map((a) => `<enc:EncryptedData>${a === undefined ? '' : `<enc:EncryptionMethod Algorithm="${a}"/>`}</enc:EncryptedData>`).join('')}</encryption>`;
  const FONT1 = 'http://www.idpf.org/2008/embedding';
  const FONT2 = 'http://ns.adobe.com/pdf/enc#RC';
  const drm = async (x: string) => (await open(OPF2, { 'META-INF/encryption.xml': x })).drm;
  assert.equal(await drm(enc(FONT1, FONT2)), false);
  assert.equal(await drm(enc(FONT1, 'http://www.w3.org/2001/04/xmlenc#aes256-cbc')), true);
  assert.equal(await drm(enc(undefined)), true);
  assert.equal(await drm(enc(FONT1.toUpperCase())), true);
  assert.equal(await drm(enc()), false);
  assert.equal(await drm('<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><Other/></encryption>'), false);
  assert.equal(await drm('<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>'), true);
  const broken = await open(OPF2, { 'META-INF/encryption.xml': '<encryption' });
  assert.equal(broken.drm, true);
  assert.ok(broken.warnings.some((w) => /encryption\.xml is not well-formed XML/.test(w)));
  assert.equal((await open(OPF2)).drm, false);
  assert.equal((await open(OPF2, { 'META-INF/rights.xml': '' })).drm, true);
});

test('audiobooks: an audio spine, or more audio files than spine items', async () => {
  const au = (n: number) => Array.from({ length: n }, (_, i) => `<item id="a${i}" href="a${i}.mp3" media-type="Audio/MPEG"/>`).join('');
  const txt = '<item id="t" href="t.xhtml" media-type="application/xhtml+xml"/>';
  const ref = (...ids: string[]) => ids.map((i) => `<itemref idref="${i}"/>`).join('');
  assert.equal((await open(pkg(MD, au(1), ref('a0')))).isAudiobook, true);
  assert.equal((await open(pkg(MD, txt + au(1), ref('t', 'a0')))).isAudiobook, true);
  assert.equal((await open(pkg(MD, txt + au(2), ref('t')))).isAudiobook, true);
  assert.equal((await open(pkg(MD, txt + au(1), ref('t')))).isAudiobook, false);
  assert.equal((await open(pkg(MD, txt + au(2), ref('t', 't')))).isAudiobook, false);
  assert.equal((await open(pkg(MD, au(2), ''))).isAudiobook, false);
  assert.equal((await open(pkg(MD, txt, ref('t')))).isAudiobook, false);
});

test('container.xml: which rootfile, and what is refused', async () => {
  const cont = (inner: string) => `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">${inner}</container>`;
  const mk = (c: string, files: Record<string, string> = {}) => raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': c, 'OPS/book.opf': OPF2, 'other/pkg.opf': OPF2.replace('Old Book', 'Other'), ...files });
  const title = async (c: string) => openEpub(await mk(c)).metadata.title;
  assert.equal(await title(cont('<rootfiles><rootfile full-path="other/pkg.opf" media-type="text/plain"/><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles>')), 'Old Book');
  assert.equal(await title(cont('<rootfiles><rootfile full-path="other/pkg.opf" media-type="text/plain"/><rootfile full-path="OPS/book.opf"/></rootfiles>')), 'Other');
  assert.equal(await title(cont('<rootfiles><rootfile full-path="/OPS/book.opf"/></rootfiles>')), 'Old Book');
  assert.equal(await title(cont('<rootfiles><rootfile full-path="./OPS/../OPS//book.opf"/></rootfiles>')), 'Old Book');
  assert.equal(await title(cont('<other><rootfile full-path="other/pkg.opf"/></other><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles>')), 'Old Book');
  assert.equal(await title(cont('<rootfiles><other full-path="other/pkg.opf"/><rootfile full-path="OPS/book.opf"/></rootfiles>')), 'Old Book');
  await assert.rejects(async () => title(cont('<rootfiles><rootfile media-type="application/oebps-package+xml"/></rootfiles>')), /names no package/);
  await assert.rejects(async () => title(cont('<rootfiles><rootfile full-path=""/></rootfiles>')), /names no package/);
  await assert.rejects(async () => title(cont('<rootfiles><rootfile full-path="http://x.test/b.opf"/></rootfiles>')), /not inside the archive/);
  await assert.rejects(async () => title(cont('<rootfiles><rootfile full-path="..%2f..%2fx.opf"/></rootfiles>')), /climbs out|not in the archive/);
  await assert.rejects(async () => title(cont('<rootfiles><rootfile full-path="OPS\\book.opf"/></rootfiles>')), /backslash/);
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'META-INF/container.xml': '<container' })), /^container\.xml is not well-formed XML|container\.xml is not well-formed XML/);
});

test('xml reading: byte-order marks and the one simple doctype', async () => {
  const withBom = `\ufeff${OPF2}`;
  assert.equal(openEpub(await epub2(withBom)).metadata.title, 'Old Book');
  const dt = OPF2.replace('<package', '<!DOCTYPE package SYSTEM "x.dtd"><package');
  assert.equal(openEpub(await epub2(dt)).metadata.title, 'Old Book');
  const lower = OPF2.replace('<package', '<!doctype  package><package');
  assert.equal(openEpub(await epub2(lower)).metadata.title, 'Old Book');
  const subset = OPF2.replace('<package', '<!DOCTYPE package [<!ENTITY a "b">]><package');
  await assert.rejects(async () => openEpub(await epub2(subset)), /the package document is not well-formed XML/);
  const bombEntity = OPF2.replace('<package', '<!DOCTYPE package [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><package').replace('Old Book', '&b;');
  await assert.rejects(async () => openEpub(await epub2(bombEntity)), /not well-formed/);
  const decoyThenReal = OPF2.replace('<package', '<!DOCTYPE package [<!ENTITY a "<!DOCTYPE x>">]><package');
  await assert.rejects(async () => openEpub(await epub2(decoyThenReal)), /not well-formed/);
});

test('archive limits, boundaries, and damage', async () => {
  const z = await epub2(OPF2, { 'OPS/a.txt': 'aaa', 'OPS/b.txt': 'bbb' });
  const names = openEpub(z).read('mimetype');
  assert.equal(names.toString(), 'application/epub+zip');
  // five files; the limit is on files, and equal is fine
  assert.doesNotThrow(() => openEpub(z, { maxEntries: 5 }));
  assert.throws(() => openEpub(z, { maxEntries: 4 }), /too many files/);
  const sizes = 'application/epub+zip'.length + CONTAINER.length + OPF2.length;
  const plain = await epub2(OPF2);
  assert.doesNotThrow(() => openEpub(plain, { maxTotalBytes: sizes }));
  assert.throws(() => openEpub(plain, { maxTotalBytes: sizes - 1 }), /larger than allowed when unpacked/);
  const lim = Buffer.byteLength(OPF2);
  const e = openEpub(await epub2(OPF2, { 'OPS/ten.bin': Buffer.alloc(lim, 1) }), { maxEntryBytes: lim });
  assert.equal(e.read('OPS/ten.bin').length, lim);
  assert.throws(() => openEpub(z, { maxEntryBytes: lim - 1 }), /OPS\/book\.opf is larger than \d+ bytes$/);
  assert.throws(() => openEpub(z, { maxEntryBytes: 20 }), /is larger than 20 bytes/);
  // the ratio rule applies above a megabyte, and only past a thousand times
  const mb = Buffer.alloc(1_000_000);
  const small = openEpub(await epub2(OPF2, { 'OPS/mb.bin': mb }));
  assert.equal(small.read('OPS/mb.bin').length, 1_000_000);
  const bigger = openEpub(await epub2(OPF2, { 'OPS/mb.bin': Buffer.alloc(1_000_001) }));
  assert.throws(() => bigger.read('OPS/mb.bin'), /OPS\/mb\.bin expands more than a thousand times$/);
  const rnd = Buffer.alloc(2_000_000);
  for (let i = 0; i < rnd.length; i++) rnd[i] = (i * 2654435761) >>> 24;
  const noisy = openEpub(await epub2(OPF2, { 'OPS/n.bin': rnd }));
  assert.equal(noisy.read('OPS/n.bin').length, 2_000_000);
  // a stored entry whose bytes were changed fails its checksum and is called damaged
  const zz = Buffer.from(await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'store' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/book.opf', data: OPF2 }, { name: 'OPS/s.txt', data: 'unchanged text here', method: 'store' }], { now: new Date(T) }));
  const at = zz.indexOf('unchanged text here');
  zz[at] = 0x58;
  assert.throws(() => openEpub(zz).read('OPS/s.txt'), /OPS\/s\.txt is damaged: /);
  // the file is found by its name in either Unicode form
  const nfd = 'OPS/cafe\u0301.txt';
  const f = openEpub(await epub2(OPF2, { [nfd]: 'x' }));
  assert.equal(f.read(nfd).toString(), 'x');
  assert.equal(f.read('OPS/caf\u00e9.txt').toString(), 'x');
  assert.throws(() => f.read('OPS/cafe.txt'), /OPS\/cafe\.txt is not in the archive/);
  // the zip errors are named
  assert.throws(() => openEpub(Buffer.alloc(0)), /not a zip file: /);
  assert.throws(() => openEpub(Buffer.from('PK\u0005\u0006'.padEnd(30, '\0'))), EpubError);
});

test('the zip comes with the mimetype first and stored; anything else only warns', async () => {
  const good = openEpub(await book());
  assert.deepEqual(good.warnings, []);
  const compressed = await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'deflate' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/book.opf', data: OPF2 }], { now: new Date(T) });
  assert.deepEqual(openEpub(compressed).warnings.filter((w) => /mimetype/.test(w)), ['mimetype is compressed; it should be stored']);
  const second = await raw({ 'META-INF/container.xml': CONTAINER, mimetype: 'application/epub+zip', 'OPS/book.opf': OPF2 }, ['META-INF/container.xml', 'mimetype', 'OPS/book.opf']);
  assert.deepEqual(openEpub(second).warnings.filter((w) => /mimetype/.test(w)), ['mimetype is not the first file in the archive']);
  const padded = await raw({ mimetype: ' application/epub+zip\n', 'META-INF/container.xml': CONTAINER, 'OPS/book.opf': OPF2 });
  assert.equal(openEpub(padded).version, '2.0');
});

test('a built EPUB: every file, byte for byte', async () => {
  const z = await book({ identifier: 'id <&> "q"', title: 'T <&>', language: 'fr', creators: ['A & B'], series: undefined as never, description: undefined as never, subjects: [], publisher: undefined as never, date: undefined as never, cover: undefined as never });
  const e = openEpub(z);
  const text = (n: string) => e.read(n).toString('utf8');
  assert.equal(text('mimetype'), 'application/epub+zip');
  assert.equal(text('META-INF/container.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n');
  assert.equal(text('OEBPS/content.opf'), '<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">id &lt;&amp;&gt; "q"</dc:identifier><dc:title>T &lt;&amp;&gt;</dc:title><dc:language>fr</dc:language><dc:creator>A &amp; B</dc:creator><meta property="dcterms:modified">2026-03-01T10:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>\n');
  assert.equal(text('OEBPS/ch2.xhtml'), '<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>Middle &amp; End</title></head><body><p>two</p></body></html>\n');
  assert.equal(text('OEBPS/nav.xhtml'), '<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><meta charset="utf-8"/><title>T &lt;&amp;&gt;</title></head><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">Start</a></li><li><a href="ch2.xhtml">Middle &amp; End</a></li></ol></nav></body></html>\n');
  assert.equal(text('OEBPS/toc.ncx'), '<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="id &lt;&amp;&gt; &quot;q&quot;"/></head><docTitle><text>T &lt;&amp;&gt;</text></docTitle><navMap><navPoint id="n1" playOrder="1"><navLabel><text>Start</text></navLabel><content src="ch1.xhtml"/></navPoint><navPoint id="n2" playOrder="2"><navLabel><text>Middle &amp; End</text></navLabel><content src="ch2.xhtml"/></navPoint></navMap></ncx>\n');
  assert.equal(e.metadata.identifiers[0]!.value, 'id <&> "q"');
  assert.deepEqual(e.warnings, []);
  assert.equal(e.cover, undefined);
  // the first file is the stored mimetype, and every file's date is the book's date
  const list = listZip(z).entries;
  assert.equal(list[0]!.name, 'mimetype');
  assert.equal(list[0]!.method, 0);
  assert.equal(list.find((x) => x.name === 'OEBPS/ch1.xhtml')!.method, 8);
  assert.equal(list.length, 7);
  // series, cover, optional fields
  const full = openEpub(await book({ series: { name: 'S <1>', index: 0 }, cover: { data: PNG, mediaType: 'image/webp' }, date: '2020', description: 'A & B', publisher: 'P & Q', subjects: ['x & y'] }));
  const opf = full.read('OEBPS/content.opf').toString();
  assert.match(opf, /<dc:publisher>P &amp; Q<\/dc:publisher><dc:date>2020<\/dc:date><dc:description>A &amp; B<\/dc:description><dc:subject>x &amp; y<\/dc:subject><meta property="belongs-to-collection" id="series">S &lt;1&gt;<\/meta><meta refines="#series" property="collection-type">series<\/meta><meta refines="#series" property="group-position">0<\/meta><meta property="dcterms:modified">/);
  assert.match(opf, /<item id="cover-image" href="cover\.webp" media-type="image\/webp" properties="cover-image"\/>/);
  assert.deepEqual(full.metadata.series, { name: 'S <1>', index: 0 });
  assert.equal(full.cover!.path, 'OEBPS/cover.webp');
  assert.equal(listZip(await book({ cover: { data: PNG, mediaType: 'image/jpeg' } })).entries.find((x) => x.name === 'OEBPS/cover.jpg')!.method, 0);
  assert.equal(listZip(await book({ cover: { data: PNG, mediaType: 'image/gif' } })).entries.some((x) => x.name === 'OEBPS/cover.gif'), true);
  assert.doesNotMatch(openEpub(await book({ series: { name: 'No index' } })).read('OEBPS/content.opf').toString(), /group-position/);
});

test('writing refuses what it cannot write safely', async () => {
  await assert.rejects(book({ identifier: '  ' }), /a book needs a title, an identifier and a language/);
  await assert.rejects(book({ title: '' }), EpubError);
  await assert.rejects(book({ language: '' }), EpubError);
  await assert.rejects(book({ language: 'e' }), EpubError);
  await assert.rejects(book({ language: 'engl' }), EpubError);
  await assert.rejects(book({ language: 'en-' }), EpubError);
  await assert.rejects(book({ language: 'en_GB' }), EpubError);
  await assert.rejects(book({ language: 'en-GB\n' }), EpubError);
  await assert.rejects(book({ language: ' en' }), EpubError);
  await assert.rejects(book({ language: 'x1' }), EpubError);
  for (const ok of ['en', 'eng', 'en-GB', 'zh-Hant-TW', 'EN']) await assert.doesNotReject(book({ language: ok }), ok);
  await assert.rejects(book({ chapters: [] }), /at least one chapter/);
  await assert.rejects(book({ modified: 'yesterday' }), /modified is not a date/);
  await assert.rejects(book({ cover: { data: PNG, mediaType: 'image/svg+xml"/><x a="' as never } }), /cover must be/);
  await assert.rejects(book({ cover: { data: PNG, mediaType: 'toString' as never } }), /cover must be/);
  await assert.rejects(book({ series: { name: 'S', index: Number.NaN } }), /not a finite number/);
  await assert.rejects(book({ series: { name: 'S', index: '1"/><x/>' as never } }), EpubError);
  await assert.rejects(book({ series: { name: 'S', index: Number.POSITIVE_INFINITY } }), EpubError);
});

test('a built book survives hostile text in every field', async () => {
  const evil = '</dc:title><x a="1"/>&<![CDATA[ ]]>\u0000\u0001"\'';
  const e = openEpub(await book({ title: evil, identifier: evil, creators: [evil], publisher: evil, description: evil, subjects: [evil], series: { name: evil, index: 1 }, date: evil, chapters: [{ title: evil, body: '<p/>' }] }));
  assert.equal(e.metadata.creators.length, 1);
  assert.equal(e.metadata.subjects.length, 1);
  assert.equal(e.metadata.title, evil.replace(/[\u0000\u0001]/g, ''));
  assert.equal(e.metadata.identifiers[0]!.value, evil.replace(/[\u0000\u0001]/g, ''));
  assert.deepEqual(e.warnings, []);
  assert.equal(e.toc[0]!.title.includes('x a='), true);
  assert.equal(e.metadata.series!.name.startsWith('</dc:title>'), true);
});

test('feeds: exact output for navigation, acquisition and OpenSearch', () => {
  const HEADFULL = { ...HEAD, up: '/up', author: 'Lib & Co', icon: '/i.png' };
  assert.equal(navigationFeed(HEADFULL, [
    { id: 'urn:n:1', title: 'New & noteworthy', updated: T, href: '/opds/new', kind: 'acquisition', rel: 'new', content: '5 <books>', count: 5 },
    { id: 'urn:n:2', title: 'Authors', updated: T, href: '/opds/authors', rel: 'http://x/y:z' },
    { id: 'urn:n:3', title: 'Plain', updated: T, href: '/p', content: '' },
  ]), NAV_XML);
  const b1: BookEntry = {
    id: 'urn:book:1', title: 'Book <1>', updated: T, authors: [{ name: 'A & B', uri: '/a/1' }, { name: 'C' }], summary: 'Fun & games', categories: ['Fic"tion', 'Sci'], language: 'en', publisher: 'P', issued: '2020', identifiers: ['urn:isbn:9780306406157', 'x'],
    cover: '/c/1.png', thumbnail: '/t/1.webp', detail: '/d/1', series: { name: 'Roads', index: 2, href: '/series/roads' },
    acquisitions: [{ href: '/dl/1.epub', type: 'application/epub+zip', length: 1234 }, { href: '/buy/1', type: 'text/html', kind: 'buy', price: { value: '4.99', currency: 'EUR' } }, { href: '/s', type: 'a/b', kind: 'sample' }, { href: '/b', type: 'a/b', kind: 'borrow' }, { href: '/o', type: 'a/b', kind: 'open-access' }, { href: '/su', type: 'a/b', kind: 'subscribe' }],
  };
  assert.equal(acquisitionFeed(HEADFULL, [b1, { id: 'i', title: 't', updated: T, acquisitions: [{ href: '/x', type: 'y' }], series: { name: 'S' }, cover: '/a.jpg?x=1', thumbnail: '/b.gif#f' }], {
    paging: { page: 2, pageSize: 2, total: 5, href: (n) => `/opds/all?page=${n}` },
    facets: [{ title: 'En"glish', href: '/l?en', group: 'Lang', active: true, count: 3 }, { title: 'Fr', href: '/l?fr', group: 'L2' }],
  }), ACQ_XML);
  assert.equal(openSearchDescription('My "Lib" & more', '/s?q={searchTerms}'), SEARCH_XML);
  assert.equal(OPDS_NAV, 'application/atom+xml;profile=opds-catalog;kind=navigation');
  assert.equal(OPDS_ACQ, 'application/atom+xml;profile=opds-catalog;kind=acquisition');
  // a feed with nothing optional
  assert.equal(navigationFeed({ id: 'i', title: 't', updated: T, self: '/s' }, []), `${ACQ_XML.slice(0, ACQ_XML.indexOf('<id>'))}<id>i</id><title>t</title><updated>2026-03-01T10:00:00Z</updated><link rel="self" href="/s" type="application/atom+xml;profile=opds-catalog;kind=navigation"/></feed>\n`);
  // images guess their type from the extension
  const img = (c: string) => acquisitionFeed(HEAD, [bk(1, { cover: c, thumbnail: '', series: undefined as never })]).match(/rel="http:\/\/opds-spec\.org\/image" href="[^"]*" type="([^"]*)"/)![1];
  assert.deepEqual(['a.jpg', 'a.JPEG', 'a.png', 'a.PNG?x=1', 'a.gif#x', 'a.webp', 'a.bmp', 'a', 'a.png.txt', 'apng'].map(img), ['image/jpeg', 'image/jpeg', 'image/png', 'image/png', 'image/gif', 'image/webp', 'image/jpeg', 'image/jpeg', 'image/jpeg', 'image/jpeg']);
});

test('feeds refuse what would not be a valid entry or a safe link', () => {
  const h = (o: object) => ({ ...HEAD, ...o });
  assert.throws(() => acquisitionFeed(h({ id: ' ' }), []), /a feed needs an id and a title/);
  assert.throws(() => acquisitionFeed(h({ title: '' }), []), /a feed needs an id and a title/);
  assert.throws(() => navigationFeed(h({ id: '' }), []), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { id: ' ' })]), /an entry needs an id and a title/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { title: '' })]), /an entry needs an id and a title/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { updated: 'never' })]), /a date is not valid/);
  assert.throws(() => navigationFeed(HEAD, [{ id: 'x', title: 't', updated: 'never', href: '/x' }]), /a date is not valid/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { acquisitions: [] })]), /"Book 1 <1>" has nothing to download$/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { title: 'T'.repeat(100), acquisitions: [] })]), (e: Error) => e.message === `"${'T'.repeat(40)}" has nothing to download`);
  for (const bad of [{ self: 'javascript:1' }, { start: 'data:x' }, { up: 'file:///x' }, { search: 'ftp://x/y' }, { icon: 'javascript:1' }]) assert.throws(() => navigationFeed(h(bad), []), OpdsError, JSON.stringify(bad));
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { thumbnail: 'javascript:x' })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { authors: [{ name: 'A', uri: 'javascript:x' }] })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { detail: 'javascript:x' })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { series: { name: 'S', href: 'javascript:x' } })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { acquisitions: [{ href: 'javascript:x', type: 't' }] })]), OpdsError);
  assert.throws(() => navigationFeed(HEAD, [{ id: 'x', title: 't', updated: T, href: 'javascript:x' }]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [], { facets: [{ title: 'f', href: 'javascript:x', group: 'g' }] }), OpdsError);
  assert.throws(() => openSearchDescription('x', 'javascript:{searchTerms}'), OpdsError);
  assert.throws(() => openSearchDescription('x', 'http://x.test/ q={searchTerms}'), OpdsError);
  assert.match(openSearchDescription('x', 'https://x.test/?q={searchTerms}'), /template="https:\/\/x\.test\/\?q=\{searchTerms\}"/);
});

test('numbers in markup are numbers: nothing else gets into an attribute', () => {
  const evil = '1" onload="x' as never;
  assert.throws(() => navigationFeed(HEAD, [{ id: 'x', title: 't', updated: T, href: '/x', count: evil }]), /not a finite number/);
  assert.throws(() => navigationFeed(HEAD, [{ id: 'x', title: 't', updated: T, href: '/x', count: Number.NaN }]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [], { facets: [{ title: 'f', href: '/f', group: 'g', count: evil }] }), /not a finite number/);
  assert.throws(() => acquisitionFeed(HEAD, [], { facets: [{ title: 'f', href: '/f', group: 'g', count: Number.POSITIVE_INFINITY }] }), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { acquisitions: [{ href: '/x', type: 't', length: evil }] })]), /not a finite number/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { acquisitions: [{ href: '/x', type: 't', length: Number.NaN }] })]), OpdsError);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { series: { name: 'S', index: evil } })]), /not a finite number/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { series: { name: 'S', index: Number.NaN } })]), OpdsError);
  assert.match(navigationFeed(HEAD, [{ id: 'x', title: 't', updated: T, href: '/x', count: 0 }]), /thr:count="0"/);
  assert.match(acquisitionFeed(HEAD, [bk(1, { acquisitions: [{ href: '/x', type: 't', length: 0 }], series: { name: 'S', index: 0 } })]), /length="0"\/>.*|title="S #0"/s);
  assert.match(acquisitionFeed(HEAD, [bk(1, { series: { name: 'S', index: 1.5 } })]), /title="S #1\.5"/);
  for (const bad of [{ page: 1.5, pageSize: 10, total: 25 }, { page: 1, pageSize: 2.5, total: 25 }, { page: 1, pageSize: 10, total: 2.5 }, { page: Number.NaN, pageSize: 10, total: 25 }, { page: 1, pageSize: Number.NaN, total: 25 }, { page: 1, pageSize: 10, total: Number.NaN }, { page: 1, pageSize: Number.POSITIVE_INFINITY, total: 25 }, { page: 1, pageSize: 10, total: Number.POSITIVE_INFINITY }, { page: 1, pageSize: 10, total: -1 }, { page: 1, pageSize: 0, total: 5 }, { page: -1, pageSize: 10, total: 5 }]) {
    assert.throws(() => pageLinks({ ...bad, href: (n) => `/p/${n}` }), /bad paging$/, JSON.stringify(bad));
  }
  assert.throws(() => pageLinks({ page: 4, pageSize: 10, total: 25, href: (n) => `/p/${n}` }), /that page is past the end$/);
  assert.deepEqual(pageLinks({ page: 3, pageSize: 10, total: 25, href: (n) => `/p/${n}` }), [{ rel: 'first', href: '/p/1' }, { rel: 'previous', href: '/p/2' }, { rel: 'last', href: '/p/3' }]);
  assert.deepEqual(pageLinks({ page: 1, pageSize: 10, total: 0, href: (n) => `/p/${n}` }), [{ rel: 'first', href: '/p/1' }, { rel: 'last', href: '/p/1' }]);
  assert.deepEqual(pageLinks({ page: 1, pageSize: 10, total: 10, href: (n) => `/p/${n}` }).map((l) => l.rel), ['first', 'last']);
  assert.deepEqual(pageLinks({ page: 1, pageSize: 10, total: 11, href: (n) => `/p/${n}` }), [{ rel: 'first', href: '/p/1' }, { rel: 'next', href: '/p/2' }, { rel: 'last', href: '/p/2' }]);
  assert.throws(() => pageLinks({ page: 2, pageSize: 10, total: 10, href: (n) => `/p/${n}` }), /past the end/);
  assert.throws(() => pageLinks({ page: 2, pageSize: 10, total: 0, href: (n) => `/p/${n}` }), /past the end/);
});

test('safeHref: which links go out', () => {
  for (const ok of ['/a', 'a/b', 'http://x.test/a?b=c#d', 'HTTPS://X.TEST/', '//cdn.test/x', '#frag', '?q=1', '/a:b', 'a/b:c', '../x', '/search?q={searchTerms}']) assert.equal(safeHref(ok), ok, ok);
  assert.equal(safeHref('  /padded  '), '/padded');
  for (const bad of ['', '   ', 'javascript:alert(1)', 'JavaScript:x', 'data:text/html,x', 'file:///etc/passwd', 'ftp://x', 'mailto:a@b', 'vbscript:x', 'x-custom+v1.0:y', 'a b', '/a\tb', '/a\nb', '/a\u0000b', '/a\u007fb', '/a\u0085b', '/a b', '/a b', '/a﻿b', 'java\tscript:x', '\u0001/x']) assert.throws(() => safeHref(bad), OpdsError, JSON.stringify(bad));
  assert.throws(() => safeHref(`${'x'.repeat(100)} y`), (e: Error) => e.message === `"${'x'.repeat(60)}" is not a usable link`);
  assert.throws(() => safeHref('ftp://x'), /"ftp:\/\/x" uses the scheme ftp$/);
});

test('parseOpds reads every field it keeps', () => {
  const x = `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog" xmlns:thr="http://purl.org/syndication/thread/1.0" xmlns:os="http://a9.com/-/spec/opensearch/1.1/">
<id> urn:feed </id><title> My   Feed </title><os:totalResults> 42 </os:totalResults>
<link rel="self" href="/self" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
<link rel="next" href="?page=2"/><link rel="http://opds-spec.org/facet" href="/f" title="Facet" opds:facetGroup="G" opds:activeFacet="true" thr:count="7" length="12" type="t/x"/>
<link href="/norel"/><link rel="x"/><link rel="bad" href="javascript:x"/><link rel="bad2" href="mailto:a@b"/><link rel="ok" href="//other.test/p"/>
<entry><id> e1 </id><title> E  One </title><updated> 2020-01-01T00:00:00Z </updated><summary> The  sum </summary><content>ignored</content>
<author><name> Ann  A </name></author><author><name/></author><author>Bare Name</author><category term="t1" label="L1"/><category term="t2"/><category label="L3"/><category/>
<link rel="http://opds-spec.org/acquisition/open-access" href="/dl" type="application/epub+zip" length="99"/><link rel="http://opds-spec.org/image" href="/img.jpg"/></entry>
<entry><id>e2</id><title>E Two</title><content> From  content </content><link rel="subsection" href="/sub"/></entry>
<entry><title>No id</title></entry>
<entry><id>e4</id><link rel="http://opds-spec.org/acquisitionX" href="/not"/><link rel="related" href="/also-not"/></entry>
</feed>`;
  const f = parseOpds(x, 'https://lib.test/opds/cat');
  assert.equal(f.id, 'urn:feed');
  assert.equal(f.title, 'My Feed');
  assert.equal(f.totalResults, 42);
  assert.equal(f.next, 'https://lib.test/opds/cat?page=2');
  assert.equal(f.dropped, 2);
  assert.equal(f.kind, 'navigation');
  assert.deepEqual(f.links, [
    { rel: 'self', href: 'https://lib.test/self', type: 'application/atom+xml;profile=opds-catalog;kind=navigation' },
    { rel: 'next', href: 'https://lib.test/opds/cat?page=2' },
    { rel: 'http://opds-spec.org/facet', href: 'https://lib.test/f', type: 't/x', title: 'Facet', length: 12, facetGroup: 'G', active: true, count: 7 },
    { rel: 'alternate', href: 'https://lib.test/norel' },
    { rel: 'ok', href: 'https://other.test/p' },
  ]);
  assert.deepEqual(f.entries[0], {
    id: 'e1', title: 'E One', updated: '2020-01-01T00:00:00Z', summary: 'The sum', authors: ['Ann A', 'Bare Name'], categories: ['L1', 't2', 'L3'], isBook: true,
    links: [{ rel: 'http://opds-spec.org/acquisition/open-access', href: 'https://lib.test/dl', type: 'application/epub+zip', length: 99 }, { rel: 'http://opds-spec.org/image', href: 'https://lib.test/img.jpg' }],
  });
  assert.deepEqual(f.entries[1], { id: 'e2', title: 'E Two', summary: 'From content', authors: [], categories: [], isBook: false, links: [{ rel: 'subsection', href: 'https://lib.test/sub' }] });
  assert.deepEqual(f.entries[2], { id: '', title: 'No id', authors: [], categories: [], isBook: false, links: [] });
  assert.equal(f.entries[3]!.isBook, false);
  assert.equal('updated' in f.entries[2]!, false);
  assert.equal('summary' in f.entries[2]!, false);
  assert.equal('totalResults' in parseOpds('<feed xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/'), false);
  assert.equal('next' in parseOpds('<feed xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/'), false);
  assert.deepEqual([parseOpds('<feed xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/').id, parseOpds('<feed xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/').title], ['', '']);
});

test('parseOpds: kind, counts and lengths, and what only looks like a number', () => {
  const feed = (inner: string, attrs = '') => parseOpds(`<feed xmlns="http://www.w3.org/2005/Atom" xmlns:thr="http://purl.org/syndication/thread/1.0" xmlns:os="http://a9.com/-/spec/opensearch/1.1/" xmlns:opds="http://opds-spec.org/2010/catalog"${attrs}>${inner}</feed>`, 'https://x.test/');
  const acq = '<entry><id>e</id><title>t</title><link rel="http://opds-spec.org/acquisition" href="/d"/></entry>';
  assert.equal(feed(acq).kind, 'acquisition');
  assert.equal(feed('<entry><id>e</id><title>t</title></entry>').kind, 'navigation');
  assert.equal(feed('').kind, 'navigation');
  assert.equal(feed(`<link rel="self" href="/s" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>${acq}`).kind, 'navigation');
  assert.equal(feed(`<link rel="self" href="/s" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>`).kind, 'acquisition');
  assert.equal(feed(`<link rel="self" href="/s" type="application/atom+xml;profile=opds-catalog"/>${acq}`).kind, 'acquisition');
  assert.equal(feed(`<link rel="self" href="/s" type="application/atom+xml;kind=other"/>${acq}`).kind, 'acquisition');
  assert.equal(feed(`<link rel="alternate" href="/s" type="application/atom+xml;kind=navigation"/>${acq}`).kind, 'acquisition');
  const total = (t: string) => feed(`<os:totalResults>${t}</os:totalResults>`).totalResults;
  assert.equal(total('0'), 0);
  assert.equal(total(' 17 '), 17);
  for (const bad of ['', ' ', '-3', '1.5', '1e3', '0x10', 'many', '12abc', '1,000', 'Infinity']) assert.equal(total(bad), undefined, JSON.stringify(bad));
  const counts = (c: string, len: string) => feed(`<link rel="r" href="/x" thr:count="${c}" length="${len}"/>`).links[0]!;
  assert.deepEqual(counts('3', '10'), { rel: 'r', href: 'https://x.test/x', length: 10, count: 3 });
  assert.deepEqual(counts('0', '0'), { rel: 'r', href: 'https://x.test/x', length: 0, count: 0 });
  for (const bad of ['', '-1', '1.5', 'x', '0x1', '1e2', ' ']) assert.deepEqual(counts(bad, bad), { rel: 'r', href: 'https://x.test/x' }, JSON.stringify(bad));
  assert.equal(feed(`<os:totalResults>3</os:totalResults><os:totalResults>9</os:totalResults>`).totalResults, 3);
  assert.equal(feed(`<link rel="x" href="/x" opds:activeFacet="false"/>`).links[0]!.active, undefined);
  assert.equal('active' in feed(`<link rel="x" href="/x" opds:activeFacet="false"/>`).links[0]!, false);
  assert.equal('facetGroup' in feed(`<link rel="x" href="/x" opds:facetGroup=""/>`).links[0]!, false);
  // only Atom elements count: the same names in another namespace are ignored
  const other = parseOpds('<feed xmlns="http://www.w3.org/2005/Atom" xmlns:o="urn:other"><o:entry><o:title>x</o:title></o:entry><o:link rel="next" href="/n"/><o:id>x</o:id><o:title>nope</o:title></feed>', 'https://x.test/');
  assert.deepEqual([other.entries.length, other.links.length, other.id, other.title], [0, 0, '', '']);
  assert.throws(() => parseOpds('<feed xmlns="urn:other"/>', 'https://x.test/'), /not an Atom feed$/);
  assert.throws(() => parseOpds('<entry xmlns="http://www.w3.org/2005/Atom"/>', 'https://x.test/'), /not an Atom feed/);
  // size and depth limits come from the options and the parser
  assert.throws(() => parseOpds(`<feed xmlns="http://www.w3.org/2005/Atom">${' '.repeat(2000)}</feed>`, 'https://x.test/', { maxBytes: 1000 }), /not a catalogue: /);
  assert.doesNotThrow(() => parseOpds(`<feed xmlns="http://www.w3.org/2005/Atom">${' '.repeat(2000)}</feed>`, 'https://x.test/'));
  assert.throws(() => parseOpds(`<feed xmlns="http://www.w3.org/2005/Atom">${'<a>'.repeat(40)}${'</a>'.repeat(40)}</feed>`, 'https://x.test/'), /not a catalogue: /);
  assert.doesNotThrow(() => parseOpds(`<feed xmlns="http://www.w3.org/2005/Atom">${'<a>'.repeat(20)}${'</a>'.repeat(20)}</feed>`, 'https://x.test/'));
  // links the reader cannot use are dropped and counted, each one once, in entries too
  const d = feed('<link href="http://[bad"/><link href="//"/><link href="ftp://x/y"/><link href="java&#9;script:x"/><entry><id>e</id><title>t</title><link rel="a" href="file:///x"/><link rel="b" href="/ok"/></entry>');
  assert.equal(d.dropped, 5);
  assert.deepEqual(d.entries[0]!.links.map((l) => l.rel), ['b']);
  assert.ok(d.links.every((l) => /^https?:/.test(l.href)));
  assert.equal(feed('<link rel="a" href="/ok"/><link rel="b" href="data:x"/>').dropped, 1);
  assert.equal(feed('<link rel="a" href=""/>').dropped, 0);
  assert.equal(feed('<link rel="a"/>').links.length, 0);
});

test('OPDS 2.0: exact output', () => {
  const T2 = Date.parse('2026-03-01T10:00:00Z');
  const b1: BookEntry = {
    id: 'urn:book:1', title: 'Book <1>', updated: T2, authors: [{ name: 'A & B', uri: '/a/1' }, { name: 'C' }], summary: 'Fun & games', categories: ['Fic"tion', 'Sci'], language: 'en', publisher: 'P', issued: '2020', identifiers: ['urn:isbn:9780306406157', 'x'],
    cover: '/c/1.png', thumbnail: '/t/1.webp', detail: '/d/1', series: { name: 'Roads', index: 2, href: '/series/roads' },
    acquisitions: [{ href: '/dl/1.epub', type: 'application/epub+zip', length: 1234 }, { href: '/buy/1', type: 'text/html', kind: 'buy', price: { value: '4.99', currency: 'EUR' } }, { href: '/s', type: 'a/b', kind: 'sample' }, { href: '/b', type: 'a/b', kind: 'borrow' }, { href: '/o', type: 'a/b', kind: 'open-access' }, { href: '/su', type: 'a/b', kind: 'subscribe' }],
  };
  const j = opds2({ ...HEAD, up: '/up', author: 'Lib & Co', icon: '/i.png' }, {
    books: [b1], paging: { page: 2, pageSize: 2, total: 5, href: (n) => `/o?page=${n}` },
    facets: [{ title: 'English', href: '/o?l=en', group: 'Language', count: 3 }, { title: 'F2', href: '/o?l=f', group: 'Language' }, { title: 'G', href: '/o?g', group: 'Other' }],
    nav: [{ id: 'x', title: 'Home', updated: T2, href: '/o', rel: 'start' }, { id: 'y', title: 'H2', updated: T2, href: '/o2' }],
  });
  assert.deepEqual(j, OPDS2_JSON);
  assert.deepEqual(opds2(HEAD, {}), { metadata: { title: 'All "books"' }, links: [{ rel: 'self', href: '/opds/all?page=2', type: 'application/opds+json' }] });
  const bare = opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }] }] });
  assert.deepEqual(bare.publications, [{ metadata: { '@type': 'http://schema.org/Book', identifier: 'i', title: 't', modified: '2026-03-01T10:00:00Z' }, links: [{ rel: 'http://opds-spec.org/acquisition', href: '/x', type: 'y' }] }]);
  assert.deepEqual(opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }], authors: [], categories: [], series: { name: 'S' } }] }).publications![0]!.metadata, { '@type': 'http://schema.org/Book', identifier: 'i', title: 't', modified: '2026-03-01T10:00:00Z', belongsTo: { series: { name: 'S' } } });
  assert.deepEqual(opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }], thumbnail: '/t.png' }] }).publications![0]!.images, [{ href: '/t.png', type: 'image/png' }]);
  assert.deepEqual(opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }], cover: '/t.gif' }] }).publications![0]!.images, [{ href: '/t.gif', type: 'image/gif' }]);
  assert.equal('images' in opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }] }] }).publications![0]!, false);
  assert.deepEqual(opds2(HEAD, { books: [] }).publications, []);
  assert.equal('navigation' in opds2(HEAD, { books: [] }), false);
  assert.equal('facets' in opds2(HEAD, { books: [], facets: [] }), false);
  assert.deepEqual(opds2(HEAD, { nav: [] }).navigation, []);
  assert.throws(() => opds2(HEAD, { books: [{ id: 'i', title: 't', updated: 'never', acquisitions: [] }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { nav: [{ id: 'x', title: 't', updated: T2, href: 'javascript:1' }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { facets: [{ title: 'f', href: 'javascript:1', group: 'g' }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: 'javascript:1', type: 'y' }] }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }], cover: 'javascript:1' }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { books: [{ id: 'i', title: 't', updated: T2, acquisitions: [{ href: '/x', type: 'y' }], thumbnail: 'javascript:1' }] }), OpdsError);
  assert.throws(() => opds2(HEAD, { paging: { page: 1, pageSize: 1, total: 1, href: () => 'javascript:1' } }), OpdsError);
});

test('an entry made from a book: subtitle, authors only, identifiers, and optional parts', async () => {
  const opf = pkg('<dc:identifier id="u">urn:uuid:9</dc:identifier><dc:title>Big</dc:title><dc:creator opf:role="aut">Au</dc:creator><dc:creator opf:role="trl">Tr</dc:creator><dc:creator>Dflt</dc:creator><dc:language>en</dc:language><dc:subject>S1</dc:subject>');
  const e = await open(opf);
  const en = entryFromEpub(e, { id: 'urn:b:1', updated: T, downloadHref: '/dl/1' });
  assert.deepEqual(en, { id: 'urn:b:1', title: 'Big', updated: T, authors: [{ name: 'Au' }, { name: 'Dflt' }], categories: ['S1'], language: 'en', identifiers: ['urn:uuid:9'], acquisitions: [{ href: '/dl/1', type: 'application/epub+zip', kind: 'generic' }] });
  const full = await open(pkg(`${MD}<dc:identifier>0306406152</dc:identifier><dc:publisher>Pub</dc:publisher><dc:date>2001</dc:date><dc:description>Desc</dc:description><meta property="belongs-to-collection" id="c">Ser</meta>`));
  const fe = entryFromEpub(full, { id: 'i', updated: T, downloadHref: '/d', length: 0, coverHref: '/c.png', thumbnailHref: '/t.png' });
  assert.deepEqual(fe, { id: 'i', title: 'T', updated: T, authors: [], summary: 'Desc', categories: [], language: 'en', publisher: 'Pub', issued: '2001', identifiers: ['urn:isbn:9780306406157'], acquisitions: [{ href: '/d', type: 'application/epub+zip', kind: 'generic', length: 0 }], cover: '/c.png', thumbnail: '/t.png', series: { name: 'Ser' } });
  const sub = entryFromEpub(await open(pkg(`${MD.replace('<dc:title>T</dc:title>', '<dc:title id="a">Main</dc:title><meta refines="#a" property="title-type">main</meta><dc:title id="b">Sub</dc:title><meta refines="#b" property="title-type">subtitle</meta>')}`)), { id: 'i', updated: T, downloadHref: '/d' });
  assert.equal(sub.title, 'Main: Sub');
  const none = entryFromEpub(await open(pkg('<dc:title>T</dc:title>')), { id: 'i', updated: T, downloadHref: '/d' });
  assert.deepEqual(none.identifiers, []);
  assert.equal('language' in none, false);
  assert.equal('cover' in none, false);
  assert.equal('thumbnail' in none, false);
  assert.equal('series' in none, false);
  assert.equal('summary' in none, false);
});

// ---------------------------------------------------------------- second pass

test('ISBN checksums use every position, and the number must be the whole string', () => {
  assert.equal(isValidIsbn13('9780000000378'), true);
  assert.equal(isValidIsbn13('9780000000743'), true);
  assert.equal(isValidIsbn13('9780000001115'), true);
  assert.equal(isValidIsbn13('9780000000377'), false);
  assert.equal(isValidIsbn13('79780306406157'), false);
  assert.equal(isValidIsbn13('9780306406157 '), false);
  assert.equal(toIsbn13('03064isbn06152'), undefined);
  assert.equal(toIsbn13('03064urn:isbn:06152'), undefined);
  assert.equal(toIsbn13('xisbn:0306406152'), undefined);
  assert.equal(toIsbn13('isbn: 0306406152'), '9780306406157');
});

test('resolveHref messages quote at most sixty characters', () => {
  assert.throws(() => resolveHref('a.opf', `%${'x'.repeat(100)}`), (e: Error) => e.message === `${JSON.stringify(`%${'x'.repeat(59)}`)} is not valid percent-encoding`);
  assert.throws(() => resolveHref('a.opf', `${'a'.repeat(100)}%00`), /control character/);
});

test('parseClock: fractions and long numbers in every position of the spelled-out form', () => {
  assert.equal(parseClock('2.25s'), 2.25);
  assert.equal(parseClock('1.25h'), 4500);
  assert.equal(parseClock('1.25min'), 75);
  assert.equal(parseClock('10.25h20.5min30.75s'), 10.25 * 3600 + 20.5 * 60 + 30.75);
  assert.equal(parseClock('10.25h20.5m30.75s'), 10.25 * 3600 + 20.5 * 60 + 30.75);
  assert.equal(parseClock('12h34min56s'), 12 * 3600 + 34 * 60 + 56);
  assert.equal(parseClock('12h34m56s'), 12 * 3600 + 34 * 60 + 56);
  assert.equal(parseClock('34.5m'), 34.5 * 60);
  assert.equal(parseClock('56.25s'), 56.25);
  assert.equal(parseClock('1h 2.5 min'), undefined);
  assert.equal(parseClock('1.h'), undefined);
  assert.equal(parseClock('.5h'), undefined);
  assert.equal(parseClock('1.5.5s'), undefined);
  assert.equal(parseClock('12.5'), 12.5);
  assert.equal(parseClock('1234.5678 ms'), 1.2345678);
});

test('text spread over several child elements is joined without anything between', async () => {
  const e = await open(pkg('<dc:identifier id="u">u</dc:identifier><dc:title><x>B</x><x>C</x></dc:title><dc:creator><i>F</i><i>G</i></dc:creator><dc:language>en</dc:language>'));
  assert.equal(e.metadata.title, 'BC');
  assert.equal(e.metadata.creators[0]!.name, 'FG');
  assert.equal((await open(pkg('<dc:title>a﻿b</dc:title>'))).metadata.title, 'a b');
});

test('parsing allows large and deep documents, but not unbounded ones', async () => {
  const big = 'x'.repeat(1_500_000);
  assert.equal((await open(pkg(`${MD}<dc:description>${big}</dc:description>`))).metadata.description!.length, 1_500_000);
  const deep = (n: number) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${'<div>'.repeat(n)}<nav epub:type="toc"><ol><li><a href="c.xhtml">Deep</a></li></ol></nav>${'</div>'.repeat(n)}</body></html>`;
  const man = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
  assert.equal((await open(pkg(MD, man, ''), { 'OPS/nav.xhtml': deep(100) })).tocSource, 'nav');
  const refused = await open(pkg(MD, man, ''), { 'OPS/nav.xhtml': deep(200) });
  assert.equal(refused.tocSource, 'none');
  assert.ok(refused.warnings.some((w) => /^the navigation document is not well-formed XML: /.test(w)));
});

test('the zip reader: odd inputs, folders, names in either Unicode form, damaged data', async () => {
  assert.throws(() => openEpub('not a buffer' as never));
  // folders are not counted among the files
  const withDir = await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'store' }, { name: 'META-INF/' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/' }, { name: 'OPS/book.opf', data: OPF2 }], { now: new Date(T) });
  assert.doesNotThrow(() => openEpub(withDir, { maxEntries: 3 }));
  assert.throws(() => openEpub(withDir, { maxEntries: 2 }), /too many files/);
  assert.equal(openEpub(withDir).metadata.title, 'Old Book');
  // a name stored in decomposed form is found by its composed spelling and by its own
  const plain = Buffer.from(await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'store' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/book.opf', data: OPF2 }, { name: 'OPS/cafeQZ.txt', data: 'hello', method: 'store' }], { now: new Date(T) }));
  let at = plain.indexOf('QZ');
  const patched = Buffer.alloc(0);
  void patched;
  while (at >= 0) {
    plain[at] = 0xcc;
    plain[at + 1] = 0x81;
    at = plain.indexOf('QZ', at + 2);
  }
  const e = openEpub(plain);
  assert.equal(e.read('OPS/café.txt').toString(), 'hello');
  assert.equal(e.read('OPS/café.txt').toString(), 'hello');
  assert.throws(() => e.read('OPS/cafe.txt'), /is not in the archive/);
  // damaged deflate data is a damaged entry, not a stray zlib error
  const text = 'a long line of text that compresses well. '.repeat(200);
  const z = Buffer.from(await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'store' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/book.opf', data: OPF2 }, { name: 'OPS/t.txt', data: text, method: 'deflate' }], { now: new Date(T) }));
  const info = listZip(z).entries.find((x) => x.name === 'OPS/t.txt')!;
  const dataAt = info.offset + 30 + z.readUInt16LE(info.offset + 26) + z.readUInt16LE(info.offset + 28);
  for (let i = 0; i < 6; i++) z[dataAt + i] = 0xff;
  assert.equal(info.method, 8);
  assert.throws(() => openEpub(z).read('OPS/t.txt'), (err: Error) => err instanceof EpubError && /^OPS\/t\.txt is damaged: /.test(err.message));
});

test('the container file is required by name', async () => {
  await assert.rejects(async () => openEpub(await raw({ mimetype: 'application/epub+zip', 'OPS/book.opf': OPF2 })), /^Error: there is no META-INF\/container\.xml$/);
  await assert.rejects(async () => openEpub(await raw({ 'META-INF/container.xml': CONTAINER })), /^Error: there is no mimetype file; this is not an EPUB$/);
});

test('refinements match the id after one leading hash only', async () => {
  const e = await open(pkg('<dc:identifier id="u">u</dc:identifier><dc:title id="t1">One</dc:title><meta refines="t#1" property="title-type">main</meta><dc:title id="t2">Two</dc:title><meta refines="#t2" property="title-type">main</meta>'));
  assert.equal(e.metadata.title, 'Two');
  const c = await open(pkg(`${MD}<dc:contributor> </dc:contributor><dc:contributor>Real</dc:contributor>`));
  assert.deepEqual(c.metadata.contributors, [{ name: 'Real', role: 'aut' }]);
  assert.equal((await open(pkg(`${MD}<dc:description>x&lt;br/&gt;y &lt;p class="a"&gt;z</dc:description>`))).metadata.description, 'x y z');
});

test('the NCX named by the spine is the one used, not just the first of its type', async () => {
  const man = '<item id="a" href="a.ncx" media-type="application/x-dtbncx+xml"/><item id="b" href="b.ncx" media-type="application/x-dtbncx+xml"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>';
  const ncx = (t: string) => `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>${t}</text></navLabel><content src="c1.xhtml"/></navPoint></navMap></ncx>`;
  const files = { 'OPS/a.ncx': ncx('From A'), 'OPS/b.ncx': ncx('From B') };
  assert.equal((await open(pkg(MD, man, '<itemref idref="c1"/>', { spineAttrs: ' toc="b"' }), files)).toc[0]!.title, 'From B');
  assert.equal((await open(pkg(MD, man, '<itemref idref="c1"/>', { spineAttrs: ' toc="a"' }), files)).toc[0]!.title, 'From A');
  assert.equal((await open(pkg(MD, man, '<itemref idref="c1"/>'), files)).toc[0]!.title, 'From A');
  assert.equal((await open(pkg(MD, man, '<itemref idref="c1"/>', { spineAttrs: ' toc="zzz"' }), files)).toc[0]!.title, 'From A');
});

test('a table of contents that is not what it looks like adds no warnings and no entries', async () => {
  const man = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
  const doc = (inner: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${inner}</body></html>`;
  const go = (inner: string) => open(pkg(MD, man, ''), { 'OPS/nav.xhtml': doc(inner) });
  const section = await go('<section epub:type="toc"><ol><li><a href="c.xhtml">Not a nav</a></li></ol></section>');
  assert.deepEqual([section.tocSource, section.toc, section.warnings], ['none', [], ['the spine is empty']]);
  const landmarks = await go('<nav epub:type="landmarks"><ol><li><a href="c.xhtml">L</a></li></ol></nav>');
  assert.deepEqual([landmarks.tocSource, landmarks.toc, landmarks.warnings], ['none', [], ['the spine is empty']]);
  const noList = await go('<nav epub:type="toc"/>');
  assert.deepEqual([noList.tocSource, noList.warnings], ['none', ['the spine is empty']]);
  const skip = await go('<nav epub:type="toc"><ol><li><b>skip me</b><a href="c.xhtml">Real</a></li></ol></nav>');
  assert.deepEqual(skip.toc.map((t) => t.title), ['skip me'.length ? 'Real' : '']);
  const onlySub = await go('<nav epub:type="toc"><ol><li><ol><li><a href="c.xhtml">Inner</a></li></ol></li></ol></nav>');
  assert.deepEqual(onlySub.toc, [{ title: '', children: [{ title: 'Inner', path: 'OPS/c.xhtml', children: [] }] }]);
  assert.deepEqual(onlySub.warnings, ['the spine is empty']);
  const spanSub = await go('<nav epub:type="toc"><ol><li><span>Group</span><ol><li><a href="c.xhtml">Inner</a></li></ol></li></ol></nav>');
  assert.equal(spanSub.toc[0]!.title, 'Group');
  assert.equal('path' in spanSub.toc[0]!, false);
  const ncxOnly = await open(pkg(MD, '<item id="n" href="toc.ncx" media-type="application/x-dtbncx+xml"/>', ''), { 'OPS/toc.ncx': '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><head/></ncx>' });
  assert.deepEqual([ncxOnly.tocSource, ncxOnly.toc, ncxOnly.warnings], ['none', [], ['the spine is empty']]);
  const spanLink = await go('<nav epub:type="toc"><ol><li><span href="c.xhtml">Span</span></li></ol></nav>');
  assert.equal('path' in spanLink.toc[0]!, false);
});

test('an encrypted item with no method is DRM and not a parse failure', async () => {
  const noMethod = '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData xmlns="http://www.w3.org/2001/04/xmlenc#"/></encryption>';
  const e = await open(OPF2, { 'META-INF/encryption.xml': noMethod });
  assert.equal(e.drm, true);
  assert.deepEqual(e.warnings.filter((w) => !/ghost/.test(w)), []);
});

test('building without optional lists writes none', async () => {
  const z = await book({ creators: undefined as never, subjects: undefined as never, series: undefined as never, publisher: undefined as never, date: undefined as never, description: undefined as never, cover: undefined as never });
  const opf = openEpub(z).read('OEBPS/content.opf').toString();
  assert.match(opf, /<metadata xmlns:dc="http:\/\/purl\.org\/dc\/elements\/1\.1\/"><dc:identifier id="uid">[^<]*<\/dc:identifier><dc:title>[^<]*<\/dc:title><dc:language>en-GB<\/dc:language><meta property="dcterms:modified">2026-03-01T10:00:00Z<\/meta><\/metadata>/);
  const s = openEpub(await book({ series: { name: 'S' }, creators: undefined as never, publisher: undefined as never, date: undefined as never, description: undefined as never, subjects: undefined as never })).read('OEBPS/content.opf').toString();
  assert.match(s, /<dc:language>en-GB<\/dc:language><meta property="belongs-to-collection" id="series">S<\/meta><meta refines="#series" property="collection-type">series<\/meta><meta property="dcterms:modified">/);
  assert.match(openEpub(await book({ series: { name: 'S', index: 3 } })).read('OEBPS/content.opf').toString(), /<meta refines="#series" property="collection-type">series<\/meta><meta refines="#series" property="group-position">3<\/meta><meta property="dcterms:modified">/);
});

test('titles of nothing but spaces are refused, and the messages say what was wrong', () => {
  assert.throws(() => navigationFeed({ ...HEAD, title: '   ' }, []), /needs an id and a title/);
  assert.throws(() => acquisitionFeed(HEAD, [bk(1, { title: ' \t' })]), /needs an id and a title/);
  assert.throws(() => openSearchDescription('x', '/s'), /^Error: the template needs \{searchTerms\}$/);
  assert.throws(() => safeHref(`javascript:${'x'.repeat(100)}`), (e: Error) => e.message === `"javascript:${'x'.repeat(49)}" uses the scheme javascript`);
  assert.throws(() => safeHref('x'.repeat(100) + ' '.repeat(1) + 'y'), OpdsError);
});

test('http catalogues are read, and so are authors with more than a name', () => {
  const x = '<feed xmlns="http://www.w3.org/2005/Atom"><link rel="next" href="/n"/><entry><author><name> Ann </name><uri>http://x.test/ann</uri><email>a@b.c</email></author><author><uri>only-a-uri</uri></author><link rel="a" href="/x"/></entry></feed>';
  const f = parseOpds(x, 'http://lib.test/opds');
  assert.equal(f.next, 'http://lib.test/n');
  assert.deepEqual(f.entries[0]!.authors, ['Ann', 'only-a-uri']);
  assert.equal(f.entries[0]!.links.length, 1);
  assert.equal(f.dropped, 0);
  assert.deepEqual([f.entries[0]!.id, f.entries[0]!.title], ['', '']);
});

test('third pass: single-item pages, a scheme that vouches for an ISBN, clashing names, long fractions', async () => {
  assert.deepEqual(pageLinks({ page: 1, pageSize: 1, total: 1, href: (n) => `/p/${n}` }).map((l) => l.rel), ['first', 'last']);
  assert.deepEqual(pageLinks({ page: 2, pageSize: 1, total: 3, href: (n) => `/p/${n}` }).map((l) => l.rel), ['first', 'previous', 'next', 'last']);
  const spaced = await open(pkg(`${MD}<dc:identifier opf:scheme="ISBN">978 0306 40615 7</dc:identifier>`));
  assert.equal(spaced.metadata.isbn, '9780306406157');
  const noScheme = await open(pkg(`${MD}<dc:identifier>978 0306 40615 7</dc:identifier>`));
  assert.equal(noScheme.metadata.isbn, undefined);
  assert.equal(parseClock('1h20.25m30.125s'), 3600 + 20.25 * 60 + 30.125);
  assert.equal(parseClock('1h20.25min30.125s'), 3600 + 20.25 * 60 + 30.125);
  assert.throws(() => openEpub(Buffer.from('not a zip at all, but long enough to be looked at ......')), (e: Error) => e instanceof EpubError);
  assert.throws(() => openEpub(null as never), (e: Error) => !(e instanceof EpubError));
  // two entries whose names differ only in Unicode form: the exact name wins for its own spelling
  const z = Buffer.from(await zipBuffer([{ name: 'mimetype', data: 'application/epub+zip', method: 'store' }, { name: 'META-INF/container.xml', data: CONTAINER }, { name: 'OPS/book.opf', data: OPF2 }, { name: 'OPS/café.txt', data: 'composed', method: 'store' }, { name: 'OPS/cafeQZ.txt', data: 'decomposed', method: 'store' }], { now: new Date(T) }));
  let at = z.indexOf('QZ');
  while (at >= 0) {
    z[at] = 0xcc;
    z[at + 1] = 0x81;
    at = z.indexOf('QZ', at + 2);
  }
  const e = openEpub(z);
  assert.equal(e.read('OPS/café.txt').toString(), 'composed');
  assert.equal(e.read('OPS/café.txt').toString(), 'decomposed');
});

test('only real acquisition relations make an entry a book; an identifier must end on a digit to be looked at', async () => {
  const f = parseOpds('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>a</id><title>t</title><link rel="urn:http://opds-spec.org/acquisition" href="/x"/><link rel="http://opds-spec.org/acquisition-ish" href="/y"/></entry><entry><id>b</id><title>t</title><link rel="http://opds-spec.org/acquisition/sample" href="/x"/></entry></feed>', 'https://x.test/');
  assert.deepEqual(f.entries.map((e) => e.isBook), [false, true]);
  const trailing = await open(pkg(`${MD}<dc:identifier>0306406152-</dc:identifier>`));
  assert.equal(trailing.metadata.isbn, undefined);
  assert.equal((await open(pkg(`${MD}<dc:identifier>0-306-40615-2</dc:identifier>`))).metadata.isbn, '9780306406157');
});
