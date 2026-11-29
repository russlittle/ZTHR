import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXml, type El } from '../dav/index.ts';
import {
  CONTENT_TYPES, FeedError, cdata, durationSeconds, escapeAttr, escapeText, etagOf, feedProblems, itunesDuration, lastChange, rfc3339, rfc822,
  respond, toDate, write, writeAtom, writeJsonFeed, writeRss, xmlSafe, type Feed,
} from './index.ts';

const T0 = Date.UTC(2024, 4, 6, 12, 30, 5);
type Mut<T> = { -readonly [K in keyof T]: T[K] };
const base = (): Mut<Feed> => ({
  title: 'Notes & Things',
  link: 'https://example.com/',
  selfUrl: 'https://example.com/feed.xml',
  description: 'Writing <on> the web',
  language: 'en-GB',
  updated: T0,
  items: [
    { id: 'https://example.com/a', link: 'https://example.com/a', title: 'First', published: T0 - 86_400_000, contentHtml: '<p>Hello</p>', summary: 'Hi', authors: [{ name: 'Ann' }], categories: ['x', 'y'] },
    { id: 'https://example.com/b', link: 'https://example.com/b', title: 'Second', published: T0, updated: T0 + 1000 },
  ],
});
const find = (e: El, name: string): El[] => [...(e.name === name ? [e] : []), ...e.children.flatMap((c) => find(c, name))];

test('RFC 822 and RFC 3339 dates match the specs examples', () => {
  assert.equal(rfc822(new Date(Date.UTC(2002, 8, 7, 0, 0, 1))), 'Sat, 07 Sep 2002 00:00:01 GMT');
  assert.equal(rfc3339(new Date(Date.UTC(2003, 11, 13, 18, 30, 2, 900))), '2003-12-13T18:30:02Z');
});

test('toDate takes dates, numbers and ISO strings and refuses nonsense', () => {
  assert.equal(toDate('2024-05-06')?.toISOString(), '2024-05-06T00:00:00.000Z');
  assert.equal(toDate('2024-05-06T10:00:00+02:00')?.toISOString(), '2024-05-06T08:00:00.000Z');
  assert.equal(toDate('2024-05-06 10:00')?.toISOString(), '2024-05-06T10:00:00.000Z');
  assert.equal(toDate('yesterday'), undefined);
  assert.equal(toDate(Number.NaN), undefined);
  assert.equal(toDate('2024-13-45'), undefined);
});

test('xmlSafe drops control codes and lone surrogates but keeps pairs', () => {
  assert.equal(xmlSafe('a\u0000b\u0008c\u000bd￾e'), 'abcde');
  assert.equal(xmlSafe('x\ud800y'), 'xy');
  assert.equal(xmlSafe('\udc00z'), 'z');
  assert.equal(xmlSafe('tab\tnl\n\u{1F600}'), 'tab\tnl\n\u{1F600}');
});

test('escaping covers text and attributes', () => {
  assert.equal(escapeText('a<b>&c"'), 'a&lt;b&gt;&amp;c"');
  assert.equal(escapeAttr(`"'<&\n`), '&quot;&apos;&lt;&amp;&#10;');
});

test('cdata splits an end marker so the section cannot be closed early', () => {
  const x = cdata('a ]]> <script>');
  assert.equal(x, '<![CDATA[a ]]]]><![CDATA[> <script>]]>');
  const root = parseXml(`<r>${x}</r>`);
  assert.equal(root.text, 'a ]]> <script>');
});

test('durations: seconds and clock forms, and bad ones', () => {
  assert.equal(itunesDuration(75), '1:15');
  assert.equal(itunesDuration(3725), '1:02:05');
  assert.equal(itunesDuration('01:02:03'), '1:02:03');
  assert.equal(itunesDuration('5:07'), '5:07');
  assert.equal(itunesDuration('1:75'), undefined);
  assert.equal(itunesDuration(-1), undefined);
  assert.equal(itunesDuration(1.5), undefined);
  assert.equal(durationSeconds('1:02:03'), 3723);
  assert.equal(durationSeconds(90), 90);
});

test('RSS output is well-formed XML with escaped text and the right structure', () => {
  const xml = writeRss(base());
  const root = parseXml(xml);
  assert.equal(root.name, 'rss');
  assert.equal(root.attrs['version'], '2.0');
  assert.equal(find(root, 'title')[0]!.text, 'Notes & Things');
  assert.equal(find(root, 'description')[0]!.text, 'Writing <on> the web');
  assert.match(xml, /<title>Notes &amp; Things<\/title>/);
  const items = find(root, 'item');
  assert.equal(items.length, 2);
  assert.equal(find(items[0]!, 'title')[0]!.text, 'Second', 'newest first');
  assert.match(xml, /<lastBuildDate>Mon, 06 May 2024 12:30:05 GMT<\/lastBuildDate>/);
  assert.match(xml, /<content:encoded><!\[CDATA\[<p>Hello<\/p>\]\]><\/content:encoded>/);
  assert.match(xml, /<guid isPermaLink="true">https:\/\/example\.com\/a<\/guid>/);
});

test('namespaces are declared only when used', () => {
  const plain = writeRss({ ...base(), selfUrl: undefined as never, items: [{ id: 'x', title: 'T' }] } as Feed);
  assert.doesNotMatch(plain, /xmlns:itunes|xmlns:media|xmlns:content|xmlns:atom/);
  const withMedia = writeRss({ ...base(), items: [{ id: 'm', title: 'M', media: { thumbnail: { url: 'https://e.com/t.png', width: 10 } } }] });
  assert.match(withMedia, /xmlns:media=/);
  assert.match(withMedia, /<media:thumbnail url="https:\/\/e\.com\/t\.png" width="10"\/>/);
  assert.doesNotMatch(withMedia, /xmlns:itunes/);
});

test('a podcast feed carries itunes tags, enclosure and a nested category', () => {
  const f: Feed = {
    ...base(),
    podcast: { author: 'Ann', explicit: false, type: 'serial', owner: { name: 'Ann', email: 'ann@example.com' }, image: 'https://example.com/c.jpg', categories: [['Technology', 'Tech News'], ['Comedy']], locked: { value: true, owner: 'ann@example.com' } },
    items: [{ id: 'ep1', title: 'Ep 1', published: T0, enclosure: { url: 'https://example.com/1.mp3', length: 12345, type: 'audio/mpeg' }, podcast: { duration: 3725, episode: 1, season: 2, episodeType: 'full', explicit: true, transcript: { url: 'https://example.com/1.vtt', type: 'text/vtt', language: 'en' } } }],
  };
  const xml = writeRss(f);
  const root = parseXml(xml);
  assert.match(xml, /<itunes:duration>1:02:05<\/itunes:duration>/);
  assert.match(xml, /<itunes:explicit>true<\/itunes:explicit>/);
  assert.match(xml, /<itunes:category text="Technology"><itunes:category text="Tech News"\/><\/itunes:category>/);
  assert.match(xml, /<enclosure url="https:\/\/example\.com\/1\.mp3" length="12345" type="audio\/mpeg"\/>/);
  assert.match(xml, /<podcast:transcript url="https:\/\/example\.com\/1\.vtt" type="text\/vtt" language="en"\/>/);
  assert.match(xml, /<podcast:locked owner="ann@example\.com">yes<\/podcast:locked>/);
  assert.equal(find(root, 'owner').length, 1);
});

test('Atom output is well-formed, dated in RFC 3339, and links an enclosure', () => {
  const f = base();
  f.items = [{ ...f.items[0]!, enclosure: { url: 'https://example.com/a.mp3', length: 9, type: 'audio/mpeg' } }, f.items[1]!];
  const xml = writeAtom(f);
  const root = parseXml(xml);
  assert.equal(root.name, 'feed');
  assert.equal(root.ns, 'http://www.w3.org/2005/Atom');
  assert.match(xml, /<updated>2024-05-06T12:30:05Z<\/updated>/);
  assert.match(xml, /<link rel="enclosure" type="audio\/mpeg" href="https:\/\/example\.com\/a\.mp3" length="9"\/>/);
  assert.match(xml, /<content type="html">&lt;p&gt;Hello&lt;\/p&gt;<\/content>/);
  assert.equal(find(root, 'entry').length, 2);
  assert.match(xml, /<author><name>Unknown<\/name><\/author>/, 'entries without any author get one, as RFC 4287 requires');
});

test('Atom needs dates and says so', () => {
  assert.throws(() => writeAtom({ ...base(), updated: undefined as never, items: [{ id: 'x', title: 'No date' }] } as Feed), (e: unknown) => e instanceof FeedError && /updated/.test(e.message));
});

test('JSON Feed 1.1 has the right shape and is valid JSON', () => {
  const f = base();
  f.items = [{ ...f.items[0]!, enclosure: { url: 'https://example.com/a.mp3', length: 9, type: 'audio/mpeg' }, podcast: { duration: '1:30' } }];
  const j = JSON.parse(writeJsonFeed(f));
  assert.equal(j.version, 'https://jsonfeed.org/version/1.1');
  assert.equal(j.home_page_url, 'https://example.com/');
  assert.equal(j.items[0].content_html, '<p>Hello</p>');
  assert.equal(j.items[0].date_published, '2024-05-05T12:30:05Z');
  assert.deepEqual(j.items[0].tags, ['x', 'y']);
  assert.deepEqual(j.items[0].attachments, [{ url: 'https://example.com/a.mp3', mime_type: 'audio/mpeg', size_in_bytes: 9, duration_in_seconds: 90 }]);
  assert.equal(j.language, 'en-GB');
});

test('every problem is reported at once, and nothing is written', () => {
  const bad: Feed = {
    title: ' ', link: '/relative', description: '', language: 'not a tag', updated: 'soon',
    items: [
      { id: 'a', title: 'A', link: 'javascript:alert(1)', published: 'nope', enclosure: { url: 'ftp://x/y.mp3', length: -1, type: 'mp3' }, podcast: { duration: '99:99:99:1' } },
      { id: 'a', title: '' },
    ],
  };
  const p = feedProblems(bad);
  assert.ok(p.length >= 10, `got ${p.length}: ${p.join(' | ')}`);
  assert.ok(p.some((x) => /used twice/.test(x)));
  assert.ok(p.some((x) => /enclosure length/.test(x)));
  assert.ok(p.some((x) => /link must be an absolute/.test(x)));
  for (const fmt of ['rss', 'atom', 'json'] as const) {
    assert.throws(() => write(fmt, bad), (e: unknown) => e instanceof FeedError && e.problems.length === p.length);
  }
});

test('hostile text cannot break out of the markup', () => {
  const f = base();
  f.title = 'x</title><script>alert(1)</script>';
  f.items = [{ id: 'h', title: 'a"b<c>&\u0000\u0001', summary: ']]></description><evil/>', contentHtml: '<p>]]></content:encoded><evil/></p>', published: T0 }];
  for (const xml of [writeRss(f), writeAtom(f)]) {
    const root = parseXml(xml);
    assert.equal(find(root, 'evil').length, 0);
    assert.equal(find(root, 'script').length, 0);
  }
  assert.ok(find(parseXml(writeRss(f)), 'title')[0]!.text.includes('</title><script>'));
});

test('maxItems keeps the newest', () => {
  const f = base();
  const x = writeRss(f, { maxItems: 1 });
  assert.equal(find(parseXml(x), 'item').length, 1);
  assert.match(x, /Second/);
  assert.doesNotMatch(x, /First/);
});

test('respond: 200 with validators, then 304 on a matching ETag', () => {
  const o = { now: () => T0 + 10_000 };
  const a = respond('rss', base(), {}, o);
  assert.equal(a.status, 200);
  assert.equal(a.headers['Content-Type'], 'application/rss+xml; charset=utf-8');
  assert.equal(a.headers['ETag'], etagOf(a.body));
  assert.equal(a.headers['Last-Modified'], 'Mon, 06 May 2024 12:30:06 GMT');
  const b = respond('rss', base(), { headers: { 'if-none-match': `W/${a.headers['ETag']}, "other"` } }, o);
  assert.equal(b.status, 304);
  assert.equal(b.body, '');
  assert.equal(b.headers['ETag'], a.headers['ETag']);
  assert.equal(b.headers['Content-Type'], undefined);
});

test('respond: If-None-Match beats If-Modified-Since, and a stale ETag gets a full body', () => {
  const o = { now: () => T0 + 10_000 };
  const lm = respond('atom', base(), {}, o).headers['Last-Modified']!;
  const r = respond('atom', base(), { headers: { 'if-none-match': '"stale"', 'if-modified-since': lm } }, o);
  assert.equal(r.status, 200, 'the date is ignored when an ETag is sent');
  assert.equal(respond('atom', base(), { headers: { 'if-modified-since': lm } }, o).status, 304);
  assert.equal(respond('atom', base(), { headers: { 'if-modified-since': 'Mon, 06 May 2024 12:30:05 GMT' } }, o).status, 200, 'older than the change');
  assert.equal(respond('atom', base(), { headers: { 'if-modified-since': 'garbage' } }, o).status, 200);
  assert.equal(respond('atom', base(), { headers: { 'if-none-match': '*' } }, o).status, 304);
});

test('respond: Last-Modified is never in the future, HEAD has no body, POST is refused', () => {
  const future: Feed = { ...base(), updated: T0 + 10 * 86_400_000 };
  const r = respond('json', future, {}, { now: () => T0 });
  assert.equal(r.headers['Last-Modified'], rfc822(new Date(T0)));
  assert.equal(r.headers['Content-Type'], 'application/feed+json; charset=utf-8');
  const h = respond('json', base(), { method: 'head' }, { now: () => T0 });
  assert.equal(h.status, 200);
  assert.equal(h.body, '');
  const p = respond('rss', base(), { method: 'POST' });
  assert.equal(p.status, 405);
  assert.equal(p.headers['Allow'], 'GET, HEAD');
});

test('the same feed always gives the same bytes and ETag', () => {
  assert.equal(etagOf(writeRss(base())), etagOf(writeRss(base())));
  assert.notEqual(etagOf(writeRss(base())), etagOf(writeAtom(base())));
});

// ================================================================== exact output, every branch

const full = (): Feed => ({
  id: 'urn:uuid:feed-1',
  title: 'Notes & <Things>',
  link: 'https://example.com/',
  selfUrl: 'https://example.com/feed.xml?a=1&b=2',
  description: 'Writing "on" the web',
  language: 'en-GB',
  updated: '2024-05-07T01:02:03Z',
  authors: [{ name: 'Ann', email: 'ann@example.com', url: 'https://example.com/ann', avatar: 'https://example.com/ann.png' }, { name: 'Bob' }],
  image: 'https://example.com/logo.png',
  icon: 'https://example.com/icon.png',
  copyright: '(c) 2024 <Ann>',
  generator: 'feed-write',
  categories: ['news', 'a&b'],
  ttlMinutes: 0,
  podcast: {
    author: 'Ann', summary: 'All about it', subtitle: 'Sub', explicit: false, type: 'serial',
    owner: { name: 'Ann', email: 'ann@example.com' }, image: 'https://example.com/cover.jpg',
    categories: [['Technology', 'Tech News'], ['Comedy']], block: true, complete: true, newFeedUrl: 'https://example.com/new.xml',
    locked: { value: false, owner: 'ann@example.com' }, funding: [{ url: 'https://example.com/fund', text: 'Support <us>' }],
  },
  items: [
    { id: 'https://example.com/1', link: 'https://example.com/1', title: 'One', summary: 'Sum & more', contentHtml: '<p>Hi ]]> there</p>', published: '2024-05-01', updated: T0, authors: [{ name: 'Ann', email: 'ann@example.com', url: 'https://example.com/ann' }], categories: ['x', 'y&z'], commentsUrl: 'https://example.com/1#c', image: 'https://example.com/1.png', language: 'fr',
      enclosure: { url: 'https://example.com/1.mp3', length: 1234, type: 'audio/mpeg', duration: 99 },
      media: { content: [{ url: 'https://example.com/1.jpg', type: 'image/jpeg', medium: 'image', width: 640, height: 480, duration: 5, fileSize: 777 }], thumbnail: { url: 'https://example.com/t.jpg', width: 64, height: 48 }, description: 'A <photo>', credit: 'Ann' },
      podcast: { duration: '1:02:03', episode: 3, season: 0, episodeType: 'bonus', explicit: true, image: 'https://example.com/ep.jpg', subtitle: 'ep sub', summary: 'ep sum', transcript: { url: 'https://example.com/1.vtt', type: 'text/vtt', language: 'en' }, chapters: { url: 'https://example.com/1.json', type: 'application/json+chapters' }, block: true } },
    { id: 'tag:example.com,2024:2', link: 'https://example.com/2', title: 'Two', contentHtml: '<b>only html</b>', updated: '2024-05-03T04:05:06+02:00', authors: [{ name: 'Bob' }],
      enclosure: { url: 'https://example.com/2.mp3', length: 5, type: 'audio/mpeg' }, podcast: { duration: 61, explicit: false, episodeType: 'full' } },
    { id: 'https://example.com/3', link: 'https://example.com/3', title: 'Three', contentText: 'plain <text>', published: new Date(Date.UTC(2005, 0, 2, 3, 4, 5)), enclosure: { url: 'https://example.com/3.mp4', length: 0, type: 'video/mp4' } },
    { id: 'https://example.com/4', title: 'Four', summary: 'just a summary', contentText: 'four text', published: 1_000_000_000_000, enclosure: { url: 'https://example.com/4.m4a', length: 9, type: 'audio/x-m4a', duration: 12 }, media: { thumbnail: { url: 'https://example.com/t4.jpg' } } },
  ],
});

const GOLD_RSS = [
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<rss version=\"2.0\" xmlns:atom=\"http://www.w3.org/2005/Atom\" xmlns:content=\"http://purl.org/rss/1.0/modules/content/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:itunes=\"http://www.itunes.com/dtds/podcast-1.0.dtd\" xmlns:media=\"http://search.yahoo.com/mrss/\" xmlns:podcast=\"https://podcastindex.org/namespace/1.0\">",
  "<channel>",
  "<title>Notes &amp; &lt;Things&gt;</title>",
  "<link>https://example.com/</link>",
  "<description>Writing \"on\" the web</description>",
  "<language>en-GB</language>",
  "<copyright>(c) 2024 &lt;Ann&gt;</copyright>",
  "<lastBuildDate>Tue, 07 May 2024 01:02:03 GMT</lastBuildDate>",
  "<generator>feed-write</generator>",
  "<docs>https://www.rssboard.org/rss-specification</docs>",
  "<ttl>0</ttl>",
  "<category>news</category>",
  "<category>a&amp;b</category>",
  "<image><url>https://example.com/logo.png</url><title>Notes &amp; &lt;Things&gt;</title><link>https://example.com/</link></image>",
  "<atom:link href=\"https://example.com/feed.xml?a=1&amp;b=2\" rel=\"self\" type=\"application/rss+xml\"/>",
  "<itunes:author>Ann</itunes:author>",
  "<itunes:subtitle>Sub</itunes:subtitle>",
  "<itunes:summary>All about it</itunes:summary>",
  "<itunes:explicit>false</itunes:explicit>",
  "<itunes:type>serial</itunes:type>",
  "<itunes:image href=\"https://example.com/cover.jpg\"/>",
  "<itunes:owner><itunes:name>Ann</itunes:name><itunes:email>ann@example.com</itunes:email></itunes:owner>",
  "<itunes:category text=\"Technology\"><itunes:category text=\"Tech News\"/></itunes:category>",
  "<itunes:category text=\"Comedy\"/>",
  "<itunes:block>Yes</itunes:block>",
  "<itunes:complete>Yes</itunes:complete>",
  "<itunes:new-feed-url>https://example.com/new.xml</itunes:new-feed-url>",
  "<podcast:locked owner=\"ann@example.com\">no</podcast:locked>",
  "<podcast:funding url=\"https://example.com/fund\">Support &lt;us&gt;</podcast:funding>",
  "<item>",
  "<title>One</title>",
  "<link>https://example.com/1</link>",
  "<guid isPermaLink=\"true\">https://example.com/1</guid>",
  "<description>Sum &amp; more</description>",
  "<content:encoded><![CDATA[<p>Hi ]]]]><![CDATA[> there</p>]]></content:encoded>",
  "<pubDate>Wed, 01 May 2024 00:00:00 GMT</pubDate>",
  "<author>ann@example.com (Ann)</author>",
  "<category>x</category>",
  "<category>y&amp;z</category>",
  "<comments>https://example.com/1#c</comments>",
  "<enclosure url=\"https://example.com/1.mp3\" length=\"1234\" type=\"audio/mpeg\"/>",
  "<media:content url=\"https://example.com/1.jpg\" type=\"image/jpeg\" medium=\"image\" width=\"640\" height=\"480\" duration=\"5\" fileSize=\"777\"/>",
  "<media:thumbnail url=\"https://example.com/t.jpg\" width=\"64\" height=\"48\"/>",
  "<media:description type=\"plain\">A &lt;photo&gt;</media:description>",
  "<media:credit role=\"author\">Ann</media:credit>",
  "<itunes:duration>1:02:03</itunes:duration>",
  "<itunes:episode>3</itunes:episode>",
  "<itunes:season>0</itunes:season>",
  "<itunes:episodeType>bonus</itunes:episodeType>",
  "<itunes:explicit>true</itunes:explicit>",
  "<itunes:image href=\"https://example.com/ep.jpg\"/>",
  "<itunes:subtitle>ep sub</itunes:subtitle>",
  "<itunes:summary>ep sum</itunes:summary>",
  "<itunes:block>Yes</itunes:block>",
  "<podcast:transcript url=\"https://example.com/1.vtt\" type=\"text/vtt\" language=\"en\"/>",
  "<podcast:chapters url=\"https://example.com/1.json\" type=\"application/json+chapters\"/>",
  "</item>",
  "<item>",
  "<title>Two</title>",
  "<link>https://example.com/2</link>",
  "<guid isPermaLink=\"false\">tag:example.com,2024:2</guid>",
  "<description><![CDATA[<b>only html</b>]]></description>",
  "<content:encoded><![CDATA[<b>only html</b>]]></content:encoded>",
  "<pubDate>Fri, 03 May 2024 02:05:06 GMT</pubDate>",
  "<dc:creator>Bob</dc:creator>",
  "<enclosure url=\"https://example.com/2.mp3\" length=\"5\" type=\"audio/mpeg\"/>",
  "<itunes:duration>1:01</itunes:duration>",
  "<itunes:episodeType>full</itunes:episodeType>",
  "<itunes:explicit>false</itunes:explicit>",
  "</item>",
  "<item>",
  "<title>Three</title>",
  "<link>https://example.com/3</link>",
  "<guid isPermaLink=\"true\">https://example.com/3</guid>",
  "<pubDate>Sun, 02 Jan 2005 03:04:05 GMT</pubDate>",
  "<enclosure url=\"https://example.com/3.mp4\" length=\"0\" type=\"video/mp4\"/>",
  "</item>",
  "<item>",
  "<title>Four</title>",
  "<guid isPermaLink=\"false\">https://example.com/4</guid>",
  "<description>just a summary</description>",
  "<pubDate>Sun, 09 Sep 2001 01:46:40 GMT</pubDate>",
  "<enclosure url=\"https://example.com/4.m4a\" length=\"9\" type=\"audio/x-m4a\"/>",
  "<media:thumbnail url=\"https://example.com/t4.jpg\"/>",
  "</item>",
  "</channel>",
  "</rss>",
].join('\n') + '\n';

const GOLD_ATOM = [
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<feed xmlns=\"http://www.w3.org/2005/Atom\" xml:lang=\"en-GB\" xmlns:media=\"http://search.yahoo.com/mrss/\">",
  "<id>urn:uuid:feed-1</id>",
  "<title type=\"text\">Notes &amp; &lt;Things&gt;</title>",
  "<subtitle type=\"text\">Writing \"on\" the web</subtitle>",
  "<updated>2024-05-07T01:02:03Z</updated>",
  "<link rel=\"alternate\" type=\"text/html\" href=\"https://example.com/\"/>",
  "<link rel=\"self\" type=\"application/atom+xml\" href=\"https://example.com/feed.xml?a=1&amp;b=2\"/>",
  "<author><name>Ann</name><email>ann@example.com</email><uri>https://example.com/ann</uri></author>",
  "<author><name>Bob</name></author>",
  "<category term=\"news\"/>",
  "<category term=\"a&amp;b\"/>",
  "<generator>feed-write</generator>",
  "<icon>https://example.com/icon.png</icon>",
  "<logo>https://example.com/logo.png</logo>",
  "<rights type=\"text\">(c) 2024 &lt;Ann&gt;</rights>",
  "<entry>",
  "<id>https://example.com/1</id>",
  "<title type=\"text\">One</title>",
  "<updated>2024-05-06T12:30:05Z</updated>",
  "<published>2024-05-01T00:00:00Z</published>",
  "<link rel=\"alternate\" type=\"text/html\" href=\"https://example.com/1\"/>",
  "<link rel=\"enclosure\" type=\"audio/mpeg\" href=\"https://example.com/1.mp3\" length=\"1234\"/>",
  "<link rel=\"replies\" href=\"https://example.com/1#c\"/>",
  "<author><name>Ann</name><email>ann@example.com</email><uri>https://example.com/ann</uri></author>",
  "<category term=\"x\"/>",
  "<category term=\"y&amp;z\"/>",
  "<summary type=\"text\">Sum &amp; more</summary>",
  "<content type=\"html\">&lt;p&gt;Hi ]]&gt; there&lt;/p&gt;</content>",
  "<media:content url=\"https://example.com/1.jpg\" type=\"image/jpeg\" medium=\"image\" width=\"640\" height=\"480\"/>",
  "<media:thumbnail url=\"https://example.com/t.jpg\"/>",
  "</entry>",
  "<entry>",
  "<id>tag:example.com,2024:2</id>",
  "<title type=\"text\">Two</title>",
  "<updated>2024-05-03T02:05:06Z</updated>",
  "<link rel=\"alternate\" type=\"text/html\" href=\"https://example.com/2\"/>",
  "<link rel=\"enclosure\" type=\"audio/mpeg\" href=\"https://example.com/2.mp3\" length=\"5\"/>",
  "<author><name>Bob</name></author>",
  "<content type=\"html\">&lt;b&gt;only html&lt;/b&gt;</content>",
  "</entry>",
  "<entry>",
  "<id>https://example.com/3</id>",
  "<title type=\"text\">Three</title>",
  "<updated>2005-01-02T03:04:05Z</updated>",
  "<published>2005-01-02T03:04:05Z</published>",
  "<link rel=\"alternate\" type=\"text/html\" href=\"https://example.com/3\"/>",
  "<link rel=\"enclosure\" type=\"video/mp4\" href=\"https://example.com/3.mp4\" length=\"0\"/>",
  "<content type=\"text\">plain &lt;text&gt;</content>",
  "</entry>",
  "<entry>",
  "<id>https://example.com/4</id>",
  "<title type=\"text\">Four</title>",
  "<updated>2001-09-09T01:46:40Z</updated>",
  "<published>2001-09-09T01:46:40Z</published>",
  "<link rel=\"enclosure\" type=\"audio/x-m4a\" href=\"https://example.com/4.m4a\" length=\"9\"/>",
  "<summary type=\"text\">just a summary</summary>",
  "<content type=\"text\">four text</content>",
  "<media:thumbnail url=\"https://example.com/t4.jpg\"/>",
  "</entry>",
  "</feed>",
].join('\n') + '\n';

const GOLD_JSON = [
  "{",
  "  \"version\": \"https://jsonfeed.org/version/1.1\",",
  "  \"title\": \"Notes & <Things>\",",
  "  \"home_page_url\": \"https://example.com/\",",
  "  \"feed_url\": \"https://example.com/feed.xml?a=1&b=2\",",
  "  \"description\": \"Writing \\\"on\\\" the web\",",
  "  \"icon\": \"https://example.com/logo.png\",",
  "  \"favicon\": \"https://example.com/icon.png\",",
  "  \"authors\": [",
  "    {",
  "      \"name\": \"Ann\",",
  "      \"url\": \"https://example.com/ann\",",
  "      \"avatar\": \"https://example.com/ann.png\"",
  "    },",
  "    {",
  "      \"name\": \"Bob\"",
  "    }",
  "  ],",
  "  \"language\": \"en-GB\",",
  "  \"items\": [",
  "    {",
  "      \"id\": \"https://example.com/1\",",
  "      \"url\": \"https://example.com/1\",",
  "      \"title\": \"One\",",
  "      \"content_html\": \"<p>Hi ]]> there</p>\",",
  "      \"summary\": \"Sum & more\",",
  "      \"image\": \"https://example.com/1.png\",",
  "      \"date_published\": \"2024-05-01T00:00:00Z\",",
  "      \"date_modified\": \"2024-05-06T12:30:05Z\",",
  "      \"authors\": [",
  "        {",
  "          \"name\": \"Ann\",",
  "          \"url\": \"https://example.com/ann\"",
  "        }",
  "      ],",
  "      \"tags\": [",
  "        \"x\",",
  "        \"y&z\"",
  "      ],",
  "      \"language\": \"fr\",",
  "      \"attachments\": [",
  "        {",
  "          \"url\": \"https://example.com/1.mp3\",",
  "          \"mime_type\": \"audio/mpeg\",",
  "          \"size_in_bytes\": 1234,",
  "          \"duration_in_seconds\": 3723",
  "        }",
  "      ]",
  "    },",
  "    {",
  "      \"id\": \"tag:example.com,2024:2\",",
  "      \"url\": \"https://example.com/2\",",
  "      \"title\": \"Two\",",
  "      \"content_html\": \"<b>only html</b>\",",
  "      \"date_modified\": \"2024-05-03T02:05:06Z\",",
  "      \"authors\": [",
  "        {",
  "          \"name\": \"Bob\"",
  "        }",
  "      ],",
  "      \"attachments\": [",
  "        {",
  "          \"url\": \"https://example.com/2.mp3\",",
  "          \"mime_type\": \"audio/mpeg\",",
  "          \"size_in_bytes\": 5,",
  "          \"duration_in_seconds\": 61",
  "        }",
  "      ]",
  "    },",
  "    {",
  "      \"id\": \"https://example.com/3\",",
  "      \"url\": \"https://example.com/3\",",
  "      \"title\": \"Three\",",
  "      \"content_text\": \"plain <text>\",",
  "      \"date_published\": \"2005-01-02T03:04:05Z\",",
  "      \"attachments\": [",
  "        {",
  "          \"url\": \"https://example.com/3.mp4\",",
  "          \"mime_type\": \"video/mp4\",",
  "          \"size_in_bytes\": 0",
  "        }",
  "      ]",
  "    },",
  "    {",
  "      \"id\": \"https://example.com/4\",",
  "      \"title\": \"Four\",",
  "      \"content_text\": \"four text\",",
  "      \"summary\": \"just a summary\",",
  "      \"image\": \"https://example.com/t4.jpg\",",
  "      \"date_published\": \"2001-09-09T01:46:40Z\",",
  "      \"attachments\": [",
  "        {",
  "          \"url\": \"https://example.com/4.m4a\",",
  "          \"mime_type\": \"audio/x-m4a\",",
  "          \"size_in_bytes\": 9,",
  "          \"duration_in_seconds\": 12",
  "        }",
  "      ]",
  "    }",
  "  ]",
  "}",
].join('\n') + '\n';

test('RSS 2.0, written in full, is exactly this document', () => {
  assert.equal(writeRss(full()), GOLD_RSS);
  parseXml(GOLD_RSS);
});

test('Atom 1.0, written in full, is exactly this document', () => {
  assert.equal(writeAtom(full()), GOLD_ATOM);
  parseXml(GOLD_ATOM);
});

test('JSON Feed 1.1, written in full, is exactly this document', () => {
  assert.equal(writeJsonFeed(full()), GOLD_JSON);
  assert.equal(JSON.parse(GOLD_JSON).items.length, 4);
  assert.equal(write('rss', full()), GOLD_RSS);
  assert.equal(write('atom', full()), GOLD_ATOM);
  assert.equal(write('json', full()), GOLD_JSON);
});

const MIN: Feed = { title: 'T', link: 'https://e.com/', description: 'D', items: [{ id: 'i1', title: 'I' }] };

test('the smallest feed: no namespaces, no dates invented, no empty elements', () => {
  assert.equal(writeRss(MIN), [
    '<?xml version="1.0" encoding="UTF-8"?>', '<rss version="2.0">', '<channel>', '<title>T</title>', '<link>https://e.com/</link>', '<description>D</description>',
    '<docs>https://www.rssboard.org/rss-specification</docs>', '<item>', '<title>I</title>', '<guid isPermaLink="false">i1</guid>', '</item>', '</channel>', '</rss>', '',
  ].join('\n'));
  assert.deepEqual(JSON.parse(writeJsonFeed(MIN)), { version: 'https://jsonfeed.org/version/1.1', title: 'T', home_page_url: 'https://e.com/', description: 'D', items: [{ id: 'i1', title: 'I', content_text: '' }] });
  assert.equal(writeJsonFeed(MIN), `${JSON.stringify(JSON.parse(writeJsonFeed(MIN)), null, 2)}\n`);
});

test('Atom: id defaults, language, and entries that say who wrote them', () => {
  const f: Feed = { ...MIN, updated: T0, items: [{ id: 'i1', title: 'I', link: 'https://e.com/i1', updated: T0 }] };
  assert.equal(writeAtom(f), [
    '<?xml version="1.0" encoding="UTF-8"?>', '<feed xmlns="http://www.w3.org/2005/Atom">', '<id>https://e.com/</id>', '<title type="text">T</title>', '<subtitle type="text">D</subtitle>',
    '<updated>2024-05-06T12:30:05Z</updated>', '<link rel="alternate" type="text/html" href="https://e.com/"/>', '<entry>', '<id>i1</id>', '<title type="text">I</title>',
    '<updated>2024-05-06T12:30:05Z</updated>', '<link rel="alternate" type="text/html" href="https://e.com/i1"/>', '<author><name>Unknown</name></author>', '</entry>', '</feed>', '',
  ].join('\n'));
  assert.match(writeAtom({ ...f, selfUrl: 'https://e.com/a.xml' }), /<id>https:\/\/e\.com\/a\.xml<\/id>/);
  assert.match(writeAtom({ ...f, selfUrl: 'https://e.com/a.xml', id: 'urn:x' }), /<id>urn:x<\/id>/);
  assert.match(writeAtom({ ...f, language: 'de' }), /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom" xml:lang="de">/);
  assert.doesNotMatch(writeAtom({ ...f, authors: [{ name: 'A' }] }), /Unknown/, 'a feed author covers the entries');
  assert.doesNotMatch(writeAtom({ ...f, items: [{ ...f.items[0]!, authors: [{ name: 'E' }] }] }), /Unknown/);
  assert.match(writeAtom({ ...f, items: [{ ...f.items[0]!, authors: [{ name: 'E' }] }] }), /<author><name>E<\/name><\/author>/);
  assert.match(writeAtom({ ...f, authors: [] }), /Unknown/, 'an empty author list covers nothing');
  assert.match(writeAtom({ ...f, items: [{ ...f.items[0]!, authors: [] }] }), /Unknown/);
  assert.doesNotMatch(writeAtom({ ...f, items: [{ ...f.items[0]!, published: T0 }] }).replace(/<published>[^<]*<\/published>/, ''), /<published>/);
  assert.match(writeAtom({ ...f, items: [{ ...f.items[0]!, published: '2024-01-02T03:04:05Z', updated: undefined as never }] }), /<updated>2024-01-02T03:04:05Z<\/updated>\n<published>2024-01-02T03:04:05Z<\/published>/);
  assert.equal(writeAtom({ ...f, updated: undefined as never }).includes('<updated>2024-05-06T12:30:05Z</updated>\n<link rel="alternate" type="text/html" href="https://e.com/"/>'), true, 'the feed date falls back to the newest entry');
});

test('Atom refuses what RFC 4287 forbids: no date, an entry with no date, an entry with neither link nor content', () => {
  const err = (f: Feed) => { try { writeAtom(f); } catch (e) { return (e as FeedError).problems; } return null; };
  assert.deepEqual(err({ ...MIN, items: [{ id: 'a', title: 'A', link: 'https://e.com/a' }] }), ['an Atom feed needs a date: give the feed or an item an updated time']);
  assert.deepEqual(err({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', link: 'https://e.com/a' }, { id: 'b', title: 'B', link: 'https://e.com/b', updated: T0 }] }), ['Atom entries need an updated or published date: a']);
  const many = Array.from({ length: 7 }, (_v, i) => ({ id: `n${i}`, title: 'N', link: 'https://e.com/n' }));
  assert.deepEqual(err({ ...MIN, updated: T0, items: many }), ['Atom entries need an updated or published date: n0, n1, n2, n3, n4']);
  const dated = many.map((m) => ({ ...m, link: undefined as never, updated: T0 }));
  assert.deepEqual(err({ ...MIN, updated: T0, items: dated }), ['Atom entries need a link or content (RFC 4287 section 4.1.2): n0, n1, n2, n3, n4']);
  assert.equal(err({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', updated: T0, contentText: 'x' }] }), null);
  assert.equal(err({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', updated: T0, contentHtml: '<p>x</p>' }] }), null);
  assert.equal(err({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', updated: T0, link: 'https://e.com/a' }] }), null);
  assert.deepEqual(err({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', updated: T0, summary: 'only a summary' }] }), ['Atom entries need a link or content (RFC 4287 section 4.1.2): a']);
});

test('RSS dates and the channel date: the feed date, else the newest change, else none', () => {
  const dated = (f: Partial<Feed>) => writeRss({ ...MIN, ...f });
  assert.match(dated({ updated: '2024-05-06T12:30:05Z' }), /<lastBuildDate>Mon, 06 May 2024 12:30:05 GMT<\/lastBuildDate>/);
  assert.match(dated({ items: [{ id: 'a', title: 'A', published: T0 }, { id: 'b', title: 'B', updated: T0 + 5000 }, { id: 'c', title: 'C', published: T0 - 5000 }] }), /<lastBuildDate>Mon, 06 May 2024 12:30:10 GMT<\/lastBuildDate>/);
  assert.doesNotMatch(dated({}), /lastBuildDate|pubDate/);
  assert.match(dated({ updated: 0, items: [{ id: 'a', title: 'A', published: T0 }] }), /<lastBuildDate>Thu, 01 Jan 1970 00:00:00 GMT<\/lastBuildDate>/, 'epoch zero is a date, not a missing one');
  const it = (x: object) => writeRss({ ...MIN, items: [{ id: 'a', title: 'A', ...x }] });
  assert.match(it({ published: T0, updated: T0 + 1000 }), /<pubDate>Mon, 06 May 2024 12:30:05 GMT<\/pubDate>/);
  assert.match(it({ updated: T0 + 1000 }), /<pubDate>Mon, 06 May 2024 12:30:06 GMT<\/pubDate>/);
  assert.match(it({ published: 0 }), /<pubDate>Thu, 01 Jan 1970 00:00:00 GMT<\/pubDate>/);
});

test('RSS items: guid, description, content and author, one rule at a time', () => {
  const it = (x: object) => writeRss({ ...MIN, items: [{ id: 'a', title: 'A', ...x }] });
  assert.match(it({ id: 'https://e.com/a', link: 'https://e.com/a' }), /<guid isPermaLink="true">https:\/\/e\.com\/a<\/guid>/);
  assert.match(it({ id: 'https://e.com/a', link: 'https://e.com/b' }), /<guid isPermaLink="false">/);
  assert.match(it({ id: 'https://e.com/a' }), /<guid isPermaLink="false">/);
  assert.match(it({ summary: 'S' }), /<description>S<\/description>\n<\/item>/);
  assert.doesNotMatch(it({ summary: 'S' }), /content:encoded/);
  assert.match(it({ contentHtml: '<i>H</i>' }), /<description><!\[CDATA\[<i>H<\/i>\]\]><\/description>\n<content:encoded><!\[CDATA\[<i>H<\/i>\]\]><\/content:encoded>/);
  assert.match(it({ contentHtml: '<i>H</i>', summary: 'S' }), /<description>S<\/description>\n<content:encoded><!\[CDATA\[<i>H<\/i>\]\]><\/content:encoded>/);
  assert.doesNotMatch(it({ contentText: 'T' }).split('<item>')[1]!, /description|content/);
  assert.match(it({ authors: [{ name: 'N', email: 'n@e.com' }, { name: 'M' }] }), /<author>n@e\.com \(N\)<\/author>/);
  assert.doesNotMatch(it({ authors: [{ name: 'N', email: 'n@e.com' }] }), /dc:creator|xmlns:dc/);
  assert.match(it({ authors: [{ name: 'N' }, { name: 'M', email: 'm@e.com' }] }), /<dc:creator>N<\/dc:creator>/);
  assert.match(it({ authors: [{ name: 'N' }] }), /xmlns:dc="http:\/\/purl\.org\/dc\/elements\/1\.1\/"/);
  assert.doesNotMatch(it({ authors: [] }), /dc:|author/);
  assert.doesNotMatch(it({ authors: [{ name: 'N', email: 'n@e.com' }, { name: 'M' }] }), /dc:creator/);
  assert.match(it({ categories: ['c1', 'c2'] }), /<category>c1<\/category>\n<category>c2<\/category>/);
  assert.match(it({ commentsUrl: 'https://e.com/c' }), /<comments>https:\/\/e\.com\/c<\/comments>/);
});

test('RSS namespaces: each one declared when, and only when, something uses it', () => {
  const head = (f: Partial<Feed>, items: Feed['items'] = MIN.items) => /<rss[^>]*>/.exec(writeRss({ ...MIN, ...f, items }))![0];
  const NS = { atom: 'xmlns:atom="http://www.w3.org/2005/Atom"', content: 'xmlns:content="http://purl.org/rss/1.0/modules/content/"', dc: 'xmlns:dc="http://purl.org/dc/elements/1.1/"', itunes: 'xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"', media: 'xmlns:media="http://search.yahoo.com/mrss/"', podcast: 'xmlns:podcast="https://podcastindex.org/namespace/1.0"' };
  const only = (h: string, want: keyof typeof NS | null) => { for (const [k, v] of Object.entries(NS)) assert.equal(h.includes(v), k === want, `${k} in ${h}`); };
  only(head({}), null);
  only(head({ selfUrl: 'https://e.com/f' }), 'atom');
  only(head({}, [{ id: 'a', title: 'A', contentHtml: 'x' }]), 'content');
  only(head({}, [{ id: 'a', title: 'A', authors: [{ name: 'N' }] }]), 'dc');
  only(head({ podcast: {} }), 'itunes');
  only(head({}, [{ id: 'a', title: 'A', podcast: { episode: 1 } }]), 'itunes');
  only(head({}, [{ id: 'a', title: 'A', media: { description: 'd' } }]), 'media');
  assert.ok(head({ podcast: { locked: { value: true } } }).includes(NS.podcast));
  assert.ok(head({ podcast: { funding: [{ url: 'https://e.com/f', text: 'f' }] } }).includes(NS.podcast));
  const enc = { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' };
  const itunesAnd = (h: string, other: keyof typeof NS) => assert.ok(h.includes(NS.itunes) && h.includes(NS[other]), h);
  itunesAnd(head({}, [{ id: 'a', title: 'A', enclosure: enc, podcast: { transcript: { url: 'https://e.com/t', type: 'text/vtt' } } }]), 'podcast');
  itunesAnd(head({}, [{ id: 'a', title: 'A', enclosure: enc, podcast: { chapters: { url: 'https://e.com/t', type: 'application/json' } } }]), 'podcast');
  assert.equal(head({ podcast: { funding: [] } }).includes(NS.podcast), false, 'an empty funding list uses nothing');
  assert.equal(head({}, [{ id: 'a', title: 'A', enclosure: enc, podcast: { duration: 5 } }]).includes(NS.podcast), false);
});

test('podcast channel tags: written when given, silent when not', () => {
  const ch = (podcast: NonNullable<Feed['podcast']>) => writeRss({ ...MIN, podcast, items: [] });
  const none = ch({});
  assert.doesNotMatch(none, /<itunes:/);
  assert.match(ch({ explicit: true }), /<itunes:explicit>true<\/itunes:explicit>/);
  assert.match(ch({ explicit: false }), /<itunes:explicit>false<\/itunes:explicit>/);
  assert.doesNotMatch(ch({ block: false, complete: false }), /<itunes:(block|complete)>/);
  assert.match(ch({ block: true }), /<itunes:block>Yes<\/itunes:block>/);
  assert.match(ch({ complete: true }), /<itunes:complete>Yes<\/itunes:complete>/);
  assert.match(ch({ locked: { value: true } }), /<podcast:locked>yes<\/podcast:locked>/);
  assert.match(ch({ locked: { value: false, owner: 'o@e.com' } }), /<podcast:locked owner="o@e\.com">no<\/podcast:locked>/);
  assert.match(ch({ categories: [['A'], ['B', 'C']] }), /<itunes:category text="A"\/>\n<itunes:category text="B"><itunes:category text="C"\/><\/itunes:category>/);
  assert.match(ch({ categories: [['A&B', 'C"D']] }), /<itunes:category text="A&amp;B"><itunes:category text="C&quot;D"\/><\/itunes:category>/);
  assert.match(ch({ owner: { name: 'O&P', email: 'o@e.com' } }), /<itunes:owner><itunes:name>O&amp;P<\/itunes:name><itunes:email>o@e\.com<\/itunes:email><\/itunes:owner>/);
  assert.match(ch({ funding: [{ url: 'https://e.com/f?a=1&b=2', text: 'T & U' }, { url: 'https://e.com/g', text: 'G' }] }), /<podcast:funding url="https:\/\/e\.com\/f\?a=1&amp;b=2">T &amp; U<\/podcast:funding>\n<podcast:funding url="https:\/\/e\.com\/g">G<\/podcast:funding>/);
  assert.match(ch({ author: 'A', subtitle: 'B', summary: 'C', type: 'episodic', image: 'https://e.com/i.jpg', newFeedUrl: 'https://e.com/n' }), /<itunes:author>A<\/itunes:author>\n<itunes:subtitle>B<\/itunes:subtitle>\n<itunes:summary>C<\/itunes:summary>\n<itunes:type>episodic<\/itunes:type>\n<itunes:image href="https:\/\/e\.com\/i\.jpg"\/>\n<itunes:new-feed-url>https:\/\/e\.com\/n<\/itunes:new-feed-url>/);
});

test('episode tags: written when given, silent when not', () => {
  const enc = { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' };
  const ep = (podcast: object) => writeRss({ ...MIN, items: [{ id: 'a', title: 'A', enclosure: enc, podcast }] });
  assert.doesNotMatch(ep({}), /<itunes:/);
  assert.match(ep({ duration: 0 }), /<itunes:duration>0:00<\/itunes:duration>/);
  assert.match(ep({ episode: 0, season: 0 }), /<itunes:episode>0<\/itunes:episode>\n<itunes:season>0<\/itunes:season>/);
  assert.match(ep({ explicit: false }), /<itunes:explicit>false<\/itunes:explicit>/);
  assert.doesNotMatch(ep({ block: false }), /block/);
  assert.match(ep({ transcript: { url: 'https://e.com/t', type: 'text/vtt' } }), /<podcast:transcript url="https:\/\/e\.com\/t" type="text\/vtt"\/>/);
  assert.match(ep({ subtitle: 'S', summary: 'U' }), /<itunes:subtitle>S<\/itunes:subtitle>\n<itunes:summary>U<\/itunes:summary>/);
});

test('Media RSS: only what was given', () => {
  const media = (m: object) => writeRss({ ...MIN, items: [{ id: 'a', title: 'A', media: m }] });
  assert.match(media({ content: [{ url: 'https://e.com/a.png' }] }), /<media:content url="https:\/\/e\.com\/a\.png"\/>/);
  assert.match(media({ content: [{ url: 'https://e.com/a.png', width: 0, height: 0, duration: 0, fileSize: 0 }] }), /<media:content url="https:\/\/e\.com\/a\.png" width="0" height="0" duration="0" fileSize="0"\/>/);
  assert.match(media({ content: [{ url: 'https://e.com/a.png' }, { url: 'https://e.com/b.png', medium: 'audio' }] }), /a\.png"\/>\n<media:content url="https:\/\/e\.com\/b\.png" medium="audio"\/>/);
  assert.match(media({ thumbnail: { url: 'https://e.com/t.png', height: 3 } }), /<media:thumbnail url="https:\/\/e\.com\/t\.png" height="3"\/>/);
  assert.match(media({ description: 'D', credit: 'C' }), /<media:description type="plain">D<\/media:description>\n<media:credit role="author">C<\/media:credit>/);
  assert.doesNotMatch(media({}), /<media:/);
  assert.match(writeAtom({ ...MIN, updated: T0, items: [{ id: 'a', title: 'A', link: 'https://e.com/a', updated: T0, media: { content: [{ url: 'https://e.com/a.png', duration: 4, fileSize: 5 }] } }] }), /<media:content url="https:\/\/e\.com\/a\.png"\/>/);
});

test('JSON Feed: content, images, dates, attachments and durations take the right source', () => {
  const j = (x: object, f: Partial<Feed> = {}) => JSON.parse(writeJsonFeed({ ...MIN, ...f, items: [{ id: 'a', title: 'A', ...x }] })).items[0];
  assert.equal(j({ summary: 'S' }).content_text, 'S');
  assert.equal(j({ contentText: 'T', summary: 'S' }).content_text, 'T');
  assert.equal(j({ contentHtml: '<p>', summary: 'S' }).content_text, undefined);
  assert.equal(j({ contentHtml: '<p>', contentText: 'T' }).content_text, 'T');
  assert.equal(j({}).content_text, '');
  assert.equal(j({ image: 'https://e.com/i.png', media: { thumbnail: { url: 'https://e.com/t.png' } } }).image, 'https://e.com/i.png');
  assert.equal(j({ media: { thumbnail: { url: 'https://e.com/t.png' } } }).image, 'https://e.com/t.png');
  assert.equal(j({ media: { description: 'x' } }).image, undefined);
  assert.equal(j({ published: 0 }).date_published, '1970-01-01T00:00:00Z');
  assert.equal(j({ updated: 0 }).date_modified, '1970-01-01T00:00:00Z');
  assert.equal(j({}).date_published, undefined);
  assert.equal(j({ authors: [] }).authors, undefined);
  assert.equal(j({ categories: [] }).tags, undefined);
  assert.deepEqual(j({ authors: [{ name: 'N', url: 'https://e.com/n' }] }).authors, [{ name: 'N', url: 'https://e.com/n' }]);
  assert.deepEqual(j({ authors: [{ name: 'N', avatar: 'https://e.com/n.png', email: 'n@e.com' }] }).authors, [{ name: 'N', avatar: 'https://e.com/n.png' }]);
  const enc = { url: 'https://e.com/a.mp3', length: 7, type: 'audio/mpeg' };
  assert.deepEqual(j({ enclosure: enc }).attachments, [{ url: enc.url, mime_type: enc.type, size_in_bytes: 7 }]);
  assert.equal(j({ enclosure: { ...enc, duration: 30 } }).attachments[0].duration_in_seconds, 30);
  assert.equal(j({ enclosure: { ...enc, duration: 0 } }).attachments[0].duration_in_seconds, 0);
  assert.equal(j({ enclosure: { ...enc, duration: 30 }, podcast: { duration: '2:00' } }).attachments[0].duration_in_seconds, 120, 'the episode duration wins');
  assert.equal(j({ enclosure: { ...enc, duration: 30 }, podcast: { duration: 0 } }).attachments[0].duration_in_seconds, 0);
  assert.equal(j({ attachments: undefined }).attachments, undefined);
  assert.equal(j({ link: 'https://e.com/a' }).url, 'https://e.com/a');
  assert.equal(j({}).url, undefined);
  assert.equal(j({ language: 'fr' }).language, 'fr');
  const top = JSON.parse(writeJsonFeed({ ...MIN, selfUrl: 'https://e.com/f.json', image: 'https://e.com/i.png', icon: 'https://e.com/c.png', language: 'en', authors: [{ name: 'A' }] }));
  assert.deepEqual([top.feed_url, top.icon, top.favicon, top.language, top.authors], ['https://e.com/f.json', 'https://e.com/i.png', 'https://e.com/c.png', 'en', [{ name: 'A' }]]);
  const bare = JSON.parse(writeJsonFeed(MIN));
  for (const k of ['feed_url', 'icon', 'favicon', 'language', 'authors']) assert.equal(k in bare, false, k);
  assert.equal(JSON.parse(writeJsonFeed({ ...MIN, authors: [] })).authors, undefined);
});

// ================================================================== text, dates, durations

test('FeedError says every problem, joined, and keeps them as a list', () => {
  const e = new FeedError(['one', 'two']);
  assert.equal(e.message, 'the feed cannot be written: one; two');
  assert.deepEqual(e.problems, ['one', 'two']);
  assert.ok(e instanceof Error);
});

test('xmlSafe keeps exactly what XML 1.0 allows', () => {
  assert.equal(xmlSafe('\t\n\r'), '\t\n\r');
  for (const c of [0x0, 0x1, 0x8, 0xb, 0xc, 0xe, 0x1f]) assert.equal(xmlSafe(`a${String.fromCharCode(c)}b`), 'ab', `U+${c.toString(16)}`);
  for (const c of [0x20, 0x7f, 0x80, 0x9f, 0xa0, 0xd7ff, 0xe000, 0xfffd]) assert.equal(xmlSafe(String.fromCharCode(c)), String.fromCharCode(c), `U+${c.toString(16)}`);
  for (const c of [0xfffe, 0xffff]) assert.equal(xmlSafe(`a${String.fromCharCode(c)}b`), 'ab', `U+${c.toString(16)}`);
  assert.equal(xmlSafe('\u{10000}\u{10FFFF}'), '\u{10000}\u{10FFFF}');
  assert.equal(xmlSafe('😀'), '😀');
  assert.equal(xmlSafe('a\ud800'), 'a', 'a high surrogate at the very end');
  assert.equal(xmlSafe('\ud800𐀀'), '𐀀', 'the lone one goes, the pair stays');
  assert.equal(xmlSafe('\udbff'), '');
  assert.equal(xmlSafe('\udbffa'), 'a', 'a high surrogate before an ordinary letter');
  assert.equal(xmlSafe('\udc00'), '');
  assert.equal(xmlSafe('\udfff'), '');
  assert.equal(xmlSafe('퟿'), '퟿');
  assert.equal(xmlSafe('\ud83d😀'), '😀');
  assert.equal(xmlSafe(''), '');
  assert.equal(xmlSafe('plain'), 'plain');
});

test('escaping: every character that matters, once', () => {
  assert.equal(escapeText('&<>'), '&amp;&lt;&gt;');
  assert.equal(escapeText('&amp;'), '&amp;amp;');
  assert.equal(escapeText('"\'\t\n\r'), '"\'\t\n\r');
  assert.equal(escapeText('a\u0000<'), 'a&lt;');
  assert.equal(escapeAttr('&<>"\'\t\n\r'), '&amp;&lt;&gt;&quot;&apos;&#9;&#10;&#13;');
  assert.equal(escapeAttr('a\u0000b\u0001'), 'ab');
  assert.equal(escapeAttr('plain text é'), 'plain text é');
  assert.equal(cdata('a]]>b]]>c'), '<![CDATA[a]]]]><![CDATA[>b]]]]><![CDATA[>c]]>');
  assert.equal(cdata('x\u0000y'), '<![CDATA[xy]]>');
  assert.equal(cdata(''), '<![CDATA[]]>');
  assert.equal(cdata(']]'), '<![CDATA[]]]]>');
  assert.equal(cdata(']'), '<![CDATA[]]]>');
  assert.equal(parseXml(`<r>${cdata(']]>]]>')}</r>`).text, ']]>]]>');
});

test('dates print with every field padded, in GMT, for every month and weekday', () => {
  assert.equal(rfc822(new Date(Date.UTC(2005, 0, 2, 3, 4, 5))), 'Sun, 02 Jan 2005 03:04:05 GMT');
  assert.equal(rfc3339(new Date(Date.UTC(2005, 0, 2, 3, 4, 5))), '2005-01-02T03:04:05Z');
  assert.equal(rfc822(new Date(Date.UTC(900, 0, 1))), 'Fri, 01 Jan 0900 00:00:00 GMT');
  assert.equal(rfc3339(new Date(Date.UTC(900, 0, 1))), '0900-01-01T00:00:00Z');
  assert.equal(rfc3339(new Date(Date.UTC(2024, 11, 31, 23, 59, 59, 999))), '2024-12-31T23:59:59Z');
  assert.equal(rfc3339(new Date(Date.UTC(9999, 11, 31, 23, 59, 59))), '9999-12-31T23:59:59Z');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  months.forEach((m, i) => {
    assert.equal(rfc822(new Date(Date.UTC(2024, i, 15, 12))).split(' ')[2], m);
    assert.equal(rfc3339(new Date(Date.UTC(2024, i, 15, 12))).slice(5, 7), String(i + 1).padStart(2, '0'));
  });
  ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].forEach((d, i) => assert.equal(rfc822(new Date(Date.UTC(2024, 4, 5 + i))).slice(0, 3), d));
  assert.equal(rfc822(new Date(Date.UTC(2024, 4, 5, 23, 59, 59))), 'Sun, 05 May 2024 23:59:59 GMT');
});

test('toDate accepts the ISO forms and refuses what JavaScript would quietly roll over', () => {
  const iso = (v: string) => toDate(v)?.toISOString();
  assert.equal(iso('2024-05-06'), '2024-05-06T00:00:00.000Z');
  assert.equal(iso('2024-05-06T10:11'), '2024-05-06T10:11:00.000Z');
  assert.equal(iso('2024-05-06T10:11:12'), '2024-05-06T10:11:12.000Z');
  assert.equal(iso('2024-05-06T10:11:12.345'), '2024-05-06T10:11:12.345Z');
  assert.equal(iso('2024-05-06T10:11:12.5Z'), '2024-05-06T10:11:12.500Z');
  assert.equal(iso('2024-05-06T10:11:12Z'), '2024-05-06T10:11:12.000Z');
  assert.equal(iso('2024-05-06 10:11:12Z'), '2024-05-06T10:11:12.000Z');
  assert.equal(iso('2024-05-06T10:11:12+05:30'), '2024-05-06T04:41:12.000Z');
  assert.equal(iso('2024-05-06T10:11:12-0800'), '2024-05-06T18:11:12.000Z');
  assert.equal(iso('2024-05-06T10:11+02:00'), '2024-05-06T08:11:00.000Z');
  assert.equal(iso('2024-05-06T10:11:12+23:59'), '2024-05-05T10:12:12.000Z');
  assert.equal(iso('2024-02-29'), '2024-02-29T00:00:00.000Z');
  assert.equal(iso('2000-02-29'), '2000-02-29T00:00:00.000Z');
  assert.equal(iso('2024-12-31T23:59:59Z'), '2024-12-31T23:59:59.000Z');
  assert.equal(iso('1970-01-01'), '1970-01-01T00:00:00.000Z');
  assert.equal(iso('9999-12-31'), '9999-12-31T00:00:00.000Z');
  for (const bad of ['', 'yesterday', '2024-5-6', '2024-05-06T10', '2024-05-06T10:11:12.', '2024-05-06T10:11:12+2', '2024-05-06T10:11:12+02:0', 'x2024-05-06', '2024-05-06x', ' 2024-05-06', '2024-05-06 ', '2024-05-06T10:11:12z', '2024-05-06t10:11', '24-05-06', '2024/05/06', '2024-05-06T10:11:12ZZ', '2024-05-06T10:11:12.Z']) {
    assert.equal(toDate(bad), undefined, JSON.stringify(bad));
  }
  for (const bad of ['2024-00-10', '2024-13-10', '2024-01-00', '2024-01-32', '2024-02-30', '2023-02-29', '2100-02-29', '2024-04-31', '2024-06-31', '2024-09-31', '2024-11-31', '2024-05-06T24:00', '2024-05-06T24:00:00', '2024-05-06T10:60', '2024-05-06T10:11:60', '2024-05-06T10:11:12+24:00', '2024-05-06T10:11:12+00:60', '2024-05-06T25:00', '1969-12-31', '0000-01-01', '2024-05-06T10:11:12-24:00']) {
    assert.equal(toDate(bad), undefined, bad);
  }
  for (const [ok, day] of [['2024-01-31', 31], ['2024-03-31', 31], ['2024-04-30', 30], ['2024-05-31', 31], ['2024-06-30', 30], ['2024-07-31', 31], ['2024-08-31', 31], ['2024-09-30', 30], ['2024-10-31', 31], ['2024-11-30', 30], ['2024-12-31', 31]] as const) {
    assert.equal(toDate(ok)?.getUTCDate(), day, ok);
  }
  assert.equal(toDate(0)?.getTime(), 0);
  assert.equal(toDate(T0)?.getTime(), T0);
  assert.equal(toDate(-1), undefined);
  assert.equal(toDate(Number.POSITIVE_INFINITY), undefined);
  assert.equal(toDate(8.64e15), undefined, 'past year 9999');
  assert.equal(toDate(Date.UTC(9999, 11, 31, 23, 59, 59))?.getUTCFullYear(), 9999);
  assert.equal(toDate(Date.UTC(10000, 0, 1)), undefined);
  assert.equal(toDate(Date.UTC(1970, 0, 1)) instanceof Date, true);
  const d = new Date(T0);
  const copy = toDate(d)!;
  copy.setTime(0);
  assert.equal(d.getTime(), T0, 'the caller\'s date is never changed');
  assert.equal(toDate(new Date(Number.NaN)), undefined);
  assert.equal(toDate(new Date(Date.UTC(1969, 11, 31))), undefined);
});

test('durations: seconds and clock forms, one boundary at a time', () => {
  assert.equal(itunesDuration(0), '0:00');
  assert.equal(itunesDuration(9), '0:09');
  assert.equal(itunesDuration(59), '0:59');
  assert.equal(itunesDuration(60), '1:00');
  assert.equal(itunesDuration(3599), '59:59');
  assert.equal(itunesDuration(3600), '1:00:00');
  assert.equal(itunesDuration(3661), '1:01:01');
  assert.equal(itunesDuration(359_999), '99:59:59');
  assert.equal(itunesDuration(360_000), undefined);
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(itunesDuration(bad), undefined, String(bad));
  assert.equal(itunesDuration('0:00'), '0:00');
  assert.equal(itunesDuration('5:07'), '5:07');
  assert.equal(itunesDuration('05:07'), '5:07');
  assert.equal(itunesDuration('99:59'), '99:59');
  assert.equal(itunesDuration('60:00'), '60:00', 'minutes may pass 59 when there are no hours');
  assert.equal(itunesDuration('1:2:03'), '1:02:03');
  assert.equal(itunesDuration('001:02:03'), '1:02:03');
  assert.equal(itunesDuration('100:00:00'), '100:00:00');
  assert.equal(itunesDuration(' 1:30 '), '1:30');
  assert.equal(itunesDuration('1:59:59'), '1:59:59');
  for (const bad of ['', 'abc', '5', '5:7', '1:60:00', '1:00:60', '1:75', '0:60', '1000:00:00', '1:2:3:4', '-1:00', '1:-5', '1.5:00', ':30', '1:30:']) assert.equal(itunesDuration(bad), undefined, JSON.stringify(bad));
  assert.equal(durationSeconds(0), 0);
  assert.equal(durationSeconds(90), 90);
  assert.equal(durationSeconds(-1), undefined);
  assert.equal(durationSeconds(1.5), undefined);
  assert.equal(durationSeconds('0:00'), 0);
  assert.equal(durationSeconds('1:30'), 90);
  assert.equal(durationSeconds('1:02:03'), 3723);
  assert.equal(durationSeconds('60:00'), 3600);
  assert.equal(durationSeconds('2:00:00'), 7200);
  assert.equal(durationSeconds('x'), undefined);
});

// ================================================================== checking

const GOOD: Feed = { title: 'T', link: 'https://e.com/', description: 'D', items: [] };
const problems = (patch: object, items: Feed['items'] = []) => feedProblems({ ...GOOD, ...patch, items } as Feed);
const itemProblems = (patch: object) => feedProblems({ ...GOOD, items: [{ id: 'a', title: 'A', ...patch }] } as Feed);

test('feed-level checks: each says what is wrong, and a good value says nothing', () => {
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({ title: '' }), ['the feed title is required']);
  assert.deepEqual(problems({ title: ' \t' }), ['the feed title is required']);
  assert.deepEqual(problems({ title: undefined }), ['the feed title is required']);
  assert.deepEqual(problems({ title: 5 }), ['the feed title is required']);
  assert.deepEqual(problems({ description: '' }), ['the feed description is required']);
  assert.deepEqual(problems({ description: undefined }), ['the feed description is required']);
  assert.deepEqual(problems({ link: 'ftp://e.com/' }), ['the feed link must be an absolute http or https address']);
  assert.deepEqual(problems({ selfUrl: '/feed.xml' }), ['selfUrl must be an absolute http or https address']);
  assert.deepEqual(problems({ image: 'x' }), ['the feed image must be an absolute http or https address']);
  assert.deepEqual(problems({ icon: 'x' }), ['the feed icon must be an absolute http or https address']);
  assert.deepEqual(problems({ image: 'http://e.com/i.png', icon: 'https://e.com/i.png', selfUrl: 'http://e.com/f' }), []);
  assert.deepEqual(problems({ language: 'x_y' }), ['language "x_y" is not a language tag']);
  assert.deepEqual(problems({ updated: 'soon' }), ['the feed date is not a valid date']);
  assert.deepEqual(problems({ updated: 0 }), []);
  assert.deepEqual(problems({ ttlMinutes: 1.5 }), ['ttlMinutes must be a whole number of minutes']);
  assert.deepEqual(problems({ ttlMinutes: -1 }), ['ttlMinutes must be a whole number of minutes']);
  assert.deepEqual(problems({ ttlMinutes: Number.NaN }), ['ttlMinutes must be a whole number of minutes']);
  assert.deepEqual(problems({ ttlMinutes: 0 }), []);
  assert.deepEqual(problems({ ttlMinutes: 60 }), []);
  assert.deepEqual(problems({ authors: [{ name: '' }] }), ['feed author: a name is required']);
  assert.deepEqual(problems({ id: '' }), ['the feed id cannot be empty']);
  assert.deepEqual(problems({ id: '\u0000' }), ['the feed id cannot be empty']);
  assert.deepEqual(problems({ id: 'urn:x' }), []);
});

test('text that is nothing once XML cannot hold it counts as missing', () => {
  assert.deepEqual(problems({ title: '\u0000\u0001' }), ['the feed title is required']);
  assert.deepEqual(problems({ description: '\ud800' }), ['the feed description is required']);
  assert.deepEqual(itemProblems({ id: '\u0000' }), ['item 1 ("A"): an id is required']);
  assert.deepEqual(itemProblems({ title: '\u0008' }), ['item 1 ("\u0008"): a title is required']);
  assert.deepEqual(problems({ authors: [{ name: '\u0000' }] }), ['feed author: a name is required']);
  assert.deepEqual(problems({ podcast: { owner: { name: '\u0000', email: 'a@b.co' } } }), ['the podcast owner needs a name and an email address']);
  assert.deepEqual(problems({ podcast: { categories: [['\u0000']] } }), ['a podcast category cannot be empty']);
  assert.deepEqual(problems({ podcast: { funding: [{ url: 'https://e.com/', text: '\u0000' }] } }), ['podcast funding needs an address and a text']);
  const f: Feed = { ...GOOD, items: [{ id: 'a\u0000', title: 'A' }, { id: 'a', title: 'B' }] };
  assert.deepEqual(feedProblems(f), ['item 2 ("B"): the id "a" is used twice'], 'two ids that become one are one id');
  assert.throws(() => writeAtom({ ...f, updated: T0 }), FeedError);
  const rev: Feed = { ...GOOD, items: [{ id: 'a', title: 'A' }, { id: 'a\u0000', title: 'B' }] };
  assert.deepEqual(feedProblems(rev), ['item 2 ("B"): the id "a" is used twice'], 'in either order, and the message shows the id as it would be written');
  assert.deepEqual(problems({ authors: [{} as never] }), ['feed author: a name is required'], 'a person with no name at all');
  assert.deepEqual(problems({ id: 5 as never }), ['the feed id cannot be empty']);
});

test('addresses: only absolute http and https, with a host, and no spaces or control codes', () => {
  const link = (u: string) => feedProblems({ ...GOOD, link: u }).length === 0;
  for (const ok of ['http://e.com', 'https://e.com/', 'HTTPS://E.COM/Path?q=1#f', 'http://localhost:8080/x', 'http://[::1]/', 'https://e.com/a%20b', 'https://user@e.com/']) assert.equal(link(ok), true, ok);
  for (const bad of ['', ' https://e.com/', 'https://e.com/ ', 'https://e .com/', 'https://e.com/\t', 'https://e.com/\n', 'https://e.com/\u0000', 'https://e.com/\u001f', 'https://e.com/a b', 'https://e.com/a\u00a0b', 'https://e.com/a\u2028b', 'ftp://e.com/', 'javascript:alert(1)', 'data:text/html,x', '/relative', '//e.com/', 'e.com', 'http://', 'https:e.com', 'http:/e.com', 'https:\\\\e.com', 'https://e.com\\x', 'mailto:a@b.co', 'file:///etc/passwd']) assert.equal(link(bad), false, JSON.stringify(bad));
  assert.equal(link('https://e.com/\u007f'), true, 'DEL is escaped by the URL parser, not rejected');
});

test('tags, media types and emails have a shape', () => {
  const lang = (l: string) => feedProblems({ ...GOOD, language: l }).length === 0;
  for (const ok of ['en', 'eng', 'en-GB', 'en-Latn-US', 'en-12345678', 'zh-Hant-TW', 'de-CH-1996', 'EN']) assert.equal(lang(ok), true, ok);
  for (const bad of ['', 'e', 'engl', 'en-', 'en_GB', 'en-a', 'en-123456789', ' en', 'en ', '-en', 'en--GB', 'e1', '12']) assert.equal(lang(bad), false, bad);
  const mime = (m: string) => itemProblems({ enclosure: { url: 'https://e.com/a', length: 1, type: m } }).length === 0;
  for (const ok of ['audio/mpeg', 'application/vnd.api+json', 'text/vtt', 'a/b', 'Audio/MPEG', 'x/y-z', 'a0/b1', 'application/x-www-form_urlencoded', 'a!#$&^_.+-b/c']) assert.equal(mime(ok), true, ok);
  for (const bad of ['', 'audio', '/x', 'a/', 'audio/mp eg', 'audio/-x', '-a/b', 'a/b/c', 'a//b', ' a/b', 'a/b ', 'a/b;charset=x', 'a b/c']) assert.equal(mime(bad), false, JSON.stringify(bad));
  const email = (e: string) => feedProblems({ ...GOOD, authors: [{ name: 'N', email: e }] }).length === 0;
  for (const ok of ['a@b.co', 'a.b+c@d.e.fg', 'a@b.c']) assert.equal(email(ok), true, ok);
  for (const bad of ['', 'a@b', '@b.co', 'a@@b.co', 'a b@c.de', 'a@b.', 'a@.co', '<a>@b.co', 'a@b.c>', 'a@b c.de', 'ab']) assert.equal(email(bad), false, JSON.stringify(bad));
});

test('item checks: every message, with the item named by position and title', () => {
  assert.deepEqual(itemProblems({}), []);
  assert.deepEqual(itemProblems({ id: '' }), ['item 1 ("A"): an id is required']);
  assert.deepEqual(itemProblems({ id: '  ' }), ['item 1 ("A"): an id is required']);
  assert.deepEqual(itemProblems({ id: undefined }), ['item 1 ("A"): an id is required']);
  assert.deepEqual(itemProblems({ title: '' }), ['item 1: a title is required']);
  assert.deepEqual(itemProblems({ title: undefined }), ['item 1: a title is required']);
  assert.deepEqual(itemProblems({ title: ' ' }), ['item 1 (" "): a title is required']);
  assert.deepEqual(itemProblems({ title: 'x'.repeat(40) }), []);
  assert.deepEqual(itemProblems({ title: 'x'.repeat(30), id: '' }), [`item 1 ("${'x'.repeat(30)}"): an id is required`]);
  assert.deepEqual(itemProblems({ title: 'x'.repeat(31), id: '' }), [`item 1 ("${'x'.repeat(30)}"): an id is required`]);
  assert.deepEqual(itemProblems({ link: '/a' }), ['item 1 ("A"): the link must be an absolute http or https address']);
  assert.deepEqual(itemProblems({ commentsUrl: '/a' }), ['item 1 ("A"): commentsUrl must be an absolute http or https address']);
  assert.deepEqual(itemProblems({ image: '/a' }), ['item 1 ("A"): the image must be an absolute http or https address']);
  assert.deepEqual(itemProblems({ language: '??' }), ['item 1 ("A"): language is not a language tag']);
  assert.deepEqual(itemProblems({ published: 'x' }), ['item 1 ("A"): published is not a valid date']);
  assert.deepEqual(itemProblems({ updated: 'x' }), ['item 1 ("A"): updated is not a valid date']);
  assert.deepEqual(itemProblems({ published: 'x', updated: 'y' }), ['item 1 ("A"): published is not a valid date', 'item 1 ("A"): updated is not a valid date']);
  assert.deepEqual(itemProblems({ published: 0, updated: 0 }), []);
  assert.deepEqual(itemProblems({ authors: [{ name: '', email: 'x', url: 'x', avatar: 'x' }] }), [
    'item 1 ("A") author: a name is required', 'item 1 ("A") author: the email address is not valid', 'item 1 ("A") author: the url must be an absolute http or https address', 'item 1 ("A") author: the avatar must be an absolute http or https address',
  ]);
  assert.deepEqual(itemProblems({ authors: [{ name: 'N', email: 'n@e.com', url: 'https://e.com/n', avatar: 'https://e.com/n.png' }] }), []);
  const dup = feedProblems({ ...GOOD, items: [{ id: 'a'.repeat(70), title: 'A' }, { id: 'a'.repeat(70), title: 'B' }, { id: 'z', title: 'Z' }] });
  assert.deepEqual(dup, [`item 2 ("B"): the id "${'a'.repeat(60)}" is used twice`]);
  assert.deepEqual(feedProblems({ ...GOOD, items: [{ id: 'a', title: '' }, { id: 'b', title: '' }] }), ['item 1: a title is required', 'item 2: a title is required']);
});

test('enclosures, episodes and media are checked down to the number', () => {
  const enc = (e: object) => itemProblems({ enclosure: { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg', ...e } });
  assert.deepEqual(enc({}), []);
  assert.deepEqual(enc({ url: 'a.mp3' }), ['item 1 ("A"): the enclosure address must be an absolute http or https address']);
  assert.deepEqual(enc({ length: 0 }), []);
  for (const l of [-1, 1.5, Number.NaN, '5']) assert.deepEqual(enc({ length: l }), ['item 1 ("A"): the enclosure length must be a whole number of bytes'], String(l));
  assert.deepEqual(enc({ type: 'mp3' }), ['item 1 ("A"): the enclosure type is not a media type']);
  const ep = (p: object) => itemProblems({ podcast: p });
  assert.deepEqual(ep({ duration: 'x' }), ['item 1 ("A"): the duration "x" is not seconds or HH:MM:SS']);
  assert.deepEqual(ep({ duration: 1.5 }), ['item 1 ("A"): the duration "1.5" is not seconds or HH:MM:SS']);
  assert.deepEqual(ep({ duration: 0 }), []);
  assert.deepEqual(ep({ duration: '1:30' }), []);
  assert.deepEqual(ep({ episode: -1, season: 1.5 }), ['item 1 ("A"): episode must be a whole number', 'item 1 ("A"): season must be a whole number']);
  assert.deepEqual(ep({ episode: 0, season: 0 }), []);
  assert.deepEqual(ep({ image: '/i.png' }), ['item 1 ("A"): the podcast image must be an absolute http or https address']);
  assert.deepEqual(ep({ transcript: { url: '/t', type: 'text/vtt' } }), ['item 1 ("A"): the transcript needs an address and a media type']);
  assert.deepEqual(ep({ transcript: { url: 'https://e.com/t', type: 'vtt' } }), ['item 1 ("A"): the transcript needs an address and a media type']);
  assert.deepEqual(ep({ transcript: { url: 'https://e.com/t', type: 'text/vtt' } }), []);
  assert.deepEqual(ep({ chapters: { url: '/c', type: 'application/json' } }), ['item 1 ("A"): the chapters need an address and a media type']);
  assert.deepEqual(ep({ chapters: { url: 'https://e.com/c', type: 'json' } }), ['item 1 ("A"): the chapters need an address and a media type']);
  assert.deepEqual(ep({ chapters: { url: 'https://e.com/c', type: 'application/json' } }), []);
  const media = (m: object) => itemProblems({ media: m });
  assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png' }] }), []);
  assert.deepEqual(media({ content: [{ url: '/a.png' }] }), ['item 1 ("A"): a media content address must be an absolute http or https address']);
  assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png', type: 'png' }] }), ['item 1 ("A"): a media content type is not a media type']);
  assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png', type: 'image/png' }] }), []);
  for (const k of ['width', 'height', 'duration', 'fileSize']) {
    assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png', [k]: -1 }] }), [`item 1 ("A"): media ${k} must be a whole number`], k);
    assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png', [k]: 1.5 }] }), [`item 1 ("A"): media ${k} must be a whole number`], k);
    assert.deepEqual(media({ content: [{ url: 'https://e.com/a.png', [k]: 0 }] }), [], k);
  }
  assert.deepEqual(media({ thumbnail: { url: '/t.png' } }), ['item 1 ("A"): the thumbnail must be an absolute http or https address']);
  assert.deepEqual(media({ thumbnail: { url: 'https://e.com/t.png' } }), []);
});

test('show-level podcast checks', () => {
  const show = (p: object, items: Feed['items'] = []) => feedProblems({ ...GOOD, podcast: p, items } as Feed);
  assert.deepEqual(show({}), []);
  assert.deepEqual(show({ image: '/i.png' }), ['the podcast image must be an absolute http or https address']);
  assert.deepEqual(show({ newFeedUrl: '/n' }), ['newFeedUrl must be an absolute http or https address']);
  assert.deepEqual(show({ owner: { name: '', email: 'a@b.co' } }), ['the podcast owner needs a name and an email address']);
  assert.deepEqual(show({ owner: { name: 'N', email: 'x' } }), ['the podcast owner needs a name and an email address']);
  assert.deepEqual(show({ owner: { name: 'N', email: 'n@e.com' } }), []);
  assert.deepEqual(show({ categories: [['A', ' ']] }), ['a podcast category cannot be empty']);
  assert.deepEqual(show({ categories: [[' ', 'B']] }), ['a podcast category cannot be empty']);
  assert.deepEqual(show({ categories: [['A', 'B'], ['C']] }), []);
  assert.deepEqual(show({ funding: [{ url: '/f', text: 't' }] }), ['podcast funding needs an address and a text']);
  assert.deepEqual(show({ funding: [{ url: 'https://e.com/f', text: ' ' }] }), ['podcast funding needs an address and a text']);
  assert.deepEqual(show({ funding: [{ url: 'https://e.com/f', text: 't' }] }), []);
  const enc = { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' };
  const need = ['every podcast episode needs an enclosure with the audio'];
  assert.deepEqual(show({}, [{ id: 'a', title: 'A', podcast: {} }]), need);
  assert.deepEqual(show({}, [{ id: 'a', title: 'A', podcast: {}, enclosure: enc }, { id: 'b', title: 'B', podcast: {} }]), need);
  assert.deepEqual(show({}, [{ id: 'a', title: 'A', enclosure: enc }, { id: 'b', title: 'B' }]), [], 'no item has episode tags: a podcast of posts');
  assert.deepEqual(show({}, [{ id: 'a', title: 'A', enclosure: enc, podcast: {} }]), []);
  assert.deepEqual(show({}, []), []);
  assert.deepEqual(feedProblems({ ...GOOD, items: [{ id: 'a', title: 'A', podcast: {} }] }), [], 'no show, no rule');
});

test('too many items is refused before any work, and the limit follows maxItems', () => {
  const many = (n: number): Feed['items'] => Array.from({ length: n }, (_v, i) => ({ id: `i${i}`, title: 'x' }));
  assert.deepEqual(feedProblems({ ...GOOD, items: many(10_000) }), []);
  assert.deepEqual(feedProblems({ ...GOOD, items: many(10_001) }), ['there are far too many items']);
  assert.deepEqual(feedProblems({ ...GOOD, items: many(100) }, { maxItems: 1 }), []);
  assert.deepEqual(feedProblems({ ...GOOD, items: many(101) }, { maxItems: 1 }), ['there are far too many items']);
});

// ================================================================== ordering, limits, serving

test('items are newest first, by update or else publication, stably, and capped', () => {
  const f = (items: Feed['items'], o = {}) => [...writeRss({ ...GOOD, items }, o).matchAll(/<guid[^>]*>([^<]*)</g)].map((m) => m[1]);
  const at = (n: number) => T0 + n * 1000;
  assert.deepEqual(f([{ id: 'a', title: 'A', published: at(1) }, { id: 'b', title: 'B', published: at(3) }, { id: 'c', title: 'C', published: at(2) }]), ['b', 'c', 'a']);
  assert.deepEqual(f([{ id: 'a', title: 'A', published: at(5), updated: at(1) }, { id: 'b', title: 'B', published: at(2) }]), ['b', 'a'], 'the update date outranks the publication date');
  assert.deepEqual(f([{ id: 'a', title: 'A' }, { id: 'b', title: 'B', published: at(1) }, { id: 'c', title: 'C' }]), ['b', 'a', 'c'], 'undated items keep their order, after the dated');
  assert.deepEqual(f([{ id: 'a', title: 'A', published: 0 }, { id: 'b', title: 'B' }]), ['a', 'b'], 'ties keep their order');
  assert.deepEqual(f([{ id: 'x', title: 'A', published: at(1) }, { id: 'y', title: 'B', published: at(1) }, { id: 'z', title: 'C', published: at(1) }]), ['x', 'y', 'z']);
  const items = Array.from({ length: 150 }, (_v, i) => ({ id: `i${i}`, title: 'x', published: at(i) }));
  assert.equal(f(items).length, 100, 'the default is 100');
  assert.equal(f(items)[0], 'i149');
  assert.equal(f(items, { maxItems: 3 }).length, 3);
  assert.equal(f(items, { maxItems: 150 }).length, 150);
  const input = items.slice(0, 3).reverse();
  writeRss({ ...GOOD, items: input });
  assert.deepEqual(input.map((i) => i.id), ['i2', 'i1', 'i0'], 'the caller\'s list is not reordered');
});

test('the newest change is the latest date anywhere, whatever the number of items', () => {
  assert.equal(lastChange({ ...GOOD, items: [] }), undefined);
  assert.equal(lastChange({ ...GOOD, items: [{ id: 'a', title: 'A' }] }), undefined);
  assert.equal(lastChange({ ...GOOD, updated: 5000, items: [] })?.getTime(), 5000);
  assert.equal(lastChange({ ...GOOD, updated: 5000, items: [{ id: 'a', title: 'A', published: 9000 }, { id: 'b', title: 'B', updated: 7000, published: 99_000 }] })?.getTime(), 99_000);
  assert.equal(lastChange({ ...GOOD, updated: 9000, items: [{ id: 'a', title: 'A', published: 7000 }] })?.getTime(), 9000);
  assert.equal(lastChange({ ...GOOD, items: [{ id: 'a', title: 'A', published: 'junk' as never }, { id: 'b', title: 'B', updated: 3000 }] })?.getTime(), 3000, 'an unreadable date is ignored');
  const huge = Array.from({ length: 300_000 }, (_v, i) => ({ id: `i${i}`, title: 'x', published: i }));
  assert.equal(lastChange({ ...GOOD, items: huge })?.getTime(), 299_999, 'a very long list cannot overflow the stack');
});

test('respond: headers, validators and conditional requests, to the second', () => {
  const o = { now: () => T0 + 10_000 };
  const full1 = respond('rss', base(), {}, o);
  assert.deepEqual(Object.keys(full1.headers).sort(), ['Cache-Control', 'Content-Type', 'ETag', 'Last-Modified', 'Vary']);
  assert.equal(full1.headers['Cache-Control'], 'public, max-age=300');
  assert.equal(full1.headers['Vary'], 'Accept-Encoding');
  assert.equal(respond('rss', base(), {}, { ...o, maxAgeSeconds: 0 }).headers['Cache-Control'], 'public, max-age=0');
  assert.equal(respond('rss', base(), {}, { ...o, maxAgeSeconds: 60 }).headers['Cache-Control'], 'public, max-age=60');
  assert.equal(full1.body, writeRss(base()));
  for (const [fmt, ct] of [['rss', 'application/rss+xml; charset=utf-8'], ['atom', 'application/atom+xml; charset=utf-8'], ['json', 'application/feed+json; charset=utf-8']] as const) assert.equal(respond(fmt, base(), {}, o).headers['Content-Type'], ct);
  assert.deepEqual(CONTENT_TYPES, { rss: 'application/rss+xml; charset=utf-8', atom: 'application/atom+xml; charset=utf-8', json: 'application/feed+json; charset=utf-8' });
  const lm = 'Mon, 06 May 2024 12:30:06 GMT';
  assert.equal(full1.headers['Last-Modified'], lm);
  const ims = (v: string) => respond('rss', base(), { headers: { 'if-modified-since': v } }, o).status;
  assert.equal(ims(lm), 304, 'equal to the change: not modified');
  assert.equal(ims('Mon, 06 May 2024 12:30:07 GMT'), 304);
  assert.equal(ims('Mon, 06 May 2024 12:30:05 GMT'), 200, 'a second older than the change');
  assert.equal(ims('Tue, 07 May 2024 00:00:00 GMT'), 304);
  assert.equal(ims(` ${lm} `), 304, 'surrounding space is allowed');
  assert.equal(ims('2024-05-06T12:30:06Z'), 200, 'only the HTTP date form counts');
  assert.equal(ims('Mon, 6 May 2024 12:30:06 GMT'), 200);
  assert.equal(ims('Mon, 06 May 2024 12:30:06 UTC'), 200);
  assert.equal(ims('Mon, 06 May 2024 12:30:06'), 200);
  assert.equal(ims('Mon, 99 May 2024 99:99:99 GMT'), 200, 'the right shape with an impossible date');
  assert.equal(ims(''), 200);
  const inm = (v: string) => respond('rss', base(), { headers: { 'if-none-match': v } }, o).status;
  const tag = full1.headers['ETag']!;
  assert.equal(inm(tag), 304);
  assert.equal(inm(`W/${tag}`), 304);
  assert.equal(inm(` ${tag} `), 304);
  assert.equal(inm(`"x", ${tag}`), 304);
  assert.equal(inm(`"x",${tag},"y"`), 304);
  assert.equal(inm(`W/"x" , W/${tag}`), 304);
  assert.equal(inm('"x"'), 200);
  assert.equal(inm(''), 200);
  assert.equal(inm('*'), 304);
  assert.equal(inm(' * '), 304);
  assert.equal(inm(tag.slice(1, -1)), 200, 'a tag needs its quotes');
  assert.equal(inm(`${tag}x`), 200);
  const not = respond('rss', base(), { headers: { 'if-none-match': tag } }, o);
  assert.equal(not.status, 304);
  assert.deepEqual(Object.keys(not.headers).sort(), ['Cache-Control', 'ETag', 'Last-Modified', 'Vary'], 'a 304 repeats the validators and the cache rules');
  assert.equal(not.body, '');
  const headNot = respond('rss', base(), { method: 'HEAD', headers: { 'if-none-match': tag } }, o);
  assert.deepEqual([headNot.status, headNot.body], [304, '']);
  const head = respond('rss', base(), { method: 'HEAD' }, o);
  assert.deepEqual([head.status, head.body, head.headers['ETag']], [200, '', tag], 'HEAD has the headers of GET and no body');
  assert.equal(respond('rss', base(), { method: 'get' }, o).status, 200);
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const r = respond('rss', base(), { method: m }, o);
    assert.deepEqual([r.status, r.body, r.headers], [405, '', { Allow: 'GET, HEAD' }], m);
  }
  assert.equal(respond('rss', base(), { headers: {} }, o).status, 200);
  assert.equal(respond('rss', base(), { headers: { 'if-none-match': undefined, 'if-modified-since': undefined } }, o).status, 200);
});

test('respond: no dates means no Last-Modified, and the date header is never later than now', () => {
  const undated: Feed = { ...GOOD, items: [{ id: 'a', title: 'A' }] };
  const r = respond('rss', undated, { headers: { 'if-modified-since': 'Mon, 06 May 2024 12:30:06 GMT' } }, { now: () => T0 });
  assert.equal(r.status, 200, 'with nothing to compare, the whole feed is sent');
  assert.equal('Last-Modified' in r.headers, false);
  const future: Feed = { ...GOOD, updated: Date.UTC(2999, 0, 1), items: [] };
  assert.ok(Date.parse(respond('rss', future, {}).headers['Last-Modified']!) <= Date.now(), 'the default clock is the real one');
  assert.equal(respond('rss', future, {}, { now: () => T0 }).headers['Last-Modified'], rfc822(new Date(T0)));
  assert.equal(respond('rss', { ...GOOD, updated: T0 - 1000, items: [] }, {}, { now: () => T0 }).headers['Last-Modified'], rfc822(new Date(T0 - 1000)));
  assert.equal(respond('rss', { ...GOOD, updated: T0 + 1500, items: [] }, { headers: { 'if-modified-since': rfc822(new Date(T0)) } }, { now: () => T0 }).status, 304, 'the held-back date is the one compared');
  assert.equal(respond('rss', { ...GOOD, updated: T0 + 1500, items: [] }, {}, { now: () => T0 + 1500 }).headers['Last-Modified'], rfc822(new Date(T0 + 1500)));
});

test('etags are strong, short, quoted and repeatable', () => {
  assert.equal(etagOf(''), '"47DEQpj8HBSa-_TImW-5JC"');
  assert.match(etagOf('abc'), /^"[A-Za-z0-9_-]{22}"$/);
  assert.notEqual(etagOf('abc'), etagOf('abd'));
  assert.equal(etagOf('abc'), etagOf('abc'));
});

// ================================================================== hostile text, everywhere

test('whatever a feed says, the XML parses and no forbidden character reaches the output', () => {
  let seed = 12345;
  const rnd = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff; return seed % n; };
  const alphabet = ['a', 'b', ' ', '&', '<', '>', '"', "'", ']]>', '<![CDATA[', ']]', '\u0000', '\u0001', '\u0008', '\u000b', '\u001f', '￾', '￿', '\ud800', '\udc00', '\udbff', '\u{1F600}', '\t', '\n', '\r', 'é', '&amp;', '</title>', '--', '<?', '\u0085', ' '];
  const junk = () => Array.from({ length: 1 + rnd(12) }, () => alphabet[rnd(alphabet.length)]).join('');
  const safe = (s: string) => `x${s}x`;
  const BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  for (let n = 0; n < 150; n++) {
    const f: Feed = {
      title: safe(junk()), link: 'https://e.com/', description: safe(junk()), updated: T0, copyright: junk(), generator: junk(), categories: [junk()], language: 'en',
      podcast: { author: junk(), summary: junk(), subtitle: junk(), owner: { name: safe(junk()), email: 'o@e.com' }, categories: [[safe(junk()), safe(junk())]], funding: [{ url: 'https://e.com/f', text: safe(junk()) }] },
      authors: [{ name: safe(junk()) }],
      items: [{ id: safe(junk()), title: safe(junk()), link: 'https://e.com/a', summary: junk(), contentHtml: junk(), contentText: junk(), categories: [junk()], authors: [{ name: safe(junk()), email: 'a@e.com' }], published: T0, enclosure: { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' }, media: { description: junk(), credit: junk() }, podcast: { subtitle: junk(), summary: junk() } }],
    };
    for (const xml of [writeRss(f), writeAtom(f)]) {
      assert.doesNotMatch(xml, BAD, JSON.stringify(f.title));
      const root = parseXml(xml);
      assert.equal(find(root, 'evil').length, 0);
    }
    const json = writeJsonFeed(f);
    assert.doesNotMatch(json, BAD);
    assert.equal(JSON.parse(json).title, xmlSafe(f.title));
  }
});

test('the same hostile title comes back out of the parsed XML unchanged apart from what XML cannot hold', () => {
  const title = 'a&b<c>"d\'e ]]> f\u0000g\u{1F600}\ud800h';
  const want = xmlSafe(title);
  const f: Feed = { ...GOOD, updated: T0, title, items: [{ id: 'a', title, link: 'https://e.com/a', summary: title, contentHtml: title, published: T0 }] };
  const rss = parseXml(writeRss(f));
  assert.equal(find(rss, 'title')[0]!.text, want);
  assert.equal(find(rss, 'description')[1]!.text, want);
  assert.equal(find(rss, 'encoded')[0]?.text ?? find(rss, 'content:encoded')[0]!.text, want);
  const atom = parseXml(writeAtom(f));
  assert.equal(find(atom, 'title')[0]!.text, want);
  assert.equal(find(atom, 'content')[0]!.text, want);
  assert.equal(JSON.parse(writeJsonFeed(f)).title, want);
});

// ================================================================== the corners

test('a high surrogate followed by a non-surrogate leaves nothing lone behind', () => {
  assert.equal(xmlSafe('\ud800'), '');
  assert.equal(xmlSafe('\ud800￿'), '');
  assert.equal(xmlSafe('\ud800\udbff'), '');
  assert.equal(xmlSafe('\ud800퟿'), '퟿');
});

test('a duration given in seconds is trusted as it is (it was checked when the feed was)', () => {
  assert.equal(durationSeconds(400_000), 400_000);
  assert.equal(durationSeconds(Number.POSITIVE_INFINITY), undefined);
});

test('no element is ever written empty or as a blank line when its value is missing', () => {
  const enc = { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' };
  const feeds: Feed[] = [
    { ...GOOD, podcast: {}, items: [{ id: 'a', title: 'A', enclosure: enc, podcast: {} }] },
    { ...GOOD, podcast: { author: undefined, summary: undefined, subtitle: undefined, type: undefined, newFeedUrl: undefined, image: undefined } as never, items: [{ id: 'a', title: 'A', enclosure: enc, podcast: { episodeType: undefined, subtitle: undefined, summary: undefined, image: undefined } as never }] },
    { ...GOOD, items: [{ id: 'a', title: 'A', media: {} }] },
  ];
  for (const f of feeds) {
    for (const xml of [writeRss(f)]) assert.doesNotMatch(xml, /\n\n|\n$\n/, 'no blank line');
    parseXml(writeRss(f));
  }
  assert.doesNotMatch(writeRss(feeds[0]!), /<itunes:(author|subtitle|summary|type|new-feed-url|image|episodeType|duration|explicit|episode|season)/);
});

test('a namespace is declared when any one item needs it, not only when every item does', () => {
  const enc = { url: 'https://e.com/a.mp3', length: 1, type: 'audio/mpeg' };
  const head = (items: Feed['items']) => /<rss[^>]*>/.exec(writeRss({ ...GOOD, items }))![0];
  assert.match(head([{ id: 'a', title: 'A', enclosure: enc, podcast: {} }, { id: 'b', title: 'B', enclosure: enc }]), /xmlns:itunes=/);
  assert.match(head([{ id: 'a', title: 'A', enclosure: enc, podcast: { transcript: { url: 'https://e.com/t', type: 'text/vtt' } } }, { id: 'b', title: 'B', enclosure: enc, podcast: {} }]), /xmlns:podcast=/);
  assert.match(head([{ id: 'a', title: 'A', enclosure: enc, podcast: { chapters: { url: 'https://e.com/t', type: 'application/json' } } }, { id: 'b', title: 'B', enclosure: enc, podcast: {} }]), /xmlns:podcast=/);
  assert.deepEqual(problems({ podcast: {} }, [{ id: 'a', title: 'A', enclosure: enc, podcast: {} }, { id: 'b', title: 'B' }]), ['every podcast episode needs an enclosure with the audio'], 'one episode among plain posts still asks every item for audio');
});

test('conditional requests: a tag is weak only by its prefix, and the date must be exactly an HTTP date', () => {
  const o = { now: () => T0 + 10_000 };
  const tag = respond('rss', base(), {}, o).headers['ETag']!;
  const inner = tag.slice(1, -1);
  assert.equal(respond('rss', base(), { headers: { 'if-none-match': `"W/${inner}"` } }, o).status, 200, '"W/" inside the quotes is part of a different tag');
  assert.equal(respond('rss', base(), { headers: { 'if-none-match': `W/${tag}` } }, o).status, 304);
  const lm = 'Mon, 06 May 2024 12:30:06 GMT';
  const ims = (v: string) => respond('rss', base(), { headers: { 'if-modified-since': v } }, o).status;
  assert.equal(ims(lm), 304);
  assert.equal(ims(`xx ${lm}`), 200, 'something before the date');
  assert.equal(ims(`${lm} xx`), 200, 'something after the date');
  assert.equal(ims(`${lm}x`), 200);
  assert.equal(ims(`Mon ${lm}`), 200);
});
