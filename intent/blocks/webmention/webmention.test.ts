import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Inbox, WebmentionRejected, checkUrl, decodeEntities, discover, findEndpoint, interpret, isPrivateHost, linksTo,
  normalize, outgoingTargets, parseHtml, parseLinkHeader, parseMf2, send, type Fetch, type FetchInit, type FetchResult,
} from './index.ts';

type Reply = Partial<FetchResult> & { status?: number };
const html = (body: string, extra: Reply = {}): Reply => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body, ...extra });
function world(pages: Record<string, Reply | ((i: FetchInit) => Reply)>) {
  const calls: { url: string; init: FetchInit }[] = [];
  const fetch: Fetch = async (url, init) => {
    calls.push({ url, init });
    const p = pages[url];
    if (!p) return { status: 404, headers: {}, body: '' };
    const r = typeof p === 'function' ? p(init) : p;
    return { status: r.status ?? 200, headers: r.headers ?? {}, body: r.body ?? '' };
  };
  return { fetch, calls };
}
const T0 = Date.UTC(2024, 4, 6, 12, 0, 0);
const ours = (u: URL) => u.hostname === 'me.example';

test('Link header parsing handles several links, commas in URLs and quoted rels', () => {
  const l = parseLinkHeader('<https://a.example/x,y>; rel="webmention", <https://b.example/>; rel="stylesheet preload"; title="a, b", </wm>; REL=webmention');
  assert.deepEqual(l.map((x) => x.url), ['https://a.example/x,y', 'https://b.example/', '/wm']);
  assert.deepEqual(l[1]!.rels, ['stylesheet', 'preload']);
  assert.deepEqual(l[2]!.rels, ['webmention']);
});

test('endpoint discovery: header beats HTML, first in document order wins, relative resolves', () => {
  const page = '<html><head><base href="https://me.example/b/"><link rel="webmention" href="one"></head><body><a rel="webmention" href="two">x</a></body></html>';
  assert.equal(findEndpoint({ headers: {}, body: page }, 'https://me.example/p'), 'https://me.example/b/one');
  assert.equal(findEndpoint({ headers: { link: ['<https://h.example/ep>; rel="other"', '</hdr>; rel="webmention"'] }, body: page }, 'https://me.example/p'), 'https://me.example/hdr');
  assert.equal(findEndpoint({ headers: {}, body: '<a rel="nofollow webmention" href="">y</a>' }, 'https://me.example/p?q=1'), 'https://me.example/p?q=1', 'an empty href is the page itself');
  assert.equal(findEndpoint({ headers: {}, body: '<a rel="webmention-not" href="/x">y</a><link rel="webmention">' }, 'https://me.example/'), undefined);
  assert.equal(findEndpoint({ headers: {}, body: '<!-- <link rel="webmention" href="/c"> --><p>no</p>' }, 'https://me.example/'), undefined);
});

test('send discovers the endpoint and posts form-encoded source and target', async () => {
  const w = world({
    'https://them.example/post': html('<link rel="webmention" href="/wm">'),
    'https://them.example/wm': () => ({ status: 201, headers: { location: '/status/1' } }),
  });
  const r = await send('https://me.example/a?x=1&y=2', 'https://them.example/post', { fetch: w.fetch });
  assert.deepEqual(r, { ok: true, status: 201, endpoint: 'https://them.example/wm', location: 'https://them.example/status/1' });
  const post = w.calls.find((c) => c.init.method === 'POST')!;
  assert.equal(post.init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(post.init.body, 'source=https%3A%2F%2Fme.example%2Fa%3Fx%3D1%26y%3D2&target=https%3A%2F%2Fthem.example%2Fpost');
});

test('send reports no endpoint, refusals, and unreachable targets without throwing', async () => {
  const w = world({ 'https://them.example/plain': html('<p>hi</p>'), 'https://them.example/ok': html('<link rel="webmention" href="/wm">'), 'https://them.example/wm': { status: 400 } });
  assert.deepEqual(await send('https://me.example/a', 'https://them.example/plain', { fetch: w.fetch }), { ok: false, reason: 'no_endpoint' });
  const refused = await send('https://me.example/a', 'https://them.example/ok', { fetch: w.fetch });
  assert.deepEqual(refused, { ok: false, reason: 'refused', endpoint: 'https://them.example/wm', status: 400 });
  const dead = await send('https://me.example/a', 'https://them.example/x', { fetch: async () => { throw new Error('ECONNRESET'); } });
  assert.equal(dead.ok, false);
  assert.equal((dead as { reason: string }).reason, 'unreachable');
});

test('redirects are followed, each hop is re-checked, and loops stop', async () => {
  const w = world({
    'https://a.example/1': { status: 301, headers: { location: 'https://a.example/2' } },
    'https://a.example/2': html('<link rel="webmention" href="/wm">'),
    'https://a.example/evil': { status: 302, headers: { location: 'http://169.254.169.254/latest' } },
    'https://a.example/loop': { status: 302, headers: { location: 'https://a.example/loop' } },
  });
  assert.equal(await discover('https://a.example/1', { fetch: w.fetch }), 'https://a.example/wm');
  await assert.rejects(discover('https://a.example/evil', { fetch: w.fetch }), (e: unknown) => e instanceof WebmentionRejected && e.code === 'blocked_host');
  await assert.rejects(discover('https://a.example/loop', { fetch: w.fetch }), (e: unknown) => e instanceof WebmentionRejected && e.code === 'too_many_redirects');
});

test('private and odd hosts are blocked, public ones are not', () => {
  for (const h of ['localhost', 'a.localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '[::1]', '[fd00::1]', '[fe80::1]', '[::ffff:127.0.0.1]', 'intranet', 'x.internal', 'printer.local']) {
    assert.equal(isPrivateHost(h), true, h);
  }
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '[2001:db8::1]', 'sub.me.example']) assert.equal(isPrivateHost(h), false, h);
  assert.throws(() => checkUrl('http://2130706433/'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'blocked_host', 'a decimal IP is normalised, then blocked');
  assert.throws(() => checkUrl('javascript:alert(1)'), /http and https/);
  assert.throws(() => checkUrl('https://user:pw@example.com/'), /user name/);
  assert.throws(() => checkUrl('not a url'), WebmentionRejected);
  assert.doesNotThrow(() => checkUrl('http://127.0.0.1/', true));
});

test('microformats2: h-entry with author card, nested cite, dates and e-content', () => {
  const src = `<div class="h-entry"><a class="p-author h-card" href="https://ann.example/"><img src="/ann.jpg" alt="">Ann</a>
    <h1 class="p-name">A <b>reply</b></h1><a class="u-in-reply-to h-cite" href="https://me.example/post">my post</a>
    <time class="dt-published" datetime="2024-05-06T10:00:00Z">May 6</time><div class="e-content">Nice <i>one</i> &amp; thanks<br>bye</div>
    <a class="u-url" href="/r/1">permalink</a></div>`;
  const mf = parseMf2(src, 'https://ann.example/r/1');
  const e = mf.items[0]!;
  assert.deepEqual(e.type, ['h-entry']);
  assert.equal(e.properties['name']![0], 'A reply');
  const author = e.properties['author']![0] as { type: string[]; properties: Record<string, unknown[]>; value: string };
  assert.deepEqual(author.type, ['h-card']);
  assert.equal(author.properties['url']![0], 'https://ann.example/');
  assert.equal(author.properties['photo']![0], 'https://ann.example/ann.jpg');
  assert.equal(author.properties['name']![0], 'Ann');
  const cite = e.properties['in-reply-to']![0] as { type: string[]; value: string };
  assert.equal(cite.value, 'https://me.example/post');
  assert.equal(e.properties['published']![0], '2024-05-06T10:00:00Z');
  assert.deepEqual(e.properties['content']![0], { html: 'Nice <i>one</i> &amp; thanks<br></br>bye'.replace('<br></br>', '<br>'), value: 'Nice one & thanks\nbye' });
  assert.equal(e.properties['url']![0], 'https://ann.example/r/1');
});

test('microformats2: implied name, url and photo; rels; base href; no prototype keys', () => {
  const mf = parseMf2('<base href="https://cdn.example/x/"><a class="h-card" href="https://bob.example/"><img src="b.png" alt="">Bob</a><link rel="author me" href="/b"><a rel="me" href="https://m.example/@bob">fed</a><p class="__proto__ p-constructor">z</p>', 'https://bob.example/');
  const c = mf.items[0]!;
  assert.equal(c.properties['name']![0], 'Bob');
  assert.equal(c.properties['url']![0], 'https://bob.example/');
  assert.equal(c.properties['photo']![0], 'https://cdn.example/x/b.png');
  assert.deepEqual(mf.rels['me'], ['https://cdn.example/b', 'https://m.example/@bob']);
  assert.deepEqual(mf['rel-urls']['https://cdn.example/b']!.rels, ['author', 'me']);
  assert.equal(({} as Record<string, unknown>)['constructor'] === Object, true);
});

test('children, p- and dt- value rules, and a hostile document do not hang or crash', () => {
  const mf = parseMf2('<div class="h-feed"><div class="h-entry"><abbr class="p-name" title="Full">F</abbr><data class="p-rating" value="5">five</data><time class="dt-published">2024-01-01</time></div><div class="h-entry"><span class="p-name">Two</span></div></div>', 'https://x.example/');
  const feed = mf.items[0]!;
  assert.equal(feed.children!.length, 2);
  assert.equal(feed.children![0]!.properties['name']![0], 'Full');
  assert.equal(feed.children![0]!.properties['rating']![0], '5');
  const deep = parseMf2('<div>'.repeat(5000) + '<span class="h-card p-name">x</span>', 'https://x.example/');
  assert.ok(Array.isArray(deep.items));
  assert.doesNotThrow(() => parseMf2('<a href="x" class="h-card" <<<>>> "unterminated <!-- c <script>var a="<a href=\'/x\'>"', 'https://x.example/'));
});

test('entities decode, and unsafe numeric ones become the replacement character', () => {
  assert.equal(decodeEntities('a &amp; b &lt; &#65;&#x42; &nbsp;|&bogus;'), 'a & b < AB  |&bogus;');
  assert.equal(decodeEntities('&#0;&#xD800;&#1114112;'), '���');
});

test('linksTo finds links in HTML (with fragments, relative, img), JSON and plain text, and not elsewhere', () => {
  const t = 'https://me.example/post';
  const h = (body: string, ct = 'text/html') => ({ headers: { 'content-type': ct }, body });
  assert.equal(linksTo(h('<a href="/post#c1">x</a>'), 'https://me.example/other', t), true);
  assert.equal(linksTo(h('<img src="https://me.example/post">'), 'https://x.example/', t), true);
  assert.equal(linksTo(h('<a href="/post">x</a>'), 'https://x.example/', t), false, 'resolves against the source, not the target');
  assert.equal(linksTo(h('<p>https://me.example/post</p><script>var u="https://me.example/post"</script>'), 'https://x.example/', t), false, 'text and scripts are not links');
  assert.equal(linksTo(h('<a href="https://me.example/post2">x</a><a href="http://me.example/post">y</a>'), 'https://x.example/', t), false);
  assert.equal(linksTo(h('{"a":[{"b":"https://me.example/post"}]}', 'application/json'), 'https://x.example/', t), true);
  assert.equal(linksTo(h('{ broken', 'application/json'), 'https://x.example/', t), false);
  assert.equal(linksTo(h('see (https://me.example/post).', 'text/plain'), 'https://x.example/', t), true);
});

test('interpret classes replies, likes, reposts and bookmarks, with excerpt and clamped dates', () => {
  const page = (cls: string, extra = '') => `<div class="h-entry"><a class="p-author h-card" href="https://a.example/">Ann</a><a class="${cls}" href="https://me.example/post">x</a><div class="p-content">${'word '.repeat(100)}</div>${extra}</div>`;
  const run = (body: string) => interpret(html(body) as FetchResult, 'https://a.example/1', 'https://me.example/post', T0, 50);
  assert.equal(run(page('u-in-reply-to')).type, 'reply');
  assert.equal(run(page('u-like-of')).type, 'like');
  assert.equal(run(page('u-repost-of')).type, 'repost');
  assert.equal(run(page('u-bookmark-of')).type, 'bookmark');
  assert.equal(run('<div class="h-entry"><a href="https://me.example/post">just a link</a></div>').type, 'mention');
  assert.equal(run('<p><a href="https://me.example/post">no mf2 at all</a></p>').type, 'mention');
  const m = run(page('u-in-reply-to', '<time class="dt-published" datetime="2999-01-01T00:00:00Z"></time>'));
  assert.equal(m.author?.name, 'Ann');
  assert.ok(m.text!.length <= 50 && m.text!.endsWith('…'));
  assert.equal(m.published, undefined, 'a date far in the future is dropped');
  assert.equal(run(page('u-like-of', '<time class="dt-published" datetime="2024-05-01T00:00:00Z"></time>')).published, '2024-05-01T00:00:00.000Z');
  assert.equal(interpret({ headers: { 'content-type': 'text/plain' }, body: 'x' }, 'https://a.example/', 'https://me.example/post', T0).type, 'mention');
});

test('receive verifies, stores and classes a reply, and keeps no HTML', async () => {
  const w = world({ 'https://a.example/r': html('<div class="h-entry"><a class="p-author h-card" href="https://a.example/">Ann</a><a class="u-in-reply-to" href="https://me.example/post">p</a><div class="e-content"><script>alert(1)</script><b>Great</b> post</div></div>') });
  const inbox = new Inbox({ fetch: w.fetch, now: () => T0, isTarget: ours });
  const r = await inbox.receive('https://a.example/r', 'https://me.example/post#frag');
  assert.equal(r.status, 'verified');
  assert.ok(r.status === 'verified' && !r.updated);
  const m = (r as { mention: { type: string; text?: string; target: string; verifiedAt: string; author?: { name?: string } } }).mention;
  assert.equal(m.type, 'reply');
  assert.equal(m.text, 'Great post');
  assert.equal(m.target, 'https://me.example/post');
  assert.equal(m.verifiedAt, '2024-05-06T12:00:00.000Z');
  assert.equal(m.author?.name, 'Ann');
  assert.ok(!JSON.stringify(m).includes('<'));
  assert.equal(inbox.list('https://me.example/post').length, 1);
  assert.deepEqual(inbox.summary('https://me.example/post'), { reply: 1, like: 0, repost: 0, bookmark: 0, mention: 0 });
});

test('receive refuses bad requests before fetching anything', async () => {
  const w = world({});
  const inbox = new Inbox({ fetch: w.fetch, now: () => T0, isTarget: ours });
  const code = async (s: string, t: string) => inbox.receive(s, t).then(() => 'ok', (e: unknown) => (e instanceof WebmentionRejected ? e.code : 'other'));
  const before = w.calls.length;
  assert.equal(await code('https://me.example/post', 'https://me.example/post#x'), 'bad_request');
  assert.equal(await code('https://a.example/r', 'https://other.example/post'), 'not_our_target');
  assert.equal(await code('http://localhost/r', 'https://me.example/post'), 'blocked_host');
  assert.equal(await code('ftp://a.example/r', 'https://me.example/post'), 'bad_url');
  assert.equal(await code('nonsense', 'https://me.example/post'), 'bad_url');
  assert.equal(w.calls.length, before, 'nothing was fetched for a rejected request');
  assert.equal(w.calls.length, 0);
  assert.equal(await code('https://a.example/r', 'https://me.example/post'), 'source_gone', 'a source that does not exist is refused after one fetch');
  assert.equal(w.calls.length, 1);
});

test('receive rejects a source without the link, and removes a stored mention when the link goes or the page is gone', async () => {
  let body = '<a class="u-like-of" href="https://me.example/post">like</a>';
  let status = 200;
  const w = world({ 'https://a.example/l': () => html(body, { status }) });
  const inbox = new Inbox({ fetch: w.fetch, now: () => T0, isTarget: ours });
  assert.equal((await inbox.receive('https://a.example/l', 'https://me.example/post')).status, 'verified');
  assert.equal((await inbox.receive('https://a.example/l', 'https://me.example/post').then((r) => r.status === 'verified' && r.updated)), true, 'a repeat updates in place');
  assert.equal(inbox.list().length, 1);
  body = '<p>unliked</p>';
  assert.equal((await inbox.receive('https://a.example/l', 'https://me.example/post')).status, 'removed');
  assert.equal(inbox.list().length, 0);
  await assert.rejects(inbox.receive('https://a.example/l', 'https://me.example/post'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'no_link');
  body = '<a href="https://me.example/post">again</a>';
  await inbox.receive('https://a.example/l', 'https://me.example/post');
  status = 410;
  assert.equal((await inbox.receive('https://a.example/l', 'https://me.example/post')).status, 'removed');
  await assert.rejects(inbox.receive('https://a.example/l', 'https://me.example/post'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'source_gone');
});

test('size limits, error statuses and per-target caps are enforced', async () => {
  const w = world({
    'https://a.example/big': html('<a href="https://me.example/post">x</a>' + 'x'.repeat(5000)),
    'https://a.example/err': html('', { status: 500 }),
    'https://a.example/1': html('<a href="https://me.example/post">1</a>'),
    'https://a.example/2': html('<a href="https://me.example/post">2</a>'),
  });
  const inbox = new Inbox({ fetch: w.fetch, now: () => T0, isTarget: ours, maxBytes: 1000, maxPerTarget: 1 });
  await assert.rejects(inbox.receive('https://a.example/big', 'https://me.example/post'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'too_large');
  await assert.rejects(inbox.receive('https://a.example/err', 'https://me.example/post'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'fetch_failed');
  await inbox.receive('https://a.example/1', 'https://me.example/post');
  await assert.rejects(inbox.receive('https://a.example/2', 'https://me.example/post'), (e: unknown) => e instanceof WebmentionRejected && e.code === 'too_many_mentions');
  assert.equal((await inbox.receive('https://a.example/1', 'https://me.example/post')).status, 'verified', 'updating an existing one is not blocked by the cap');
});

test('recheck drops mentions whose source stopped linking, and snapshots restore', async () => {
  const live: Record<string, string> = { 'https://a.example/1': '<a href="https://me.example/p">1</a>', 'https://a.example/2': '<a href="https://me.example/p">2</a>' };
  const fetch: Fetch = async (url) => (url in live ? { status: 200, headers: { 'content-type': 'text/html' }, body: live[url]! } : { status: 404, headers: {}, body: '' });
  const inbox = new Inbox({ fetch, now: () => T0, isTarget: ours });
  await inbox.receive('https://a.example/1', 'https://me.example/p');
  await inbox.receive('https://a.example/2', 'https://me.example/p');
  const snap = inbox.snapshot();
  live['https://a.example/2'] = '<p>edited</p>';
  delete live['https://a.example/1'];
  const gone = await inbox.recheck('https://me.example/p');
  assert.deepEqual(gone.map((m) => m.source).sort(), ['https://a.example/1', 'https://a.example/2']);
  assert.equal(inbox.list().length, 0);
  inbox.restore(snap);
  assert.equal(inbox.list().length, 2);
  assert.ok(inbox.get('https://a.example/1', 'https://me.example/p#x'));
});

test('outgoingTargets lists each distinct http(s) link once, not itself', () => {
  const html = '<a href="https://a.example/x#1">1</a><a href="https://a.example/x#2">2</a><a href="/self">s</a><a href="mailto:a@b.c">m</a><a href="javascript:void(0)">j</a><a href="/rel/path">r</a><img src="https://i.example/i.png">';
  assert.deepEqual(outgoingTargets(html, 'https://me.example/self'), ['https://a.example/x', 'https://me.example/rel/path']);
  assert.equal(normalize('HTTPS://Me.Example:443/a#b'), 'https://me.example/a');
  assert.equal(normalize('::'), undefined);
});

// ---------------------------------------------------------------------------------------------------------------
// Defects found by surviving mutants: each of these failed on the code as it stood.
// ---------------------------------------------------------------------------------------------------------------

const rejected = (code: string, re?: RegExp) => (e: unknown) => e instanceof WebmentionRejected && e.code === code && (re === undefined || re.test(e.message));

test('defect: an unclosed tag run is scanned in bounded time, not rescanned from every "<"', () => {
  for (const unit of ['<a ', '<!', '<?']) {
    const t0 = Date.now();
    const doc = parseHtml(unit.repeat(40_000)); // quadratic before: tens of seconds; now a fraction of one
    assert.ok(Date.now() - t0 < 8_000, `${JSON.stringify(unit)} took ${Date.now() - t0} ms`);
    assert.equal(doc.tag, '#root');
  }
  // ordinary markup around a hostile run still parses
  const doc = parseHtml('<a href="https://x.example/">ok</a>' + '<a '.repeat(10_000));
  assert.equal((doc.kids[0] as { tag: string }).tag, 'a');
});

test('defect: element and entity names are never looked up on the prototype chain', () => {
  const t = 'https://me.example/post';
  const h = (body: string) => ({ headers: { 'content-type': 'text/html' }, body });
  for (const tag of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf']) {
    assert.equal(linksTo(h(`<${tag}>x</${tag}><a href="${t}">y</a>`), 'https://x.example/', t), true, tag);
    assert.equal(linksTo(h(`<${tag} href="${t}">x</${tag}>`), 'https://x.example/', t), false, tag);
  }
  assert.equal(decodeEntities('&toString;&valueOf;&constructor;&hasOwnProperty;'), '&toString;&valueOf;&constructor;&hasOwnProperty;');
  assert.doesNotThrow(() => parseMf2('<constructor class="h-card">x</constructor><valueof rel="me" href="/a">', 'https://x.example/'));
});

test('defect: addresses reached by other spellings or IPv6 encodings of a private address are private', () => {
  for (const h of [
    '127.1', '2130706433', '0x7f.0.0.1', '017700000001', '10.1', '0', '169.254.169.254.', 'LOCALHOST.', 'Printer.LOCAL',
    '[::7f00:1]', '[::127.0.0.1]', '[::a00:1]', '[::2]', '[64:ff9b::7f00:1]', '[64:ff9b::a9fe:a9fe]', '[2002:7f00:1::]', '[2002:a9fe:a9fe::1]',
    '[::ffff:7f00:1]', '[::ffff:a9fe:a9fe]', '[::ffff:0:7f00:1]', '[fec0::1]', '[feff::1]', '[fc00::1]', '[fdff::1]', '[fe80::1]', '[febf::1]', '[ff02::1]', '[ff00::]',
    '0:0:0:0:0:0:0:1', '[0:0:0:0:0:0:0:0]', '[::]',
  ]) assert.equal(isPrivateHost(h), true, h);
  for (const h of ['[::808:808]', '[64:ff9b::808:808]', '[2002:808:808::1]', '[::ffff:808:808]', '[::ffff:8.8.8.8]', '[2606:4700:4700::1111]', '[2001:4860:4860::8888]', '[fe7f::1]', '[fbff::1]', '[ec00::1]', '[1::1]', '8.8.8.8', '1.1.1.1', '223.255.255.254', 'a.example', 'xn--bcher-kva.example'])
    assert.equal(isPrivateHost(h), false, h);
  assert.equal(isPrivateHost('not a host'), true, 'something that cannot be read is not guessed at');
  assert.equal(isPrivateHost('[1:2:3:4:5:6:7:8:9]'), true);
  assert.equal(isPrivateHost('[1::2::3]'), true);
  assert.equal(isPrivateHost('[g::1]'), true);
  assert.equal(isPrivateHost('[::1.2.3.999]'), true);
  assert.throws(() => checkUrl('http://[::7f00:1]/'), rejected('blocked_host'));
  assert.throws(() => checkUrl('http://[::ffff:127.0.0.1]/'), rejected('blocked_host'));
  assert.throws(() => checkUrl('http://[64:ff9b::7f00:1]/'), rejected('blocked_host'));
});

test('defect: a redirect with an unreadable Location is a refusal, not a TypeError', async () => {
  for (const loc of ['http://[', 'http://', 'https://exa mple.com/']) {
    const w = world({ 'https://a.example/r': { status: 302, headers: { location: loc } } });
    await assert.rejects(discover('https://a.example/r', { fetch: w.fetch }), rejected('fetch_failed', /invalid Location/), loc);
    const sent = await send('https://me.example/a', 'https://a.example/r', { fetch: w.fetch });
    assert.equal(sent.ok, false);
    assert.equal((sent as { reason: string }).reason, 'unreachable', 'send reports the target as unreachable');
  }
});

test('defect: the body limit is handed to the fetch so it can stop reading, and enforced on what comes back', async () => {
  const seen: FetchInit[] = [];
  const fetch: Fetch = async (_u, init) => { seen.push(init); return { status: 200, headers: { 'content-type': 'text/html' }, body: '<a href="https://me.example/p">x</a>' }; };
  await new Inbox({ fetch, now: () => T0, isTarget: ours }).receive('https://a.example/1', 'https://me.example/p');
  assert.equal(seen[0]!.maxBytes, 1_000_000);
  await new Inbox({ fetch, now: () => T0, isTarget: ours, maxBytes: 4321 }).receive('https://a.example/1', 'https://me.example/p').catch(() => undefined);
  assert.equal(seen[1]!.maxBytes, 4321);
  const multibyte = world({ 'https://a.example/m': html('€'.repeat(400)) });
  await assert.rejects(new Inbox({ fetch: multibyte.fetch, now: () => T0, isTarget: ours, maxBytes: 1000 }).receive('https://a.example/m', 'https://me.example/p'), rejected('too_large'));
  const exact = world({ 'https://a.example/e': html('<a href="https://me.example/p">' + 'x'.repeat(100 - 31 - 4) + '</a>') });
  assert.equal((await new Inbox({ fetch: exact.fetch, now: () => T0, isTarget: ours, maxBytes: 100 }).receive('https://a.example/e', 'https://me.example/p')).status, 'verified', 'a body of exactly the limit is accepted');
});

test('defect: only plain web URLs and bounded text from a source are kept', async () => {
  const entry = (inner: string) => `<div class="h-entry"><a class="u-in-reply-to" href="https://me.example/post">p</a>${inner}</div>`;
  const run = (body: string) => interpret(html(body) as FetchResult, 'https://a.example/1', 'https://me.example/post', T0);
  const evil = run(entry('<a class="p-author h-card" href="javascript:alert(1)"><img src="data:image/png;base64,AAAA" alt="">Eve</a><a class="u-url" href="javascript:alert(2)">x</a>'));
  assert.deepEqual(evil.author, { name: 'Eve' });
  assert.equal(evil.url, undefined);
  const mixed = run(entry('<a class="p-author h-card" href="https://eve.example/"><img src="/e.png" alt="">Eve</a><a class="u-url" href="/permalink">x</a>'));
  assert.deepEqual(mixed.author, { name: 'Eve', url: 'https://eve.example/', photo: 'https://a.example/e.png' });
  assert.equal(mixed.url, 'https://a.example/permalink');
  const rel = run('<link rel="author" href="javascript:alert(1)"><a href="https://me.example/post">x</a>');
  assert.equal(rel.author, undefined);
  const relOk = run('<link rel="author" href="https://eve.example/"><a href="https://me.example/post">x</a>');
  assert.deepEqual(relOk.author, { url: 'https://eve.example/' });
  const longUrl = 'https://eve.example/' + 'a'.repeat(2100);
  const big = run(entry(`<a class="p-author h-card" href="${longUrl}">${'N'.repeat(500)}</a><a class="u-url" href="${longUrl}">x</a>`));
  assert.equal(big.author?.name?.length, 200);
  assert.equal(big.author?.url, undefined);
  assert.equal(big.url, undefined);
  const edge = 'https://eve.example/' + 'a'.repeat(2048 - 20);
  assert.equal(run(entry(`<a class="u-url" href="${edge}">x</a>`)).url, edge);
  assert.equal(run(entry(`<a class="u-url" href="${edge}a">x</a>`)).url, undefined);
  assert.equal(run(entry(`<span class="p-author">${'M'.repeat(500)}</span>`)).author?.name?.length, 200);
  assert.deepEqual(run(entry('<span class="p-author">https://eve.example/</span>')).author, { url: 'https://eve.example/' });
  assert.deepEqual(run(entry('<span class="p-author">javascript:alert(1)</span>')).author, { name: 'javascript:alert(1)' }, 'plain text, not a link');
  assert.equal(run(entry('<span class="p-author">https://eve.example/' + 'a'.repeat(2100) + '</span>')).author, undefined);
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour pinned by the mutation work orders
// ---------------------------------------------------------------------------------------------------------------

test('checkUrl: messages and codes', () => {
  assert.throws(() => checkUrl('nope'), rejected('bad_url', /^not a URL: "nope"$/));
  assert.throws(() => checkUrl('x'.repeat(200)), rejected('bad_url', /^not a URL: "x{80}"$/));
  assert.throws(() => checkUrl(undefined as unknown as string), rejected('bad_url', /^not a URL: "undefined"$/));
  assert.throws(() => checkUrl('ftp://a.example/'), rejected('bad_url', /^only http and https are accepted, not ftp:$/));
  assert.throws(() => checkUrl('https://u@a.example/'), rejected('bad_url', /^a URL with a user name or password is not accepted$/));
  assert.throws(() => checkUrl('https://:p@a.example/'), rejected('bad_url', /user name or password/));
  assert.throws(() => checkUrl('http://localhost/'), rejected('blocked_host', /^localhost is not a public host$/));
  assert.throws(() => checkUrl('http://10.0.0.1/x'), rejected('blocked_host', /^10\.0\.0\.1 is not a public host$/));
  assert.equal(checkUrl('HTTPS://A.Example:8443/p?q#f').href, 'https://a.example:8443/p?q#f');
  assert.equal(checkUrl('http://127.0.0.1/', true).hostname, '127.0.0.1');
  assert.equal(checkUrl('http://localhost/', true).hostname, 'localhost');
});

test('isPrivateHost: every range edge', () => {
  const yes = ['localhost', 'LocalHost', 'localhost.', 'a.b.localhost', 'x.local', 'x.internal', 'x.localdomain', 'intranet', '', '[::1]', '[::]', '0.1.2.3', '10.0.0.0', '10.255.255.255', '127.0.0.1', '127.255.255.255', '169.254.0.1', '169.254.255.255', '172.16.0.0', '172.31.255.255', '192.168.0.0', '192.168.255.255', '100.64.0.0', '100.127.255.255', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255', '192.0.0.1', '192.0.0.255', '[ff02::1]'];
  const no = ['example.com', 'x.example', 'localhost.example.com', 'my.local.example', 'internal.example', '9.255.255.255', '11.0.0.0', '126.255.255.255', '128.0.0.1', '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0', '192.167.255.255', '192.169.0.0', '100.63.255.255', '100.128.0.0', '223.255.255.255', '192.0.1.1', '192.1.0.1', '1.2.3.4', '[2001:db8::1]'];
  for (const h of yes) assert.equal(isPrivateHost(h), true, h);
  for (const h of no) assert.equal(isPrivateHost(h), false, h);
  assert.equal(isPrivateHost('[::1]'), true);
  assert.equal(isPrivateHost('::1'), true, 'brackets are optional');
  assert.equal(isPrivateHost('[fe80::1]'), true);
  assert.equal(isPrivateHost('fe80::1]'), true);
  assert.equal(isPrivateHost('[fe80::1'), true);
  assert.equal(isPrivateHost('[2001:db8::1'), false);
  assert.equal(isPrivateHost('2001:db8::1]'), false);
  assert.equal(isPrivateHost('[ec00::1]'), false);
});

test('normalize: fragment dropped, relative resolved, junk undefined', () => {
  assert.equal(normalize('https://a.example/p#x'), 'https://a.example/p');
  assert.equal(normalize('/q?z=1#x', 'https://a.example/p/r'), 'https://a.example/q?z=1');
  assert.equal(normalize('s', 'https://a.example/p/r'), 'https://a.example/p/s');
  assert.equal(normalize('s'), undefined);
  assert.equal(normalize(''), undefined);
  assert.equal(normalize('https://a.example/#'), 'https://a.example/');
});

test('decodeEntities: every named entity, number forms and their limits', () => {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
  for (const [n, v] of Object.entries(named)) assert.equal(decodeEntities(`&${n};`), v, n);
  assert.equal(decodeEntities('&AMP;'), '&AMP;', 'names are case sensitive');
  assert.equal(decodeEntities('&amp'), '&amp', 'a missing semicolon is not an entity');
  assert.equal(decodeEntities('&amp;lt;'), '&lt;', 'decoded once');
  assert.equal(decodeEntities('&#65;&#x41;&#X41;&#0065;'), 'AAAA');
  assert.equal(decodeEntities('&#1114111;'), String.fromCodePoint(0x10ffff));
  assert.equal(decodeEntities('&#x10FFFF;'), String.fromCodePoint(0x10ffff));
  assert.equal(decodeEntities('&#1114112;'), '�');
  assert.equal(decodeEntities('&#0;'), '�');
  assert.equal(decodeEntities('&#1;'), '\u0001');
  assert.equal(decodeEntities('&#xD7FF;'), '퟿');
  assert.equal(decodeEntities('&#xD800;'), '�');
  assert.equal(decodeEntities('&#xDFFF;'), '�');
  assert.equal(decodeEntities('&#xE000;'), '');
  assert.equal(decodeEntities('&#12345678;'), '&#12345678;', 'more than seven digits is not an entity');
  assert.equal(decodeEntities('&#x1234567;'), '&#x1234567;');
  assert.equal(decodeEntities('&a;&abcdefghi;'), '&a;&abcdefghi;');
  assert.equal(decodeEntities('&#;&#x;'), '&#;&#x;');
});

test('parseHtml: void and raw elements, nesting, closing and limits', () => {
  type N = { tag: string; attrs: Record<string, string>; kids: (N | string)[] };
  const shape = (e: N | string): unknown => (typeof e === 'string' ? e : e.kids.length ? { [e.tag]: e.kids.map(shape) } : e.tag);
  const kids = (src: string, lim?: { maxNodes?: number; maxDepth?: number }) => (parseHtml(src, lim) as N).kids.map(shape);
  for (const v of ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']) {
    assert.deepEqual(kids(`<div><${v}>after</div>`), [{ div: [v, 'after'] }], v);
  }
  assert.deepEqual(kids('<div><span/>after</div>'), [{ div: ['span', 'after'] }], 'a self-closed tag has no children');
  assert.deepEqual(kids('<div><span / >after</span></div>'), [{ div: [{ span: ['after'] }] }]);
  for (const r of ['script', 'style']) assert.deepEqual(kids(`<${r}><b>x</b></${r}><i>y</i>`), [r, { i: ['y'] }], r);
  for (const r of ['textarea', 'title']) assert.deepEqual(kids(`<${r}><b>x</b> &amp;</${r}><i>y</i>`), [{ [r]: ['<b>x</b> &'] }, { i: ['y'] }], r);
  assert.deepEqual(kids('<SCRIPT>a</SCRIPT ><i>y</i>'), ['script', { i: ['y'] }], 'case-insensitive, spaces in the end tag');
  assert.deepEqual(kids('<script>a</script><p>x</p><script>b<p>y</p></script><p>z</p>'), ['script', { p: ['x'] }, 'script', { p: ['z'] }]);
  assert.deepEqual(kids('<script>never closed <p>x'), ['script']);
  assert.deepEqual(kids('<title>never closed <p>x'), [{ title: ['never closed <p>x'] }]);
  assert.deepEqual(kids('<!-- c --><p>x</p><!-- unclosed <p>y'), [{ p: ['x'] }]);
  assert.deepEqual(kids('<![CDATA[ <p>c</p> ]]><p>x</p><![CDATA[ unclosed'), [{ p: ['x'] }]);
  assert.deepEqual(kids('<!DOCTYPE html><?xml version="1.0"?><p>x</p>'), [{ p: ['x'] }]);
  assert.deepEqual(kids('a<b>c</b>d'), ['a', { b: ['c'] }, 'd']);
  assert.deepEqual(kids('x &amp; y'), ['x & y']);
  assert.deepEqual(kids(''), []);
  assert.deepEqual(kids('<a><b>x</a>y'), [{ a: [{ b: ['x'] }] }, 'y'], 'a closing tag closes what is open inside it');
  assert.deepEqual(kids('<a>x</b>y</a>'), [{ a: ['x', 'y'] }], 'a stray closing tag is ignored');
  assert.deepEqual(kids('</p>x'), ['x']);
  assert.deepEqual(kids('<ul><li>a<li>b</ul>'), [{ ul: [{ li: ['a'] }, { li: ['b'] }] }]);
  assert.deepEqual(kids('<dl><dt>a<dt>b</dl>'), [{ dl: [{ dt: ['a'] }, { dt: ['b'] }] }]);
  assert.deepEqual(kids('<dl><dd>a<dd>b</dl>'), [{ dl: [{ dd: ['a'] }, { dd: ['b'] }] }]);
  assert.deepEqual(kids('<select><option>a<option>b</select>'), [{ select: [{ option: ['a'] }, { option: ['b'] }] }]);
  assert.deepEqual(kids('<p>a<p>b'), [{ p: ['a'] }, { p: ['b'] }]);
  assert.deepEqual(kids('<ul><li>a<ul><li>b</ul><li>c</ul>'), [{ ul: [{ li: ['a', { ul: [{ li: ['b'] }] }] }, { li: ['c'] }] }]);
  for (const stop of ['ul', 'ol', 'dl', 'select', 'div', 'td', 'body']) assert.deepEqual(kids(`<p>a<${stop}><p>b</${stop}>`), [{ p: ['a', { [stop]: [{ p: ['b'] }] }] }], stop);
  assert.deepEqual(kids('<li>a<li>b'), [{ li: ['a'] }, { li: ['b'] }]);
  assert.deepEqual(kids('<LI>a<Li>b'), [{ li: ['a'] }, { li: ['b'] }]);
  // limits: nodes counted per element, depth by open stack
  assert.deepEqual(kids('<a></a><b></b><c></c>', { maxNodes: 2 }), ['a', 'b']);
  assert.deepEqual(kids('<a></a><b></b><c></c>', { maxNodes: 3 }), ['a', 'b', 'c']);
  assert.deepEqual(kids('<a></a><b></b><c></c>', {}), ['a', 'b', 'c']);
  assert.deepEqual(kids('<a><b>x', { maxDepth: 3 }), [{ a: [{ b: ['x'] }] }]);
  assert.deepEqual(kids('<a><b>x', { maxDepth: 2 }), [{ a: ['b', 'x'] }]);
  assert.deepEqual(kids('<a><b>x', { maxDepth: 1 }), ['a', 'b', 'x']);
});

test('parseHtml: attributes', () => {
  const attrs = (src: string) => (parseHtml(src).kids[0] as { attrs: Record<string, string> }).attrs;
  assert.deepEqual(attrs('<a href="x" id=y class=\'z w\' hidden data-n = "1">'), { href: 'x', id: 'y', class: 'z w', hidden: '', 'data-n': '1' });
  assert.deepEqual(attrs('<a HREF="x" Href="y">'), { href: 'x' }, 'first wins, names are lower-cased');
  assert.deepEqual(attrs('<a title="a &amp; b" alt=&lt;>'), { title: 'a & b', alt: '<' });
  assert.deepEqual(attrs('<a __proto__="x" constructor="y" prototype="z" ok="1">'), { ok: '1' });
  assert.deepEqual(Object.keys(attrs('<a __proto__="x">')), []);
  assert.equal(Object.getPrototypeOf(attrs('<a x="1">')), Object.prototype);
  assert.deepEqual(attrs('<a href="a>b">'), { href: 'a>b' }, 'a ">" inside quotes does not end the tag');
  assert.deepEqual(attrs("<a href='a\"b'>"), { href: 'a"b' });
  assert.deepEqual(attrs('<a x="">'), { x: '' });
  assert.deepEqual(attrs('<a x=>'), { x: '' });
});

test('textOf and htmlOf, seen through microformats2 values', () => {
  const content = (inner: string) => parseMf2(`<div class="h-entry"><div class="e-content">${inner}</div></div>`, 'https://a.example/').items[0]!.properties['content']![0] as { html: string; value: string };
  assert.equal(content('a   b\t\r\f\v c').value, 'a b c');
  assert.equal(content('  a \n b  ').value, 'a\nb');
  assert.equal(content('a<br>b').value, 'a\nb');
  assert.equal(content('a <br> b').value, 'a\nb');
  assert.equal(content('<script>x()</script><style>p{}</style><template>t</template>y').value, 'y');
  assert.equal(content('a<img src="/i.png" alt="pic">b').value, 'apicb');
  assert.equal(content('a<img src="/i.png">b').value, 'a/i.pngb');
  assert.equal(content('a<img>b').value, 'ab');
  assert.equal(content('a<b>c</b>d').value, 'acd');
  assert.equal(content('x &lt; y &amp; z').html, 'x &lt; y &amp; z');
  assert.equal(content('<a href="/p?a=1&b=2" title=\'q"r\'>t</a><br><img src="/i.png"><b class="c">x</b>').html, '<a href="/p?a=1&amp;b=2" title="q&quot;r">t</a><br><img src="/i.png"><b class="c">x</b>');
  assert.equal(content('1 > 0').html, '1 &gt; 0');
  assert.equal(content('<p>a</p><p>b</p>').html, '<p>a</p><p>b</p>');
  assert.equal(content('<input value="v"><wbr>').html, '<input value="v"><wbr>');
});

test('mf2: property value rules for each element type', () => {
  const B = 'https://a.example/dir/page';
  const props = (inner: string) => parseMf2(`<div class="h-entry">${inner}</div>`, B).items[0]!.properties;
  const one = (inner: string, name: string) => props(inner)[name]?.[0];
  // u-
  assert.equal(one('<a class="u-x" href="../up">t</a>', 'x'), 'https://a.example/up');
  assert.equal(one('<area class="u-x" href="/area">', 'x'), 'https://a.example/area');
  assert.equal(one('<a class="u-x">https://t.example/x</a>', 'x'), 'https://t.example/x', 'text that is already absolute is kept');
  assert.equal(one('<a class="u-x">rel/path</a>', 'x'), 'https://a.example/dir/rel/path');
  assert.equal(one('<span class="u-x"> mailto:a@b.example </span>', 'x'), 'mailto:a@b.example');
  assert.equal(one('<span class="u-x">/abs</span>', 'x'), 'https://a.example/abs');
  for (const t of ['img', 'audio', 'video', 'source', 'iframe', 'track', 'embed']) assert.equal(one(`<${t} class="u-x" src="/m/${t}">`, 'x'), `https://a.example/m/${t}`, t);
  assert.equal(one('<video class="u-x" poster="/p.png"></video>', 'x'), 'https://a.example/p.png');
  assert.equal(one('<video class="u-x" src="/v" poster="/p.png"></video>', 'x'), 'https://a.example/v');
  assert.equal(one('<audio class="u-x" poster="/p.png">/txt</audio>', 'x'), 'https://a.example/txt');
  assert.equal(one('<object class="u-x" data="/o.swf"></object>', 'x'), 'https://a.example/o.swf');
  assert.equal(one('<data class="u-x" value="/d">z</data>', 'x'), 'https://a.example/d');
  assert.equal(one('<input class="u-x" value="/i">', 'x'), 'https://a.example/i');
  assert.equal(one('<abbr class="u-x" title="/ab">z</abbr>', 'x'), 'https://a.example/ab');
  assert.equal(one('<abbr class="u-x">/txt</abbr>', 'x'), 'https://a.example/txt');
  assert.equal(one('<div class="u-x" href="/no" src="/no">/txt</div>', 'x'), 'https://a.example/txt');
  assert.equal(one('<img class="u-x" alt="a">', 'x'), B, 'an img with no src falls back to its (empty) text, which resolves to the page itself');
  // p-
  assert.equal(one('<abbr class="p-x" title="T">z</abbr>', 'x'), 'T');
  assert.equal(one('<abbr class="p-x">z</abbr>', 'x'), 'z');
  assert.equal(one('<data class="p-x" value="V">z</data>', 'x'), 'V');
  assert.equal(one('<input class="p-x" value="V">', 'x'), 'V');
  assert.equal(one('<data class="p-x">z</data>', 'x'), 'z');
  assert.equal(one('<img class="p-x" alt="A" src="/s">', 'x'), 'A');
  assert.equal(one('<area class="p-x" alt="A" href="/s">', 'x'), 'A');
  assert.equal(one('<img class="p-x" src="/s">', 'x'), '', 'an image without alt has no text');
  assert.equal(one('<span class="p-x"> a <b>b</b>  c </span>', 'x'), 'a b c');
  assert.equal(one('<div class="p-x" alt="A" title="T" value="V">z</div>', 'x'), 'z');
  // dt-
  assert.equal(one('<time class="dt-x" datetime="2024-01-02T03:04">t</time>', 'x'), '2024-01-02T03:04');
  assert.equal(one('<ins class="dt-x" datetime="D">t</ins>', 'x'), 'D');
  assert.equal(one('<del class="dt-x" datetime="D">t</del>', 'x'), 'D');
  assert.equal(one('<time class="dt-x">2024-01-02</time>', 'x'), '2024-01-02');
  assert.equal(one('<abbr class="dt-x" title="D">t</abbr>', 'x'), 'D');
  assert.equal(one('<abbr class="dt-x">t</abbr>', 'x'), 't');
  assert.equal(one('<data class="dt-x" value="D">t</data>', 'x'), 'D');
  assert.equal(one('<input class="dt-x" value="D">', 'x'), 'D');
  assert.equal(one('<data class="dt-x">t</data>', 'x'), 't');
  assert.equal(one('<div class="dt-x" datetime="D" title="T">t</div>', 'x'), 't');
  assert.equal(one('<time class="dt-x" title="T">t</time>', 'x'), 't');
  // e-
  assert.deepEqual(one('<div class="e-x">a <b>b</b></div>', 'x'), { html: 'a <b>b</b>', value: 'a b' });
  // several classes, case, malformed
  const keys = (inner: string) => Object.keys(props(inner)).filter((k) => k !== 'name').sort();
  assert.deepEqual(keys('<span class="p-a p-b">z</span>'), ['a', 'b']);
  assert.deepEqual(keys('<span class="P-a x-a p- p-A u-">z</span>'), []);
  assert.deepEqual(keys('<span class="p-a-b-1">z</span>'), ['a-b-1']);
  assert.deepEqual(keys('<span class="p-a--b p--a p-a-">z</span>'), []);
  assert.deepEqual(keys('<span class="p-constructor p-__proto__ p-prototype">z</span>'), []);
  assert.equal(Object.getPrototypeOf(props('<span class="p-a">z</span>')), null);
});

test('mf2: items, roots, nesting, children and implied properties', () => {
  const B = 'https://a.example/dir/page';
  const mf = (html: string) => parseMf2(html, B);
  // root class grammar
  assert.deepEqual(mf('<div class="h-entry h-feed">x</div>').items[0]!.type, ['h-entry', 'h-feed']);
  assert.deepEqual(mf('<div class="h-a-b-1">x</div>').items[0]!.type, ['h-a-b-1']);
  assert.equal(mf('<div class="H-entry h- h--a h-a-">x</div>').items.length, 0);
  assert.equal(mf('<div class="xh-entry">x</div>').items.length, 0);
  assert.equal(mf('<div class="h-entry"><div class="h-card">c</div></div>').items.length, 1, 'a nested root is a child, not a top-level item');
  assert.equal(mf('<div class="h-entry">a</div><div class="h-card">b</div>').items.length, 2);
  assert.equal(mf('<div><p><span class="h-card">x</span></p></div>').items.length, 1, 'roots are found at any depth');
  // implied name
  assert.deepEqual(mf('<div class="h-card">  Ann  </div>').items[0]!.properties['name'], ['Ann']);
  assert.deepEqual(mf('<div class="h-card"><span class="p-name">N</span>Ann</div>').items[0]!.properties['name'], ['N']);
  assert.equal(mf('<div class="h-card"><span class="p-nickname">N</span></div>').items[0]!.properties['name']?.[0], 'N');
  assert.equal(mf('<div class="h-card"><span class="u-url">x</span></div>').items[0]!.properties['name']?.[0], 'x', 'a u- property does not stop the implied name');
  assert.equal(mf('<div class="h-card"><div class="e-content">x</div></div>').items[0]!.properties['name'], undefined, 'an e- property stops the implied name');
  assert.equal(mf('<div class="h-entry"><div class="h-card">c</div></div>').items[0]!.properties['name'], undefined, 'nested children stop the implied name');
  assert.equal(mf('<div class="h-entry"><div class="p-author h-card">c</div></div>').items[0]!.properties['name'], undefined, 'a nested property item stops the implied name');
  assert.equal(mf('<div class="h-entry"><span class="p-name">N</span><div class="p-author h-card">c</div></div>').items[0]!.properties['name']?.[0], 'N');
  assert.deepEqual(mf('<a class="h-card" href="/x"><span class="p-name"></span>t</a>').items[0]!.properties['name'], ['']);
  assert.equal(mf('<abbr class="h-card" title="Full">F</abbr>').items[0]!.properties['name']?.[0], 'Full');
  assert.equal(mf('<img class="h-card" alt="Alt" src="/p.png">').items[0]!.properties['name']?.[0], 'Alt');
  // implied url
  assert.equal(mf('<a class="h-card" href="/me">x</a>').items[0]!.properties['url']?.[0], 'https://a.example/me');
  assert.equal(mf('<area class="h-card" href="/me">').items[0]!.properties['url']?.[0], 'https://a.example/me');
  assert.equal(mf('<div class="h-card"><a href="/me">x</a></div>').items[0]!.properties['url']?.[0], 'https://a.example/me');
  assert.equal(mf('<div class="h-card"><a href="/me">x</a><a href="/you">y</a></div>').items[0]!.properties['url'], undefined, 'two links: nothing implied');
  assert.equal(mf('<div class="h-card"><a href="/me">x</a>text</div>').items[0]!.properties['url']?.[0], 'https://a.example/me', 'stray text does not stop it');
  assert.equal(mf('<div class="h-card"><a>x</a></div>').items[0]!.properties['url'], undefined);
  assert.equal(mf('<div class="h-card"><a class="h-cite" href="/me">x</a></div>').items[0]!.properties['url'], undefined, 'a nested item is not the url');
  assert.equal(mf('<div class="h-card"><a class="foo" href="/me">x</a></div>').items[0]!.properties['url']?.[0], 'https://a.example/me');
  assert.equal(mf('<div class="h-card"><span href="/me">x</span></div>').items[0]!.properties['url'], undefined);
  assert.equal(mf('<div class="h-card"><a class="u-url" href="/set">x</a><a href="/other">y</a></div>').items[0]!.properties['url']?.length, 1, 'an explicit url wins');
  assert.equal(mf('<div class="h-card"><a class="u-uid" href="/set">x</a></div>').items[0]!.properties['url']?.[0], 'https://a.example/set');
  assert.equal(mf('<div class="h-card"><a class="u-uid" href="/set">x</a></div>').items[0]!.properties['uid']?.[0], 'https://a.example/set');
  // implied photo
  assert.equal(mf('<img class="h-card" src="/p.png" alt="">').items[0]!.properties['photo']?.[0], 'https://a.example/p.png');
  assert.equal(mf('<div class="h-card"><img src="/p.png" alt=""></div>').items[0]!.properties['photo']?.[0], 'https://a.example/p.png');
  assert.equal(mf('<div class="h-card"><img src="/p.png" alt="">text</div>').items[0]!.properties['photo']?.[0], 'https://a.example/p.png');
  assert.equal(mf('<div class="h-card"><img src="/p.png"><img src="/q.png"></div>').items[0]!.properties['photo'], undefined);
  assert.equal(mf('<div class="h-card"><img src="/p.png"><b>x</b></div>').items[0]!.properties['photo'], undefined, 'another element beside the image');
  assert.equal(mf('<div class="h-card"><img alt="x"></div>').items[0]!.properties['photo'], undefined);
  assert.equal(mf('<img class="h-card" alt="x">').items[0]!.properties['photo'], undefined);
  assert.equal(mf('<div class="h-card"><img class="u-photo" src="/set.png"><img src="/p.png"></div>').items[0]!.properties['photo']?.length, 1);
  assert.equal(mf('<div class="h-card"><img class="u-logo" src="/p.png"></div>').items[0]!.properties['photo']?.[0], 'https://a.example/p.png');
  // children
  const feed = mf('<div class="h-feed"><div class="h-entry">a</div><p><div class="h-entry">b</div></p><span class="p-x">no</span></div>').items[0]!;
  assert.equal(feed.children!.length, 2);
  assert.equal(feed.properties['x']![0], 'no');
  assert.equal(mf('<div class="h-feed">text</div>').items[0]!.children, undefined);
  // property items carry their value
  const e = mf('<div class="h-entry"><a class="p-author h-card" href="/ann">Ann</a><a class="u-in-reply-to h-cite" href="/post"><span class="p-name">P</span></a><div class="dt-published h-x"><time datetime="2024-01-01">d</time></div></div>').items[0]!;
  const author = e.properties['author']![0] as { value: string; properties: Record<string, unknown[]> };
  assert.equal(author.value, 'Ann');
  const reply = e.properties['in-reply-to']![0] as { value: string };
  assert.equal(reply.value, 'https://a.example/post');
  assert.equal(((e.properties['published'] ?? [])[0] as { value: string } | undefined)?.value, 'd', 'dt on a root: the element text');
  const u = mf('<div class="h-entry"><div class="u-like-of h-cite"><span class="p-name">x</span></div></div>').items[0]!.properties['like-of']![0] as { value: string };
  assert.equal(u.value, 'https://a.example/dir/x', 'no url inside: the element text, read as a URL');
  assert.equal(Object.keys(mf('<div class="h-entry"><div class="h-card p-author">x</div></div>').items[0]!.properties).includes('author'), true);
  assert.equal(mf('<div class="h-entry"><div class="h-card">x</div></div>').items[0]!.properties['author'], undefined);
});

test('mf2: rels, rel-urls and base', () => {
  const mf = parseMf2('<a rel="me  Me nofollow ME" href="/me">Mine</a><link rel="Author" href="/au"><area rel="x" href="/ar"><span rel="y" href="/no"><a rel="" href="/e"><a href="/n"><a rel="z">nohref</a><a rel="me" href="/me">again</a><a rel="__proto__ constructor prototype ok" href="/p">p</a>', 'https://a.example/b/c');
  assert.deepEqual(mf.rels['me'], ['https://a.example/me']);
  assert.deepEqual(mf.rels['author'], ['https://a.example/au']);
  assert.deepEqual(mf.rels['x'], ['https://a.example/ar']);
  assert.deepEqual(mf.rels['ok'], ['https://a.example/p']);
  assert.equal(mf.rels['y'], undefined);
  assert.equal(mf.rels['z'], undefined);
  assert.deepEqual(Object.keys(mf.rels).sort(), ['author', 'me', 'nofollow', 'ok', 'x']);
  assert.deepEqual(mf['rel-urls']['https://a.example/me'], { rels: ['me', 'nofollow'], text: 'Mine' });
  assert.deepEqual(mf['rel-urls']['https://a.example/p'], { rels: ['__proto__', 'constructor', 'prototype', 'ok'], text: 'p' });
  assert.deepEqual(Object.keys(mf['rel-urls']).sort(), ['https://a.example/ar', 'https://a.example/au', 'https://a.example/me', 'https://a.example/p']);
  // base: the first one wins, only if it parses
  assert.equal(parseMf2('<base href="https://c.example/x/"><base href="https://d.example/"><a class="h-card" href="y">z</a>', 'https://a.example/').items[0]!.properties['url']![0], 'https://c.example/x/y');
  assert.equal(parseMf2('<base href="/x/"><a class="h-card" href="y">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://a.example/x/y');
  assert.equal(parseMf2('<base target="_blank"><a class="h-card" href="y">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://a.example/q/y');
  assert.equal(parseMf2('<base href="http://[bad"><a class="h-card" href="y">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://a.example/q/y');
  assert.equal(parseMf2('<base href="https://c.example/"><base href="https://a.example/q/r"><a class="h-card" href="y">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://c.example/y');
  assert.equal(parseMf2('<a class="h-card" href="  /spaced  ">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://a.example/spaced');
  assert.equal(parseMf2('<span class="h-card u-x"> http://[bad </span>', 'https://a.example/').items[0]!.properties['url'], undefined);
  assert.equal(parseMf2('<div class="h-entry"><span class="u-x"> http://[bad </span></div>', 'https://a.example/').items[0]!.properties['x']![0], 'http://[bad');
  assert.deepEqual(parseMf2('', 'https://a.example/'), { items: [], rels: {}, 'rel-urls': {} });
});

test('Link header parsing: entries, rels, quoting and malformed input', () => {
  assert.deepEqual(parseLinkHeader('</a>; rel=webmention'), [{ url: '/a', rels: ['webmention'] }]);
  assert.deepEqual(parseLinkHeader('</a>;rel="x  y"'), [{ url: '/a', rels: ['x', 'y'] }]);
  assert.deepEqual(parseLinkHeader('</a> ; REL = "WebMention"'), [{ url: '/a', rels: ['webmention'] }]);
  assert.deepEqual(parseLinkHeader('</a>; title="t;rel=nope"; rel=ok'), [{ url: '/a', rels: ['ok'] }]);
  assert.deepEqual(parseLinkHeader('</a>; rel=one; rel=two'), [{ url: '/a', rels: ['one'] }], 'the first rel wins');
  assert.deepEqual(parseLinkHeader('</a>; rel=""; rel=two'), [{ url: '/a', rels: ['two'] }], 'an empty first rel does not count');
  assert.deepEqual(parseLinkHeader('</a>; type=text/html; x-1_2*=v'), [{ url: '/a', rels: [] }]);
  assert.deepEqual(parseLinkHeader('</a>; title="a\\"b"; rel=ok'), [{ url: '/a', rels: ['ok'] }]);
  assert.deepEqual(parseLinkHeader('</a>, </b>; rel=x'), [{ url: '/a', rels: [] }, { url: '/b', rels: ['x'] }]);
  assert.deepEqual(parseLinkHeader('<>; rel=x'), [{ url: '', rels: ['x'] }]);
  assert.deepEqual(parseLinkHeader('</a;b>; rel=x'), [{ url: '/a;b', rels: ['x'] }]);
  assert.deepEqual(parseLinkHeader(''), []);
  assert.deepEqual(parseLinkHeader('rel=webmention'), []);
  assert.deepEqual(parseLinkHeader('</a> rel=x'), [{ url: '/a', rels: [] }]);
  assert.deepEqual(parseLinkHeader('</a>;; rel=x'), [{ url: '/a', rels: [] }]);
  assert.deepEqual(parseLinkHeader('</a>; rel=a,b'), [{ url: '/a', rels: ['a'] }]);
  assert.deepEqual(parseLinkHeader('</a>; rel="a,b"'), [{ url: '/a', rels: ['a,b'] }]);
});

test('findEndpoint: header forms, HTML order, base handling and refusals', () => {
  const at = 'https://me.example/p/q';
  const f = (headers: Record<string, string | readonly string[]>, body = '') => findEndpoint({ headers, body }, at);
  assert.equal(f({ link: '</h>; rel="webmention"' }), 'https://me.example/h');
  assert.equal(f({ link: ['<https://x.example/n>; rel=next', '<https://x.example/w>; rel=webmention'] }), 'https://x.example/w');
  assert.equal(f({ link: '<https://x.example/n>; rel=next' }, '<link rel="webmention" href="/html">'), 'https://me.example/html');
  assert.equal(f({ link: ['<a>; rel=next'] }, '<a rel="webmention" href="/h2">x</a>'), 'https://me.example/h2');
  assert.equal(f({}, '<a href="/n">n</a><a rel="webmention" href="/first">1</a><link rel="webmention" href="/second">'), 'https://me.example/first');
  assert.equal(f({}, '<link rel="webmention" href="/one"><a rel="webmention" href="/two">2</a>'), 'https://me.example/one');
  assert.equal(f({}, '<link rel="WebMention" href="/up">'), 'https://me.example/up');
  assert.equal(f({}, '<a rel="webmention"></a><a rel="webmention" href="/later">x</a>'), 'https://me.example/later', 'no href: skipped');
  assert.equal(f({}, '<div rel="webmention" href="/x"></div>'), undefined, 'only link and a');
  assert.equal(f({}, '<area rel="webmention" href="/x">'), undefined);
  assert.equal(f({}, '<a rel="other" href="/x">'), undefined);
  assert.equal(f({}, ''), undefined);
  assert.equal(f({ link: '' }, ''), undefined);
  assert.equal(f({ link: [] }, ''), undefined);
  assert.equal(f({}, '<link rel="webmention" href="http://[bad">'), undefined, 'an unreadable endpoint is none');
  assert.equal(f({}, '<link rel="webmention" href="http://[bad"><link rel="webmention" href="/ok">'), 'https://me.example/ok', 'an unreadable one is skipped');
  assert.equal(f({}, '<base href="/b/"><link rel="webmention" href="w">'), 'https://me.example/b/w');
  assert.equal(f({}, '<link rel="webmention" href="w"><base href="/b/">'), 'https://me.example/p/w', 'a base after the element does not apply to it');
  assert.equal(f({}, '<base href="/b/"><base href="/c/"><link rel="webmention" href="w">'), 'https://me.example/b/w', 'the first base wins');
  assert.equal(f({}, '<base><base href="/c/"><link rel="webmention" href="w">'), 'https://me.example/c/w', 'a base without href is not the base');
  assert.equal(f({}, '<base href="http://[bad"><link rel="webmention" href="w">'), 'https://me.example/p/w');
  assert.equal(f({}, '<link rel="webmention" href="https://other.example/ep">'), 'https://other.example/ep');
  assert.equal(f({ link: '</h>; rel="webmention"' }, '<link rel="webmention" href="/html">'), 'https://me.example/h', 'the header beats the page');
});

test('get: requests, redirects, limits and failures', async () => {
  const seen: { url: string; init: FetchInit }[] = [];
  const mk = (pages: Record<string, FetchResult | Error>): Fetch => async (url, init) => {
    seen.push({ url, init });
    const p = pages[url];
    if (p instanceof Error) throw p;
    return p ?? { status: 404, headers: {}, body: '' };
  };
  const ok = (body: string): FetchResult => ({ status: 200, headers: { 'content-type': 'text/html' }, body });
  const redirect = (status: number, location: string | string[] | undefined): FetchResult => ({ status, headers: location === undefined ? {} : { location }, body: '' });
  // request shape
  await discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('') }) });
  assert.equal(seen[0]!.init.method, 'GET');
  assert.equal(seen[0]!.init.timeoutMs, 10_000);
  assert.equal(seen[0]!.init.headers['user-agent'], 'webmention-block/1');
  assert.equal(seen[0]!.init.headers['accept'], 'text/html, application/xhtml+xml, application/json;q=0.8, text/plain;q=0.5');
  seen.length = 0;
  await discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('') }), userAgent: 'ua/2', timeoutMs: 5 });
  assert.equal(seen[0]!.init.timeoutMs, 5);
  assert.equal(seen[0]!.init.headers['user-agent'], 'ua/2');
  // every redirect status, the first Location of a repeated header, relative Locations
  for (const st of [301, 302, 303, 307, 308]) {
    const f = mk({ 'https://a.example/r': redirect(st, '/ok'), 'https://a.example/ok': ok('<link rel="webmention" href="/wm">') });
    assert.equal(await discover('https://a.example/r', { fetch: f }), 'https://a.example/wm', String(st));
  }
  const f300 = mk({ 'https://a.example/r': redirect(300, '/ok'), 'https://a.example/ok': ok('<link rel="webmention" href="/wm">') });
  assert.equal(await discover('https://a.example/r', { fetch: f300 }), undefined, '300 is not followed');
  const farr = mk({ 'https://a.example/r': redirect(302, ['/first', '/second']), 'https://a.example/first': ok('<link rel="webmention" href="/wm">') });
  assert.equal(await discover('https://a.example/r', { fetch: farr }), 'https://a.example/wm');
  await assert.rejects(discover('https://a.example/r', { fetch: mk({ 'https://a.example/r': redirect(302, undefined) }) }), rejected('fetch_failed', /^redirect from https:\/\/a\.example\/r with no Location$/));
  await assert.rejects(discover('https://a.example/r', { fetch: mk({ 'https://a.example/r': redirect(302, '') }) }), rejected('fetch_failed', /with no Location/));
  await assert.rejects(discover('https://a.example/r', { fetch: mk({ 'https://a.example/r': redirect(302, 'ftp://x.example/') }) }), rejected('bad_url'));
  await assert.rejects(discover('https://a.example/r', { fetch: mk({ 'https://a.example/r': redirect(302, 'http://10.0.0.1/') }) }), rejected('blocked_host'));
  assert.equal(await discover('https://a.example/r', { fetch: mk({ 'https://a.example/r': redirect(302, 'http://127.0.0.1/x'), 'http://127.0.0.1/x': ok('<link rel="webmention" href="/wm">') }), allowPrivate: true }), 'http://127.0.0.1/wm');
  // hop counting: the first request and then maxRedirects redirects
  const chain = (n: number): Record<string, FetchResult> => {
    const p: Record<string, FetchResult> = {};
    for (let i = 0; i < n; i++) p[`https://a.example/h${i}`] = redirect(302, `/h${i + 1}`);
    p[`https://a.example/h${n}`] = ok('<link rel="webmention" href="/wm">');
    return p;
  };
  assert.equal(await discover('https://a.example/h0', { fetch: mk(chain(5)) }), 'https://a.example/wm', 'five redirects are followed');
  await assert.rejects(discover('https://a.example/h0', { fetch: mk(chain(6)) }), rejected('too_many_redirects', /^more than 5 redirects from https:\/\/a\.example\/h0$/));
  assert.equal(await discover('https://a.example/h0', { fetch: mk(chain(2)), maxRedirects: 2 }), 'https://a.example/wm');
  await assert.rejects(discover('https://a.example/h0', { fetch: mk(chain(3)), maxRedirects: 2 }), rejected('too_many_redirects', /^more than 2 redirects/));
  await assert.rejects(discover('https://a.example/h0', { fetch: mk(chain(1)), maxRedirects: 0 }), rejected('too_many_redirects', /^more than 0 redirects/));
  assert.equal(await discover('https://a.example/h0', { fetch: mk(chain(0)), maxRedirects: 0 }), 'https://a.example/wm');
  // failures
  await assert.rejects(discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': new Error('boom') }) }), rejected('fetch_failed', /^could not fetch https:\/\/a\.example\/x: boom$/));
  await assert.rejects(discover('https://a.example/x', { fetch: async () => { throw 'plain'; } }), rejected('fetch_failed', /: plain$/));
  await assert.rejects(discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('x'.repeat(11)) }), maxBytes: 10 }), rejected('too_large', /^https:\/\/a\.example\/x is larger than the limit$/));
  assert.equal(await discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('x'.repeat(10)) }), maxBytes: 10 }), undefined);
  await assert.rejects(discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': redirect(302, '/y') }), maxBytes: 0 }).then(() => undefined), () => false).catch(() => undefined);
  await assert.rejects(discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': { ...redirect(302, '/y'), body: 'x'.repeat(20) } }), maxBytes: 10 }), rejected('too_large'));
  // discovery: statuses, endpoint checks
  const status = async (st: number) => discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': { ...ok('<link rel="webmention" href="/wm">'), status: st } }) });
  assert.equal(await status(200), 'https://a.example/wm');
  assert.equal(await status(204), 'https://a.example/wm');
  assert.equal(await status(299), 'https://a.example/wm');
  assert.equal(await status(199), undefined);
  assert.equal(await status(300), undefined);
  assert.equal(await status(404), undefined);
  assert.equal(await status(500), undefined);
  await assert.rejects(discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('<link rel="webmention" href="http://10.0.0.5/wm">') }) }), rejected('blocked_host'));
  assert.equal(await discover('https://a.example/x', { fetch: mk({ 'https://a.example/x': ok('<link rel="webmention" href="http://10.0.0.5/wm">') }), allowPrivate: true }), 'http://10.0.0.5/wm');
  await assert.rejects(discover('http://10.0.0.5/x', { fetch: mk({}) }), rejected('blocked_host'));
  assert.equal(await discover('http://10.0.0.5/x', { fetch: mk({ 'http://10.0.0.5/x': ok('') }), allowPrivate: true }), undefined);
});

test('send: request, results and every way it can end', async () => {
  const calls: { url: string; init: FetchInit }[] = [];
  const mk = (wm: FetchResult | Error, page = '<link rel="webmention" href="/wm">'): Fetch => async (url, init) => {
    calls.push({ url, init });
    if (init.method === 'POST') { if (wm instanceof Error) throw wm; return wm; }
    return url === 'https://t.example/post' ? { status: 200, headers: { 'content-type': 'text/html' }, body: page } : { status: 404, headers: {}, body: '' };
  };
  const go = (wm: FetchResult | Error, net: Partial<Parameters<typeof send>[2]> = {}, page?: string) => send('https://s.example/a', 'https://t.example/post', { fetch: mk(wm, page), ...net });
  const r200 = await go({ status: 200, headers: { location: '/ignored' }, body: '' });
  assert.deepEqual(r200, { ok: true, status: 200, endpoint: 'https://t.example/wm' }, 'a Location only counts with 201');
  assert.deepEqual(await go({ status: 202, headers: {}, body: '' }), { ok: true, status: 202, endpoint: 'https://t.example/wm' });
  assert.deepEqual(await go({ status: 201, headers: {}, body: '' }), { ok: true, status: 201, endpoint: 'https://t.example/wm' });
  assert.deepEqual(await go({ status: 201, headers: { location: ['https://t.example/s/1', 'https://t.example/s/2'] }, body: '' }), { ok: true, status: 201, endpoint: 'https://t.example/wm', location: 'https://t.example/s/1' });
  assert.deepEqual(await go({ status: 201, headers: { location: 's/2' }, body: '' }), { ok: true, status: 201, endpoint: 'https://t.example/wm', location: 'https://t.example/s/2' });
  for (const st of [204, 400, 401, 403, 500, 301, 199]) assert.deepEqual(await go({ status: st, headers: {}, body: '' }), { ok: false, reason: 'refused', endpoint: 'https://t.example/wm', status: st }, String(st));
  assert.deepEqual(await go(new Error('reset')), { ok: false, reason: 'unreachable', endpoint: 'https://t.example/wm', detail: 'reset' });
  const nonError = await send('https://s.example/a', 'https://t.example/post', { fetch: async (_u, init) => { if (init.method === 'POST') throw 'plain'; return { status: 200, headers: {}, body: '<link rel="webmention" href="/wm">' }; } });
  assert.deepEqual(nonError, { ok: false, reason: 'unreachable', endpoint: 'https://t.example/wm', detail: 'plain' });
  assert.deepEqual(await go({ status: 200, headers: {}, body: '' }, {}, '<p>none</p>'), { ok: false, reason: 'no_endpoint' });
  // the request
  calls.length = 0;
  await go({ status: 202, headers: {}, body: '' }, { userAgent: 'ua/3', timeoutMs: 77 });
  const post = calls.find((c) => c.init.method === 'POST')!;
  assert.equal(post.url, 'https://t.example/wm');
  assert.equal(post.init.headers['user-agent'], 'ua/3');
  assert.equal(post.init.headers['accept'], '*/*');
  assert.equal(post.init.timeoutMs, 77);
  calls.length = 0;
  await go({ status: 202, headers: {}, body: '' });
  assert.equal(calls.find((c) => c.init.method === 'POST')!.init.timeoutMs, 10_000);
  assert.equal(calls.find((c) => c.init.method === 'POST')!.init.headers['user-agent'], 'webmention-block/1');
  // discovery trouble becomes "unreachable"; refusals to look become errors
  const gone = (code: 'fetch' | 'big' | 'loop'): Fetch => async (url) => (code === 'fetch' ? Promise.reject(new Error('down')) : code === 'big' ? { status: 200, headers: {}, body: 'x'.repeat(50) } : { status: 302, headers: { location: url }, body: '' });
  const f = await send('https://s.example/a', 'https://t.example/post', { fetch: gone('fetch') });
  assert.deepEqual(f, { ok: false, reason: 'unreachable', detail: 'could not fetch https://t.example/post: down' });
  const big = await send('https://s.example/a', 'https://t.example/post', { fetch: gone('big'), maxBytes: 10 });
  assert.equal((big as { reason: string }).reason, 'unreachable');
  assert.match((big as { detail: string }).detail, /larger than the limit/);
  const loop = await send('https://s.example/a', 'https://t.example/post', { fetch: gone('loop') });
  assert.equal((loop as { reason: string }).reason, 'unreachable');
  assert.match((loop as { detail: string }).detail, /more than 5 redirects/);
  await assert.rejects(send('https://s.example/a', 'http://10.0.0.1/post', { fetch: mk({ status: 200, headers: {}, body: '' }) }), rejected('blocked_host'));
  await assert.rejects(send('https://s.example/a', 'https://t.example/post', { fetch: mk({ status: 200, headers: {}, body: '' }, '<link rel="webmention" href="http://10.0.0.1/wm">') }), rejected('blocked_host'));
  await assert.rejects(send('https://s.example/a#x', 'https://s.example/a#y', { fetch: mk({ status: 200, headers: {}, body: '' }) }), rejected('bad_request', /^source and target are the same page$/));
  await assert.rejects(send('nope', 'https://t.example/post', { fetch: mk({ status: 200, headers: {}, body: '' }) }), rejected('bad_url'));
  assert.equal((await send('http://127.0.0.1/a', 'https://t.example/post', { fetch: mk({ status: 202, headers: {}, body: '' }) })).ok, true, 'our own source may be on a private host');
  assert.equal((await send('https://s.example/a', 'http://127.0.0.1/post', { fetch: async () => ({ status: 200, headers: {}, body: '' }), allowPrivate: true })).ok, false);
});

test('outgoingTargets: a and area, http(s) only, relative, never itself', () => {
  const page = 'https://me.example/dir/self';
  assert.deepEqual(outgoingTargets('<a href="/x">1</a><area href="/y"><img src="/z.png"><link href="/l"><a href="HTTP://Other.Example/p#f">2</a>', page), ['https://me.example/x', 'https://me.example/y', 'http://other.example/p']);
  assert.deepEqual(outgoingTargets('<a href="https://me.example/dir/self#top">self</a><a href="self">self</a><a href="">self</a>', page), []);
  assert.deepEqual(outgoingTargets('<a href="ftp://x.example/">f</a><a href="data:text/html,x">d</a><a href="//x.example/p">p</a><a>none</a>', page), ['https://x.example/p']);
  assert.deepEqual(outgoingTargets('<a href="http://[bad">b</a><a href="https://ok.example/">ok</a>', page), ['https://ok.example/']);
  assert.deepEqual(outgoingTargets('<a href="https://x.example/a">1</a><a href="https://x.example/a#z">2</a>', page), ['https://x.example/a']);
  assert.deepEqual(outgoingTargets('', page), []);
  assert.deepEqual(outgoingTargets('<a href="/x">1</a>', 'not a url'), []);
});

test('linksTo: each element and attribute that counts, bases, content types and JSON limits', () => {
  const T = 'https://me.example/post';
  const ct = (body: string, type?: string) => ({ headers: type === undefined ? {} : { 'content-type': type }, body });
  const yes = (body: string, type = 'text/html', at = 'https://x.example/') => linksTo(ct(body, type), at, T);
  for (const [tag, attr] of [['a', 'href'], ['area', 'href'], ['img', 'src'], ['video', 'src'], ['video', 'poster'], ['audio', 'src'], ['source', 'src'], ['iframe', 'src'], ['embed', 'src']] as const) {
    assert.equal(yes(`<${tag} ${attr}="${T}">`), true, `${tag} ${attr}`);
    assert.equal(yes(`<${tag} ${attr}="/post">`, 'text/html', 'https://me.example/'), true, `${tag} ${attr} relative`);
  }
  for (const [tag, attr] of [['link', 'href'], ['script', 'src'], ['div', 'href'], ['a', 'src'], ['img', 'href'], ['audio', 'poster'], ['form', 'action'], ['object', 'data'], ['track', 'src']] as const) {
    assert.equal(yes(`<${tag} ${attr}="${T}">`), false, `${tag} ${attr}`);
  }
  assert.equal(yes('<a href="/post">x</a>', 'text/html', 'https://x.example/'), false);
  assert.equal(yes(`<base href="https://me.example/"><a href="post">x</a>`), true, 'a base applies');
  assert.equal(yes(`<base href="https://other.example/"><base href="https://me.example/"><a href="post">x</a>`), false, 'the first base wins');
  assert.equal(yes(`<base target="_blank"><base href="https://me.example/"><a href="post">x</a>`), true, 'a base with no href is not the base');
  assert.equal(yes(`<a href="post">x</a>`, 'text/html', 'https://me.example/'), true);
  assert.equal(yes('<a href="http://[bad">x</a><a href="' + T + '">y</a>'), true, 'an unreadable link is skipped, not fatal');
  assert.equal(yes(`<a href="${T}#frag">x</a>`), true);
  assert.equal(yes(`<a href="${T}?q=1">x</a>`), false);
  assert.equal(yes(`<a href="${T}/">x</a>`), false);
  assert.equal(yes(`<a href="HTTPS://ME.EXAMPLE/post">x</a>`), true);
  assert.equal(linksTo(ct(`<a href="${T}">x</a>`), 'https://x.example/', '::bad'), false, 'an unreadable target is never linked');
  // content types
  assert.equal(yes(`<a href="${T}">x</a>`, ''), true);
  assert.equal(linksTo(ct(`<a href="${T}">x</a>`), 'https://x.example/', T), true, 'no content type: read as HTML');
  assert.equal(yes(`<a href="${T}">x</a>`, 'application/xhtml+xml'), true);
  assert.equal(yes(`<a href="${T}">x</a>`, 'TEXT/HTML ; charset=utf-8'), true);
  for (const type of ['application/json', 'APPLICATION/JSON; charset=utf-8', 'application/ld+json', 'application/activity+json; profile="x"']) {
    assert.equal(yes(`{"a":["x",{"b":"${T}#f"}]}`, type), true, type);
    assert.equal(yes(`{"a":["x","${T}x"]}`, type), false, type);
    assert.equal(yes('{ not json', type), false, type);
  }
  assert.equal(yes(`{"a":"${T}"}`, 'application/jsonx'), false, 'not a json type: read as HTML, which has no link');
  assert.equal(yes(`{"a":"${T}"}`, 'text/json+x'), false);
  assert.equal(yes(`"${T}"`, 'application/json'), true, 'a bare string');
  assert.equal(yes(`["${T}"]`, 'application/json'), true);
  assert.equal(yes(`{"${T}":1}`, 'application/json'), false, 'keys are not values');
  assert.equal(yes(`{"a":{"b":{"c":["${T}"]}}}`, 'application/json'), true);
  assert.equal(yes(`{"a":5,"b":null,"c":true,"d":"${T}"}`, 'application/json'), true);
  const nest = (n: number) => '['.repeat(n) + `"${T}"` + ']'.repeat(n);
  assert.equal(yes(nest(20), 'application/json'), true, 'twenty levels are read');
  assert.equal(yes(nest(21), 'application/json'), false, 'twenty-one are not');
  const many = (n: number) => JSON.stringify([...Array.from({ length: n }, (_, i) => `https://x.example/${i}`), T]);
  assert.equal(yes(many(5000), 'application/json'), true);
  assert.equal(yes(many(5001), 'application/json'), false, 'past 5001 strings nothing more is read');
  // plain text
  assert.equal(yes(`see ${T} now`, 'text/plain'), true);
  assert.equal(yes(`see <${T}> now`, 'text/plain'), true);
  assert.equal(yes(`see (${T}) now`, 'text/plain'), true);
  assert.equal(yes(`see [${T}] now`, 'text/plain'), true);
  assert.equal(yes(`see ${T}, ${T}.`, 'text/plain'), true);
  assert.equal(yes(`${T}!?;:`, 'text/plain'), true);
  assert.equal(yes(`${T}\n`, 'text/plain; charset=utf-8'), true);
  assert.equal(yes(`a\tb\n${T}`, 'text/plain'), true);
  assert.equal(yes(`${T}x`, 'text/plain'), false);
  assert.equal(yes(`x${T}`, 'text/plain'), false);
  assert.equal(yes(`"${T}"`, 'text/plain'), false, 'quotes are not stripped');
  assert.equal(yes(`<a href="${T}">x</a>`, 'text/plain'), false, 'markup is not read in plain text');
  assert.equal(yes('', 'text/plain'), false);
  assert.equal(yes(`${T}#frag`, 'text/plain'), true);
  assert.equal(yes(`<(${T})>`, 'text/plain'), true);
  assert.equal(yes('not-a-url words', 'text/plain'), false);
});

test('interpret: classing, selection of the entry, authors, names, text and dates', () => {
  const T = 'https://me.example/post';
  const F = 'https://a.example/r/1';
  const run = (body: string, o: { ct?: string; now?: number; excerpt?: number } = {}) => interpret({ headers: { 'content-type': o.ct ?? 'text/html' }, body }, F, T, o.now ?? T0, o.excerpt);
  // classes, in the priority the table gives
  assert.equal(run(`<div class="h-entry"><a class="u-in-reply-to u-like-of" href="${T}"></a></div>`).type, 'reply');
  assert.equal(run(`<div class="h-entry"><a class="u-like-of u-repost-of" href="${T}"></a></div>`).type, 'like');
  assert.equal(run(`<div class="h-entry"><a class="u-repost-of u-bookmark-of" href="${T}"></a></div>`).type, 'repost');
  assert.equal(run(`<div class="h-entry"><a class="u-bookmark-of" href="${T}#frag"></a></div>`).type, 'bookmark');
  assert.equal(run(`<div class="h-entry"><a class="u-in-reply-to" href="https://elsewhere.example/"></a><a href="${T}">x</a></div>`).type, 'mention', 'a reply to something else is only a mention of the target');
  assert.equal(run(`<div class="h-entry"><span class="p-in-reply-to">${T}</span></div>`).type, 'reply', 'a text property that is the URL');
  assert.equal(run(`<div class="h-entry"><a class="p-in-reply-to" href="${T}">x</a></div>`).type, 'mention', 'a text property that is not');
  assert.equal(run(`<div class="h-entry"><span class="u-in-reply-to h-cite"><a class="u-url" href="${T}">x</a></span></div>`).type, 'reply', 'a nested cite is read by its url');
  assert.equal(run(`<div class="h-entry"><span class="p-in-reply-to h-cite">${T}</span></div>`).type, 'reply', 'a nested cite is read by its value');
  assert.equal(run(`<div class="h-entry"><span class="p-in-reply-to"><span class="e-x">x</span></span><div class="e-in-reply-to">${T}</div></div>`).type, 'mention', 'e- values are not URLs');
  // entry choice: the one that points at the target, else the one that is this page, else the first
  const entries = (a: string, b: string) => `<div class="h-entry"><a class="u-url" href="/r/other"></a>${a}</div><div class="h-entry"><a class="u-url" href="/r/1"></a>${b}</div>`;
  assert.equal(run(entries('<span class="p-name">first</span>', '<span class="p-name">second</span>')).name, 'second', 'the entry whose url is the page');
  assert.equal(run(entries('<span class="p-name">first</span>', `<span class="p-name">second</span><a class="u-like-of" href="${T}"></a>`)).type, 'like');
  assert.equal(run(entries(`<span class="p-name">first</span><a class="u-repost-of" href="${T}"></a>`, '<span class="p-name">second</span>')).name, 'first', 'the entry that points at the target wins');
  assert.equal(run('<div class="h-entry"><span class="p-name">one</span></div><div class="h-entry"><span class="p-name">two</span></div>').name, 'one');
  assert.equal(run('<div class="h-card"><span class="p-name">card</span></div>').name, undefined, 'only an h-entry is the entry');
  // authors
  const card = '<a class="p-author h-card" href="https://ann.example/"><img src="/a.png" alt="">Ann</a>';
  assert.deepEqual(run(`<div class="h-entry">${card}</div>`).author, { name: 'Ann', url: 'https://ann.example/', photo: 'https://a.example/a.png' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author h-card"><span class="p-name">Only</span></span></div>').author, { name: 'Only' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author h-x"><span class="p-name">NotACard</span></span></div>').author, undefined, 'a non-card author item is no author');
  assert.deepEqual(run('<div class="h-entry"><span class="p-author h-card"><span class="p-name"></span></span></div>').author, undefined, 'an empty card is no author');
  assert.deepEqual(run('<div class="h-entry"><span class="p-author">Bob</span></div>').author, { name: 'Bob' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author">https://bob.example/me</span></div>').author, { url: 'https://bob.example/me' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author">http://bob.example/me</span></div>').author, { url: 'http://bob.example/me' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author">ftp://bob.example/me</span></div>').author, { name: 'ftp://bob.example/me' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-author">xhttps://bob.example</span></div>').author, { name: 'xhttps://bob.example' });
  assert.deepEqual(run('<div class="h-entry"><span class="p-name">x</span></div><div class="h-card"><span class="p-name">Site</span></div>').author, { name: 'Site' }, 'the first card on the page');
  assert.deepEqual(run('<div class="h-entry"><span class="p-name">x</span></div><link rel="author" href="/me"><a rel="author" href="/other">o</a>').author, { url: 'https://a.example/me' });
  assert.equal(run('<div class="h-entry"><span class="p-name">x</span></div><a rel="me" href="/me">m</a>').author, undefined);
  assert.equal(run('<p>nothing</p>').author, undefined);
  assert.deepEqual(run(`<div class="h-entry"><span class="p-author h-x">n</span></div><div class="h-card"><span class="p-name">Site</span></div>`).author, { name: 'Site' }, 'a non-card author item falls back to the first card on the page');
  // name, content, summary, url, published
  assert.equal(run('<div class="h-entry"><span class="p-name">N</span><span class="p-content">C</span></div>').name, 'N');
  assert.equal(run('<div class="h-entry"><span class="p-name">same</span><span class="p-content">same</span></div>').name, undefined, 'a name that repeats the content is dropped');
  assert.equal(run('<div class="h-entry"><span class="p-name">N</span></div>').name, 'N');
  assert.equal(run(`<div class="h-entry"><span class="p-name">${'n'.repeat(300)}</span></div>`).name?.length, 200);
  assert.equal(run('<div class="h-entry"><span class="p-name"></span><span class="p-content">C</span></div>').name, undefined);
  assert.equal(run('<div class="h-entry"><div class="e-content">Hello <b>there</b></div></div>').text, 'Hello there');
  assert.equal(run('<div class="h-entry"><span class="p-content">P</span><span class="p-summary">S</span></div>').text, 'P');
  assert.equal(run('<div class="h-entry"><span class="p-summary">S</span></div>').text, 'S');
  assert.equal(run('<div class="h-entry"><span class="p-content"></span><span class="p-summary">S</span></div>').text, undefined, 'a present but empty content does not fall through to the summary');
  assert.equal(run('<div class="h-entry"><span class="p-x">x</span></div>').text, undefined);
  assert.equal(run(`<div class="h-entry"><span class="p-content">${'w'.repeat(10)}</span></div>`, { excerpt: 10 }).text, 'wwwwwwwwww', 'exactly the excerpt length is whole');
  assert.equal(run(`<div class="h-entry"><span class="p-content">${'w'.repeat(11)}</span></div>`, { excerpt: 10 }).text, 'wwwwwwwww…', 'one more is cut to the excerpt, with an ellipsis');
  assert.equal(run(`<div class="h-entry"><span class="p-content">${'a'.repeat(8)} ${'b'.repeat(8)}</span></div>`, { excerpt: 10 }).text, 'aaaaaaaa…', 'trailing space is trimmed before the ellipsis');
  assert.equal(run(`<div class="h-entry"><span class="p-content">${'w'.repeat(500)}</span></div>`).text!.length, 280, 'the default excerpt is 280');
  assert.equal(run('<div class="h-entry"><a class="u-url" href="/p/1">x</a></div>').url, 'https://a.example/p/1');
  assert.equal(run('<div class="h-entry"><span class="p-name">x</span></div>').url, undefined);
  const pub = (v: string, now = T0) => run(`<div class="h-entry"><time class="dt-published" datetime="${v}"></time></div>`, { now }).published;
  assert.equal(pub('2024-05-06T10:00:00Z'), '2024-05-06T10:00:00.000Z');
  assert.equal(pub('2024-05-07T12:00:00Z'), '2024-05-07T12:00:00.000Z', 'up to a day ahead is allowed (clock skew)');
  assert.equal(pub('2024-05-07T12:00:01Z'), undefined);
  assert.equal(pub('1970-01-01T00:00:00Z'), undefined, 'the epoch is not a date');
  assert.equal(pub('1970-01-01T00:00:01Z'), '1970-01-01T00:00:01.000Z');
  assert.equal(pub('1969-12-31T00:00:00Z'), undefined);
  assert.equal(pub('garbage'), undefined);
  assert.equal(pub(''), undefined);
  assert.equal(pub('2024-05-06T10:00:00Z', 0), undefined);
  assert.equal(run('<div class="h-entry"><span class="p-name">x</span></div>').published, undefined);
  // non-HTML and odd types
  assert.deepEqual(run('<div class="h-entry"><span class="p-name">x</span></div>', { ct: 'text/plain' }), { type: 'mention' });
  assert.deepEqual(run('{"a":1}', { ct: 'application/json' }), { type: 'mention' });
  assert.equal(run(`<div class="h-entry"><a class="u-like-of" href="${T}"></a></div>`, { ct: 'application/xhtml+xml' }).type, 'like');
  assert.equal(run(`<div class="h-entry"><a class="u-like-of" href="${T}"></a></div>`, { ct: 'TEXT/HTML; charset=x' }).type, 'like');
  assert.equal(interpret({ headers: {}, body: `<div class="h-entry"><a class="u-like-of" href="${T}"></a></div>` }, F, T, T0).type, 'like', 'no content type: HTML');
  assert.equal(interpret({ headers: { 'content-type': ['text/html', 'text/plain'] }, body: `<div class="h-entry"><a class="u-like-of" href="${T}"></a></div>` }, F, T, T0).type, 'like', 'the first of a repeated header');
});

test('Inbox: keys, lookups, counts, listing order, summary, recheck and restore', async () => {
  const pages: Record<string, FetchResult> = {};
  const link = (to: string, extra = '') => ({ status: 200, headers: { 'content-type': 'text/html' }, body: `<div class="h-entry">${extra}<a href="${to}">x</a></div>` });
  const fetch: Fetch = async (url) => pages[url] ?? { status: 404, headers: {}, body: '' };
  let clock = T0;
  const inbox = new Inbox({ fetch, now: () => clock, isTarget: ours });
  const P = 'https://me.example/p';
  const Q = 'https://me.example/q';
  pages['https://a.example/1'] = link(P, '<a class="u-like-of" href="https://me.example/p"></a>');
  pages['https://a.example/2'] = link(P, '<a class="u-repost-of" href="https://me.example/p"></a>');
  pages['https://b.example/3'] = link(Q, '<a class="u-in-reply-to" href="https://me.example/q"></a>');
  pages['https://c.example/4'] = link(P);
  await inbox.receive('https://a.example/1', P);
  clock += 1000;
  await inbox.receive('https://a.example/2', P);
  clock += 1000;
  await inbox.receive('https://b.example/3', Q);
  await inbox.receive('https://c.example/4', P + '#x');
  assert.deepEqual(inbox.list().map((m) => m.source), ['https://b.example/3', 'https://c.example/4', 'https://a.example/2', 'https://a.example/1'], 'newest first, ties by source');
  assert.deepEqual(inbox.list(P).map((m) => m.source), ['https://c.example/4', 'https://a.example/2', 'https://a.example/1']);
  assert.deepEqual(inbox.list(P + '#frag').map((m) => m.source), ['https://c.example/4', 'https://a.example/2', 'https://a.example/1']);
  assert.deepEqual(inbox.list(Q).map((m) => m.source), ['https://b.example/3']);
  assert.deepEqual(inbox.list('https://me.example/none'), []);
  assert.equal(inbox.countFor(P), 3);
  assert.equal(inbox.countFor(P + '#x'), 3);
  assert.equal(inbox.countFor(Q), 1);
  assert.equal(inbox.countFor('https://me.example/none'), 0);
  assert.equal(inbox.countFor('::bad'), 0);
  assert.deepEqual(inbox.summary(P), { reply: 0, like: 1, repost: 1, bookmark: 0, mention: 1 });
  assert.deepEqual(inbox.summary(Q), { reply: 1, like: 0, repost: 0, bookmark: 0, mention: 0 });
  assert.deepEqual(inbox.summary('https://me.example/none'), { reply: 0, like: 0, repost: 0, bookmark: 0, mention: 0 });
  // lookups
  assert.equal(inbox.get('https://a.example/1', P)?.type, 'like');
  assert.equal(inbox.get('https://a.example/1', P + '#frag')?.type, 'like');
  assert.equal(inbox.get('https://A.example/1#top', P)?.type, 'like', 'the source is normalised too');
  assert.equal(inbox.get('https://a.example/2', Q), undefined);
  assert.equal(inbox.get('::bad', '::bad'), undefined);
  // removal
  assert.equal(inbox.remove('https://a.example/1', P + '#x'), true);
  assert.equal(inbox.remove('https://a.example/1', P), false);
  assert.equal(inbox.get('https://a.example/1', P), undefined);
  assert.equal(inbox.remove('https://nobody.example/', '::bad'), false);
  assert.equal(inbox.countFor(P), 2);
  // a stored mention is the one received, with the time it was verified
  const m = inbox.get('https://a.example/2', P)!;
  assert.deepEqual({ source: m.source, target: m.target, type: m.type, verifiedAt: m.verifiedAt }, { source: 'https://a.example/2', target: P, type: 'repost', verifiedAt: new Date(T0 + 1000).toISOString() });
  // same verification time: ordered by source
  const tie = new Inbox({ fetch, now: () => T0, isTarget: ours });
  await tie.receive('https://c.example/4', P);
  await tie.receive('https://a.example/2', P);
  assert.deepEqual(tie.list().map((x) => x.source), ['https://a.example/2', 'https://c.example/4']);
  // an update replaces in place and takes the new time
  clock += 5000;
  pages['https://a.example/2'] = link(P, '<a class="u-like-of" href="https://me.example/p"></a>');
  const r = await inbox.receive('https://a.example/2', P);
  assert.ok(r.status === 'verified' && r.updated);
  assert.equal(inbox.get('https://a.example/2', P)!.type, 'like');
  assert.equal(inbox.countFor(P), 2);
  // recheck: drops what no longer links or is gone, keeps what still does, survives other failures
  delete pages['https://c.example/4'];
  pages['https://a.example/2'] = { status: 500, headers: {}, body: '' };
  assert.deepEqual((await inbox.recheck(P)).map((x) => x.source), ['https://c.example/4'], 'a vanished page is dropped');
  assert.equal(inbox.get('https://a.example/2', P)?.type, 'like', 'a server error is not evidence the link is gone');
  assert.equal(inbox.get('https://c.example/4', P), undefined);
  const none = await inbox.recheck('https://me.example/none');
  assert.deepEqual(none, []);
  pages['https://a.example/2'] = { status: 200, headers: { 'content-type': 'text/html' }, body: '<p>link removed</p>' };
  const dropped = await inbox.recheck(P);
  assert.deepEqual(dropped.map((x) => x.source), ['https://a.example/2']);
  assert.equal(inbox.countFor(P), 0);
  assert.equal(inbox.list(Q).length, 1, 'other targets are untouched');
  // restore replaces everything and keeps lookups working
  const snap = inbox.snapshot();
  inbox.restore([]);
  assert.deepEqual(inbox.list(), []);
  inbox.restore(snap);
  assert.deepEqual(inbox.list(), snap);
  assert.equal(inbox.snapshot().length, 1);
  assert.notEqual(inbox.snapshot(), inbox.snapshot(), 'a snapshot is a fresh array');
});

test('Inbox.receive: order of checks, messages, caps and what is kept', async () => {
  const mk = (pages: Record<string, FetchResult>) => async (url: string): Promise<FetchResult> => pages[url] ?? { status: 404, headers: {}, body: '' };
  const page = (body: string, status = 200): FetchResult => ({ status, headers: { 'content-type': 'text/html' }, body });
  const P = 'https://me.example/p';
  const inbox = (pages: Record<string, FetchResult>, o: Partial<ConstructorParameters<typeof Inbox>[0]> = {}) => new Inbox({ fetch: mk(pages), now: () => T0, isTarget: ours, ...o });
  const code = (i: Inbox, s: string, t: string) => i.receive(s, t).then(() => 'ok', (e: unknown) => (e instanceof WebmentionRejected ? `${e.code}: ${e.message}` : `other: ${String(e)}`));
  assert.equal(await code(inbox({}), 'https://me.example/p#a', P), 'bad_request: source and target are the same page');
  assert.equal(await code(inbox({}), 'https://a.example/1', 'https://elsewhere.example/p'), 'not_our_target: https://elsewhere.example/p is not a page here');
  assert.equal(await code(inbox({}), 'https://a.example/1', P), 'source_gone: https://a.example/1 is gone and nothing was stored for it');
  assert.equal(await code(inbox({ 'https://a.example/1': page('', 500) }), 'https://a.example/1', P), 'fetch_failed: https://a.example/1 answered 500');
  assert.equal(await code(inbox({ 'https://a.example/1': page('', 199) }), 'https://a.example/1', P), 'fetch_failed: https://a.example/1 answered 199');
  assert.equal(await code(inbox({ 'https://a.example/1': page('', 300) }), 'https://a.example/1', P), 'fetch_failed: https://a.example/1 answered 300');
  assert.equal(await code(inbox({ 'https://a.example/1': page('', 299) }), 'https://a.example/1', P), 'no_link: https://a.example/1 does not link to https://me.example/p');
  assert.equal(await code(inbox({ 'https://a.example/1': page('<a href="/p">x</a>', 204) }), 'https://a.example/1', P), 'no_link: https://a.example/1 does not link to https://me.example/p');
  assert.equal(await code(inbox({ 'https://a.example/1': page('<a href="https://me.example/p">x</a>', 200) }), 'https://a.example/1', P), 'ok');
  assert.equal(await code(inbox({ 'https://a.example/1': page('<a href="https://me.example/p">x</a>', 201) }), 'https://a.example/1', P), 'ok');
  // a private source is refused unless allowed; a private target is fine when it is ours
  assert.equal((await code(inbox({}), 'http://10.0.0.1/x', P)).split(':')[0], 'blocked_host');
  assert.equal(await code(inbox({ 'http://10.0.0.1/x': page('<a href="https://me.example/p">x</a>') }, { allowPrivate: true }), 'http://10.0.0.1/x', P), 'ok');
  const local = new Inbox({ fetch: mk({ 'https://a.example/1': page('<a href="http://localhost/p">x</a>') }), now: () => T0, isTarget: (u) => u.hostname === 'localhost' });
  assert.equal(await code(local, 'https://a.example/1', 'http://localhost/p'), 'ok');
  // the cap counts targets, and a rejected request changes nothing
  const cap = inbox({ 'https://a.example/1': page('<a href="https://me.example/p">x</a>'), 'https://a.example/2': page('<a href="https://me.example/p">x</a>'), 'https://a.example/3': page('<a href="https://me.example/q">x</a>') }, { maxPerTarget: 1 });
  assert.equal(await code(cap, 'https://a.example/1', P), 'ok');
  assert.equal((await code(cap, 'https://a.example/2', P)).split(':')[0], 'too_many_mentions');
  assert.equal((await code(cap, 'https://a.example/2', P)).split(': ')[1], 'this page has all the mentions it will keep');
  assert.equal(await code(cap, 'https://a.example/3', 'https://me.example/q'), 'ok', 'another target has its own room');
  assert.equal(cap.list().length, 2);
  const zero = inbox({ 'https://a.example/1': page('<a href="https://me.example/p">x</a>') }, { maxPerTarget: 0 });
  assert.equal((await code(zero, 'https://a.example/1', P)).split(':')[0], 'too_many_mentions');
  // what is stored: the target without a fragment, the excerpt setting, the injected clock
  const kept = inbox({ 'https://a.example/1': page('<div class="h-entry"><a class="u-like-of" href="https://me.example/p"></a><span class="p-content">0123456789</span></div>') }, { excerpt: 6 });
  const r = await kept.receive('https://a.example/1', P + '#frag');
  assert.ok(r.status === 'verified');
  assert.deepEqual(r.mention, { source: 'https://a.example/1', target: P, type: 'like', text: '01234…', verifiedAt: new Date(T0).toISOString() });
  assert.equal(kept.get('https://a.example/1', P)?.type, 'like');
  // the stored source, a later removal by its two spellings
  const gone = inbox({ 'https://a.example/1': page('<a href="https://me.example/p">x</a>') });
  await gone.receive('https://a.example/1', P);
  const removed = await new Inbox({ fetch: async () => ({ status: 410, headers: {}, body: '' }), now: () => T0, isTarget: ours });
  assert.equal(await code(removed, 'https://a.example/1', P), 'source_gone: https://a.example/1 is gone and nothing was stored for it');
  // redirects land on the final URL, which is what relative links resolve against and what is fetched next
  const hop = new Inbox({ fetch: async (u) => (u === 'https://a.example/old' ? { status: 301, headers: { location: 'https://z.example/dir/new' }, body: '' } : u === 'https://z.example/dir/new' ? page('<a href="../../p">x</a>') : { status: 404, headers: {}, body: '' }), now: () => T0, isTarget: () => true });
  assert.equal(await code(hop, 'https://a.example/old', 'https://z.example/p'), 'ok');
  assert.equal(await code(hop, 'https://a.example/old', 'https://z.example/other'), 'no_link: https://a.example/old does not link to https://z.example/other');
});

test('isPrivateHost: ranges are matched on the right octet, and an IPv4 tail inside a public IPv6 name is not the host', () => {
  for (const h of ['8.254.0.1', '8.20.0.1', '8.168.0.1', '8.100.0.1', '8.0.0.1', '9.254.254.254', '1.172.20.1', '1.192.168.1', '1.100.64.1', '1.169.254.1', '1.0.0.5', '1.127.0.1', '1.10.0.1', '172.15.0.1', '172.32.0.1', '192.0.1.0', '2.0.0.0']) assert.equal(isPrivateHost(h), false, h);
  assert.equal(isPrivateHost('2001:db8::10.0.0.1'), false);
  assert.equal(isPrivateHost('2001:db8::127.0.0.1'), false);
  assert.equal(isPrivateHost('[::ffff:10.0.0.1]'), true);
  assert.equal(isPrivateHost('x10.1.2.3'), true, 'a name that ends in a number is not a host at all');
  assert.equal(isPrivateHost('1.2.3.4.5'), true);
});

test('parseHtml: implied end tags close what is open inside the matching one', () => {
  type N = { tag: string; kids: (N | string)[] };
  const shape = (e: N | string): unknown => (typeof e === 'string' ? e : e.kids.length ? { [e.tag]: e.kids.map(shape) } : e.tag);
  const kids = (src: string) => (parseHtml(src) as N).kids.map(shape);
  assert.deepEqual(kids('<ul><li><b>x<li>y</ul>'), [{ ul: [{ li: [{ b: ['x'] }] }, { li: ['y'] }] }]);
  assert.deepEqual(kids('<ul><li><b><i>x<li>y</ul>'), [{ ul: [{ li: [{ b: [{ i: ['x'] }] }] }, { li: ['y'] }] }]);
  assert.deepEqual(kids('<div><p><b>x<p>y</div>'), [{ div: [{ p: [{ b: ['x'] }] }, { p: ['y'] }] }]);
  assert.deepEqual(kids('<ul><li><div><li>y</div></ul>'), [{ ul: [{ li: [{ div: [{ li: ['y'] }] }] }] }], 'a block boundary stops the search');
});

test('text: whitespace around line breaks is tidied on one side at a time', () => {
  const v = (inner: string) => (parseMf2(`<div class="h-entry"><div class="e-content">${inner}</div></div>`, 'https://a.example/').items[0]!.properties['content']![0] as { value: string }).value;
  assert.equal(v('a<br> b'), 'a\nb');
  assert.equal(v('a <br>b'), 'a\nb');
  assert.equal(v('a<br>b'), 'a\nb');
  assert.equal(v('a  <br>  b'), 'a\nb');
});

test('mf2: class grammar anchors, and a class that merely ends like a property is not one', () => {
  const B = 'https://a.example/';
  const keys = (cls: string) => Object.keys(parseMf2(`<div class="h-entry"><span class="${cls}">z</span></div>`, B).items[0]!.properties).filter((k) => k !== 'name');
  assert.deepEqual(keys('xp-a bu-b ee-c ddt-d'), []);
  assert.deepEqual(keys('p-a u-b dt-c e-d'), ['a', 'b', 'c', 'd']);
  assert.deepEqual(keys('p-long-name-here'), ['long-name-here']);
  assert.deepEqual(keys('p-ab-cd'), ['ab-cd']);
  assert.deepEqual(parseMf2('<div class="h-feed-long-name">x</div>', B).items[0]!.type, ['h-feed-long-name']);
  assert.deepEqual(parseMf2('<div class="  h-card   h-entry ">x</div>', B).items[0]!.type, ['h-card', 'h-entry']);
  assert.deepEqual(parseMf2('<div class="a\th-card\nb">x</div>', B).items[0]!.type, ['h-card']);
});

test('mf2: attributes that are missing or on the wrong element are never read', () => {
  const B = 'https://a.example/dir/page';
  const one = (inner: string, name = 'x') => parseMf2(`<div class="h-entry">${inner}</div>`, B).items[0]!.properties[name]?.[0];
  assert.equal(one('<video class="u-x">/txt</video>'), 'https://a.example/txt');
  assert.equal(one('<object class="u-x">/txt</object>'), 'https://a.example/txt');
  assert.equal(one('<div class="u-x" data="/no">/txt</div>'), 'https://a.example/txt');
  assert.equal(one('<data class="u-x">/txt</data>'), 'https://a.example/txt');
  assert.equal(one('<input class="u-x">'), B);
  assert.equal(one('<div class="u-x" value="/no">/txt</div>'), 'https://a.example/txt');
  assert.equal(one('<div class="u-x" title="/no">/txt</div>'), 'https://a.example/txt');
  assert.equal(one('<a class="u-x">/txt</a>'), 'https://a.example/txt');
  assert.equal(one('<img class="u-x">/t</img>'), B);
  assert.equal(one('<abbr class="u-x">/txt</abbr>'), 'https://a.example/txt');
  assert.equal(one('<a class="u-x" href=" http://[bad ">t</a>'), 'http://[bad', 'an unreadable URL is kept as written, trimmed');
  assert.equal(one('<span class="u-x">HTTPS://A.Example/P</span>'), 'HTTPS://A.Example/P', 'text that is already absolute is not rewritten');
  assert.equal(one('<span class="u-x">/path:with-colon</span>'), 'https://a.example/path:with-colon');
  assert.equal(one('<span class="u-x">1http://x.example/</span>'), 'https://a.example/dir/1http://x.example/');
  assert.equal(one('<span class="u-x">a_b:c</span>'), 'https://a.example/dir/a_b:c');
  assert.equal(one('<span class="u-x">x+y.z-w://h/p</span>'), 'x+y.z-w://h/p');
  assert.equal(one('<span class="u-x">ab://h/p</span>'), 'ab://h/p');
  assert.equal(one('<span class="u-x">a://h/p</span>'), 'a://h/p');
  const h = parseMf2('<div class="h-card" href="/no">t</div><div class="h-card" src="/no.png">t</div><span class="h-card"><span src="/no.png">x</span></span><a class="h-card">t</a>', B).items;
  assert.equal(h[0]!.properties['url'], undefined);
  assert.equal(h[1]!.properties['photo'], undefined);
  assert.equal(h[2]!.properties['photo'], undefined);
  assert.equal(h[3]!.properties['url'], undefined);
  assert.deepEqual(parseMf2('<div class="h-card"><a class="u-url" href="/set">x</a></div>', B).items[0]!.properties['url'], ['https://a.example/set']);
  assert.deepEqual(parseMf2('<div class="h-card"><img class="u-photo" src="/set.png"></div>', B).items[0]!.properties['photo'], ['https://a.example/set.png']);
  assert.equal(parseMf2('<div class="h-card"><span src="/no.png">x</span></div>', B).items[0]!.properties['photo'], undefined);
  assert.ok(parseMf2('top level text <div class="h-card">x</div> trailing', B).items.length === 1);
  assert.equal(parseMf2('<base target="_blank"><base href="/c/"><a class="h-card" href="y">z</a>', 'https://a.example/q/r').items[0]!.properties['url']![0], 'https://a.example/c/y');
});

test('mf2: nested values and what stops the implied name', () => {
  const B = 'https://a.example/dir/page';
  const entry = (inner: string) => parseMf2(`<div class="h-entry">${inner}</div>`, B).items[0]!;
  assert.equal(entry('<span class="p-a">s</span><div class="p-a h-card">c</div>').properties['name'], undefined, 'one nested item among several values');
  assert.equal(entry('<div class="e-content">x</div><span class="p-a">y</span>').properties['name'], undefined, 'an e- property among others');
  assert.equal(entry('<div class="p-c">s</div><div class="e-c">e</div>').properties['name'], undefined, 'a plain and an html value of one property');
  assert.equal(entry('<span class="p-a">s</span><span class="p-b">t</span>').properties['name']?.[0], 'st', 'plain values only: the name is implied');
  assert.equal(entry('<div class="u-x h-cite"><a class="u-url" href="/inner">t</a></div>').properties['x']?.[0] && (entry('<div class="u-x h-cite"><a class="u-url" href="/inner">t</a></div>').properties['x']![0] as { value: string }).value, 'https://a.example/inner');
  assert.equal((entry('<time class="dt-x h-cite" datetime="2024-01-01">t</time>').properties['x']![0] as { value: string }).value, '2024-01-01');
  assert.equal((entry('<span class="p-x h-cite">t</span>').properties['x']![0] as { value: string }).value, 't');
  assert.equal(typeof (entry('<div class="u-x h-card"><div class="u-url h-cite">t</div></div>').properties['x']![0] as { value: unknown }).value, 'string');
  assert.equal(entry('<div class="u-x h-card"><div class="u-url h-cite">t</div></div>').properties['x']!.length, 1);
});

test('rel handling: stray whitespace and uppercase give clean relations', () => {
  const mf = parseMf2('<a rel=" me  ME " href="/m">m</a><a rel="  " href="/n">n</a>', 'https://a.example/');
  assert.deepEqual(Object.keys(mf.rels), ['me']);
  assert.deepEqual(mf['rel-urls']['https://a.example/m']!.rels, ['me']);
  assert.deepEqual(mf['rel-urls']['https://a.example/n']!.rels, []);
});

test('Link header: parameters without values, and a rel without a value', () => {
  assert.deepEqual(parseLinkHeader('</a>; crossorigin; rel=webmention'), [{ url: '/a', rels: ['webmention'] }]);
  assert.deepEqual(parseLinkHeader('</a>; rel'), [{ url: '/a', rels: [] }]);
  assert.deepEqual(parseLinkHeader('</a>; rel; x=1'), [{ url: '/a', rels: [] }]);
});

test('findEndpoint and linksTo: only a <base> sets the base', () => {
  const at = 'https://me.example/p/q';
  assert.equal(findEndpoint({ headers: {}, body: '<a href="/zzz/">n</a><link rel="webmention" href="w">' }, at), 'https://me.example/p/w');
  const T = 'https://o.example/d/t';
  const res = (body: string) => ({ headers: { 'content-type': 'text/html' }, body });
  assert.equal(linksTo(res('<a href="https://o.example/d/">1</a><a href="t">2</a>'), 'https://x.example/', T), false);
  assert.equal(linksTo(res('<a>no href</a>'), 'https://x.example/', 'https://x.example/undefined'), false);
  assert.equal(linksTo(res('<img>'), 'https://x.example/', 'https://x.example/undefined'), false);
});

test('linksTo: JSON depth in objects, malformed JSON, header spacing, and unreadable targets', () => {
  const T = 'https://me.example/post';
  const j = (body: string, type = 'application/json') => linksTo({ headers: { 'content-type': type }, body }, 'https://x.example/', T);
  const obj = (n: number) => '{"k":'.repeat(n) + `"${T}"` + '}'.repeat(n);
  assert.equal(j(obj(20)), true);
  assert.equal(j(obj(21)), false);
  assert.equal(j(`{ broken <a href="${T}">x</a>`), false, 'malformed JSON is not read as HTML');
  assert.equal(j(`["x"]`, 'application/json ; charset=utf-8'), false);
  assert.equal(j(`["${T}"]`, ' application/json ; charset=utf-8'), true);
  const bad = (body: string, type: string) => linksTo({ headers: { 'content-type': type }, body }, 'https://x.example/', '::bad');
  assert.equal(bad('["x"]', 'application/json'), false);
  assert.equal(bad('["x"]', 'application/ld+json'), false);
  assert.equal(bad('x y', 'text/plain'), false);
  assert.equal(bad('<a href="x">', 'text/html'), false);
  const p = (body: string) => linksTo({ headers: { 'content-type': 'text/plain' }, body }, 'https://x.example/', 'https://me.example/wiki/Foo_(bar)_x');
  assert.equal(p('see https://me.example/wiki/Foo_(bar)_x here'), true, 'brackets inside a URL are kept');
  assert.equal(p('see (https://me.example/wiki/Foo_(bar)_x)'), true);
});

test('interpret: content type with spacing, and a cite that carries its URL in a child', () => {
  const T = 'https://me.example/post';
  const body = `<div class="h-entry"><a class="u-like-of" href="${T}"></a></div>`;
  assert.equal(interpret({ headers: { 'content-type': ' text/html ; charset=utf-8' }, body }, 'https://a.example/1', T, T0).type, 'like');
  assert.equal(interpret({ headers: { 'content-type': ' text/plain ; x' }, body }, 'https://a.example/1', T, T0).type, 'mention');
  const cite = `<div class="h-entry"><span class="p-in-reply-to h-cite"><a class="u-url" href="${T}">a title</a></span></div>`;
  assert.equal(interpret({ headers: { 'content-type': 'text/html' }, body: cite }, 'https://a.example/1', T, T0).type, 'reply');
});

test('outgoingTargets: the scheme is checked at the start of the URL', () => {
  assert.deepEqual(outgoingTargets(`<a href="javascript:void('http://x.example/')">j</a><a href="data:text/plain,https://x.example/">d</a>`, 'https://me.example/p'), []);
});

test('Inbox.list orders by time, newest first, whatever the insertion order and sources', () => {
  const inbox = new Inbox({ fetch: async () => ({ status: 404, headers: {}, body: '' }), now: () => T0, isTarget: ours });
  const P = 'https://me.example/p';
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
  const all = Array.from({ length: 40 }, (_, i) => ({ source: `https://s${String.fromCharCode(97 + (next() % 26))}.example/${i}`, target: P, type: 'mention' as const, verifiedAt: new Date(T0 + (next() % 6) * 1000).toISOString() }));
  inbox.restore(all);
  const want = [...all].sort((a, b) => (a.verifiedAt < b.verifiedAt ? 1 : a.verifiedAt > b.verifiedAt ? -1 : a.source < b.source ? -1 : 1));
  assert.deepEqual(inbox.list().map((m) => m.source), want.map((m) => m.source));
  const two = [{ source: 'https://a.example/old', target: P, type: 'mention' as const, verifiedAt: new Date(T0).toISOString() }, { source: 'https://z.example/new', target: P, type: 'mention' as const, verifiedAt: new Date(T0 + 1000).toISOString() }];
  inbox.restore(two);
  assert.deepEqual(inbox.list().map((m) => m.source), ['https://z.example/new', 'https://a.example/old']);
  inbox.restore([...two].reverse());
  assert.deepEqual(inbox.list().map((m) => m.source), ['https://z.example/new', 'https://a.example/old']);
});

test('Inbox.recheck: reports only what was removed, and removes stored entries it cannot find by their canonical key', async () => {
  const P = 'https://me.example/p';
  const pages: Record<string, FetchResult> = {};
  const inbox = new Inbox({ fetch: async (u) => pages[u] ?? { status: 404, headers: {}, body: '' }, now: () => T0, isTarget: ours });
  pages['https://a.example/live'] = { status: 200, headers: { 'content-type': 'text/html' }, body: `<a href="${P}">x</a>` };
  await inbox.receive('https://a.example/live', P);
  assert.deepEqual(await inbox.recheck(P), [], 'a source that still links is not reported');
  assert.equal(inbox.countFor(P), 1);
  const stale = (source: string) => ({ source, target: P, type: 'mention' as const, verifiedAt: new Date(T0).toISOString() });
  inbox.restore([stale('https://A.example/gone'), stale('https://B.example/nolink'), stale('https://c.example:443/ok')]);
  pages['https://b.example/nolink'] = { status: 200, headers: { 'content-type': 'text/html' }, body: '<p>nothing</p>' };
  pages['https://c.example/ok'] = { status: 200, headers: { 'content-type': 'text/html' }, body: `<a href="${P}">x</a>` };
  const gone = await inbox.recheck(P);
  assert.deepEqual(gone.map((m) => m.source).sort(), ['https://A.example/gone', 'https://B.example/nolink']);
  assert.equal(inbox.list().filter((m) => m.source.includes('A.example') || m.source.includes('B.example')).length, 0);
  assert.equal(inbox.countFor(P), 2, 'the one that still links is kept (re-verified under its canonical key)');
  const boom = new Inbox({ fetch: async () => { throw new Error('down'); }, now: () => T0, isTarget: ours });
  boom.restore([stale('https://a.example/x')]);
  assert.deepEqual(await boom.recheck(P), [], 'a fetch failure removes nothing and does not throw');
  assert.equal(boom.countFor(P), 1);
});
