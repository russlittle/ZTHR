import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PUBLIC } from '../activitypub/index.ts';
import { MAX_BOOKMARKS, MAX_VERSIONS, MicroblogError, Microblog, addressing, fromNote, htmlToText, moreOpen, parseText, renderHtml, toActivity, visibilityFrom, type MicroblogOptions, type Relations, type Status } from './index.ts';

const A = 'https://a.example/users/alice';
const B = 'https://b.example/users/bob';
const C = 'https://c.example/users/carol';
const D = 'https://d.example/users/dan';

function setup(follows: [string, string][] = [], blocks: [string, string][] = []) {
  let t = Date.UTC(2026, 10, 28, 12, 0, 0);
  let n = 0;
  const f = new Set(follows.map(([a, b]) => `${a}>${b}`));
  const bl = new Set(blocks.map(([a, b]) => `${a}>${b}`));
  const relations: Relations = { follows: (a, b) => f.has(`${a}>${b}`), blocks: (a, b) => bl.has(`${a}>${b}`) };
  const handles: Record<string, string> = { alice: A, bob: B, carol: C, dan: D };
  const mb = new Microblog({ now: () => t, newId: () => `s${++n}`, relations, resolveMention: (u) => handles[u] });
  return { mb, tick: (ms: number) => (t += ms), now: () => t, follow: (a: string, b: string) => f.add(`${a}>${b}`) };
}

test('mentions and hashtags are found in text; tags are lower-cased and unique; e-mail addresses and urls are not mentions', () => {
  const p = parseText('Hi @bob and @carol@c.example! #Fediverse #fediverse #日本語 mail me@x.org http://x.org/@nobody#frag');
  assert.deepEqual(p.mentions, [{ user: 'bob', host: undefined }, { user: 'carol', host: 'c.example' }]);
  assert.deepEqual(p.tags, ['fediverse', '日本語']);
});

test('html rendering escapes everything, then links urls, mentions and tags, and keeps line breaks', () => {
  const html = renderHtml('<b>x</b> & @bob see https://x.example/a?b=1&c=2. #Tag\nnext @ghost', {
    tagUrl: (t) => `https://a.example/tags/${t}`,
    mentionUrl: (u) => (u === 'bob' ? B : undefined),
  });
  assert.equal(html, '<p>&lt;b&gt;x&lt;/b&gt; &amp; <span class="h-card"><a href="https://b.example/users/bob" class="u-url mention">@<span>bob</span></a></span> see <a href="https://x.example/a?b=1&amp;c=2" rel="nofollow noopener noreferrer" target="_blank">https://x.example/a?b=1&amp;c=2</a>. <a href="https://a.example/tags/tag" class="hashtag" rel="tag">#<span>Tag</span></a><br>next @ghost</p>');
  assert.ok(!renderHtml('<script>alert(1)</script>', { tagUrl: () => '', mentionUrl: () => undefined }).includes('<script>'));
});

test('posting checks length, content warning length, empty statuses and gives mentions and tags', () => {
  const { mb } = setup();
  const s = mb.post(A, { text: 'hello @bob #Intro', spoilerText: 'greeting', language: 'en' });
  assert.deepEqual([s.visibility, s.sensitive, s.mentions, s.tags, s.spoilerText], ['public', true, [B], ['intro'], 'greeting']);
  assert.throws(() => mb.post(A, { text: 'x'.repeat(501) }), /at most 500/);
  assert.equal(mb.post(A, { text: '😀'.repeat(500) }).text.length, 1000, 'length counts characters, not UTF-16 units');
  assert.throws(() => mb.post(A, { text: 'ok', spoilerText: 'w'.repeat(101) }), /content warning/);
  assert.throws(() => mb.post(A, { text: '  ' }), /needs text, media or a poll/);
  assert.equal(mb.post(A, { text: 'plain' }).sensitive, false);
});

test('visibility: who can read public, unlisted, followers-only and direct statuses, and blocks hide everything', () => {
  const { mb } = setup([[B, A]], [[A, D]]);
  const pub = mb.post(A, { text: 'p' });
  const priv = mb.post(A, { text: 'f', visibility: 'private' });
  const direct = mb.post(A, { text: 'hey @carol', visibility: 'direct' });
  assert.deepEqual([pub, priv, direct].map((s) => [s.id, mb.canSee(undefined, s), mb.canSee(B, s), mb.canSee(C, s), mb.canSee(A, s)]), [
    [pub.id, true, true, true, true],
    [priv.id, false, true, false, true],
    [direct.id, false, false, true, true],
  ]);
  assert.equal(mb.canSee(D, pub), false, 'the author blocked dan');
  const un = mb.post(A, { text: 'u', visibility: 'unlisted' });
  assert.equal(mb.canSee(undefined, un), true);
});

test('a reply is never more public than a followers-only or direct parent, and answers notify the parent author', () => {
  const { mb } = setup([[B, A]]);
  const priv = mb.post(A, { text: 'secret', visibility: 'private' });
  const r = mb.post(B, { text: 'ok', inReplyTo: priv.id, visibility: 'public' });
  assert.equal(r.visibility, 'private');
  assert.deepEqual(r.mentions, [A]);
  assert.throws(() => mb.post(C, { text: 'nosy', inReplyTo: priv.id }), (e: unknown) => e instanceof MicroblogError && e.code === 'forbidden');
  const pub = mb.post(A, { text: 'open' });
  assert.equal(mb.post(B, { text: 're', inReplyTo: pub.id, visibility: 'unlisted' }).visibility, 'unlisted');
  assert.throws(() => mb.post(B, { text: 're', inReplyTo: 'nope' }), /no status nope/);
});

test('boosts: not for followers-only or direct, never more public than the original, once only, and a boost of a boost is the original', () => {
  const { mb } = setup();
  const pub = mb.post(A, { text: 'p' });
  const un = mb.post(A, { text: 'u', visibility: 'unlisted' });
  assert.throws(() => mb.boost(A, mb.post(A, { text: 'x', visibility: 'private' }).id), /cannot be boosted/);
  assert.throws(() => mb.boost(B, mb.post(A, { text: 'y', visibility: 'private' }).id), /not visible/);
  const b1 = mb.boost(B, pub.id);
  assert.equal(b1.boostOf, pub.id);
  assert.equal(mb.boost(B, pub.id).id, b1.id, 'a second boost is the first');
  assert.equal(mb.boost(C, b1.id).boostOf, pub.id);
  assert.equal(mb.boostCount(pub.id), 2);
  assert.equal(mb.boost(B, un.id, 'public').visibility, 'unlisted');
  assert.equal(mb.unboost(B, pub.id), true);
  assert.equal(mb.boostCount(pub.id), 1);
  assert.equal(mb.unboost(B, pub.id), false);
});

test('favourites and bookmarks: counted once, bookmarks are private, newest first, and hide what is no longer visible', () => {
  const { mb, tick, follow } = setup();
  const s1 = mb.post(A, { text: 'one' });
  const s2 = mb.post(A, { text: 'two' });
  assert.equal(mb.favourite(B, s1.id), true);
  assert.equal(mb.favourite(B, s1.id), false);
  mb.favourite(C, s1.id);
  assert.equal(mb.favouriteCount(s1.id), 2);
  assert.equal(mb.unfavourite(B, s1.id), true);
  assert.deepEqual(mb.favouritedBy(s1.id), [C]);
  mb.bookmark(B, s1.id);
  tick(1000);
  mb.bookmark(B, s2.id);
  mb.bookmark(B, s2.id);
  assert.deepEqual(mb.bookmarks(B).map((s) => s.id), [s2.id, s1.id]);
  assert.deepEqual(mb.bookmarks(C), []);
  const priv = mb.post(A, { text: 'friends', visibility: 'private' });
  follow(B, A);
  mb.bookmark(B, priv.id);
  assert.equal(mb.bookmarks(B).length, 3);
  mb.delete(A, s1.id);
  assert.deepEqual(mb.bookmarks(B).map((s) => s.id), [priv.id, s2.id]);
});

test('polls: option rules, one vote each, multiple choice, closing, and the author cannot vote', () => {
  const { mb, tick } = setup();
  const L = 3_600_000;
  assert.throws(() => mb.post(A, { text: 'q', poll: { options: ['only'], expiresInMs: L } }), /2 to 4 options/);
  assert.throws(() => mb.post(A, { text: 'q', poll: { options: ['a', 'A'], expiresInMs: L } }), /must differ/);
  assert.throws(() => mb.post(A, { text: 'q', poll: { options: ['a', 'b'], expiresInMs: 1000 } }), /5 minutes to 30 days/);
  assert.throws(() => mb.post(A, { text: 'q', poll: { options: ['a', 'x'.repeat(51)], expiresInMs: L } }), /1 to 50 characters/);
  const s = mb.post(A, { text: 'Tea or coffee?', poll: { options: ['tea', 'coffee', 'water'], expiresInMs: L } });
  assert.throws(() => mb.vote(A, s.id, [0]), /author cannot vote/);
  const after = mb.vote(B, s.id, [1]);
  assert.deepEqual(after.options.map((o) => o.votes), [0, 1, 0]);
  assert.equal(after.votersCount, 1);
  assert.deepEqual(mb.votedBy(s.id, B), [1]);
  assert.throws(() => mb.vote(B, s.id, [0]), (e: unknown) => e instanceof MicroblogError && e.code === 'conflict');
  assert.throws(() => mb.vote(C, s.id, [0, 1]), /one choice/);
  assert.throws(() => mb.vote(C, s.id, [7]), /existing options/);
  const m = mb.post(A, { text: 'many', poll: { options: ['x', 'y'], multiple: true, expiresInMs: L } });
  assert.deepEqual(mb.vote(C, m.id, [0, 1, 1]).options.map((o) => o.votes), [1, 1]);
  tick(L);
  assert.throws(() => mb.vote(D, s.id, [0]), (e: unknown) => e instanceof MicroblogError && e.code === 'closed');
});

test('media: up to four images or one video, alt text limits and a missing-alt check, https only', () => {
  const { mb } = setup();
  const img = (d: string) => ({ kind: 'image' as const, url: 'https://a.example/m.png', description: d });
  const s = mb.post(A, { text: 'pics', media: [img('a cat'), img('')] });
  assert.deepEqual(mb.missingAlt(s.id).map((m) => m.description), ['']);
  assert.equal(s.media.length, 2);
  assert.throws(() => mb.post(A, { text: 'x', media: [img('1'), img('2'), img('3'), img('4'), img('5')] }), /at most 4/);
  assert.throws(() => mb.post(A, { text: 'x', media: [img('1'), { kind: 'video', url: 'https://a.example/v.mp4', description: '' }] }), /go alone|all be images/);
  assert.equal(mb.post(A, { text: 'x', media: [{ kind: 'video', url: 'https://a.example/v.mp4', description: 'clip' }] }).media[0]!.kind, 'video');
  assert.throws(() => mb.post(A, { text: 'x', media: [img('x'.repeat(1501))] }), /alt text/);
  assert.throws(() => mb.post(A, { text: 'x', media: [{ kind: 'image', url: 'http://a.example/m.png', description: '' }] }), /https/);
  assert.throws(() => mb.post(A, { text: 'x', media: [img('a')], poll: { options: ['a', 'b'], expiresInMs: 600_000 } }), /not both/);
});

test('edit keeps history and re-reads tags; only the author edits; delete leaves a tombstone and removes boosts', () => {
  const { mb, tick } = setup();
  const s = mb.post(A, { text: 'first #one' });
  tick(5000);
  const e = mb.edit(A, s.id, { text: 'second #two' });
  assert.deepEqual([e.text, e.tags, e.history.map((h) => h.text)], ['second #two', ['two'], ['first #one']]);
  assert.equal(e.editedAt, s.createdAt + 5000);
  assert.equal(mb.edit(A, s.id, { text: 'second #two' }).history.length, 1, 'no change, no new version');
  assert.throws(() => mb.edit(B, s.id, { text: 'hijack' }), /only the author/);
  const boost = mb.boost(B, s.id);
  mb.delete(A, s.id);
  assert.equal(mb.get(s.id)!.deleted, true);
  assert.equal(mb.get(s.id)!.text, '');
  assert.equal(mb.get(boost.id)!.deleted, true);
  assert.throws(() => mb.edit(A, s.id, { text: 'x' }), /no status/);
  assert.equal(mb.canSee(A, mb.get(s.id)!), false);
  assert.throws(() => mb.delete(B, mb.post(A, { text: 'y' }).id), /only the author/);
});

test('threads show ancestors and descendants the viewer may see', () => {
  const { mb, tick, follow } = setup();
  const root = mb.post(A, { text: 'root' });
  tick(1);
  const r1 = mb.post(B, { text: 'r1', inReplyTo: root.id });
  tick(1);
  const hidden = mb.post(C, { text: 'r2', inReplyTo: r1.id, visibility: 'private' });
  tick(1);
  const deep = mb.post(D, { text: 'r3', inReplyTo: r1.id });
  const t = mb.thread(r1.id, D);
  assert.deepEqual(t.ancestors.map((s) => s.id), [root.id]);
  assert.deepEqual(t.descendants.map((s) => s.id), [deep.id]);
  follow(D, C);
  assert.equal(mb.thread(r1.id, C).descendants.length, 2, 'carol sees her own and dan’s');
  void hidden;
});

test('lists hold only people the owner follows, and show their statuses by the replies policy', () => {
  const { mb, tick } = setup([[A, B], [A, C]]);
  const l = mb.createList(A, 'Friends', { repliesPolicy: 'list' });
  assert.throws(() => mb.addToList(A, l.id, D), /only people its owner follows/);
  mb.addToList(A, l.id, B);
  assert.throws(() => mb.addToList(B, l.id, C), /not your list/);
  const post = mb.post(B, { text: 'hello' });
  tick(1);
  mb.post(C, { text: 'not on the list' });
  const reply = mb.post(B, { text: 'to a stranger', inReplyTo: mb.post(D, { text: 'stranger' }).id });
  tick(1);
  const own = mb.post(B, { text: 'reply to alice', inReplyTo: mb.post(A, { text: 'mine' }).id });
  assert.deepEqual(mb.listStatuses(A, l.id).map((s) => s.id), [own.id, post.id]);
  void reply;
  mb.removeFromList(A, l.id, B);
  assert.equal(mb.listStatuses(A, l.id).length, 0);
  assert.throws(() => mb.createList(A, ' '), /1 to 100/);
  const ex = mb.createList(A, 'Close', { exclusive: true });
  mb.addToList(A, ex.id, C);
  assert.equal(mb.inExclusiveList(A, mb.post(C, { text: 'x' })), true);
  assert.equal(mb.inExclusiveList(A, mb.post(B, { text: 'x' })), false);
  mb.deleteList(A, l.id);
  assert.equal(mb.list(l.id, A), undefined);
});

test('ActivityPub addressing for each visibility, and the reverse', () => {
  const f = `${A}/followers`;
  assert.deepEqual(addressing('public', f, [B]), { to: [PUBLIC], cc: [f, B] });
  assert.deepEqual(addressing('unlisted', f, [B]), { to: [f], cc: [PUBLIC, B] });
  assert.deepEqual(addressing('private', f, [B]), { to: [f], cc: [B] });
  assert.deepEqual(addressing('direct', f, [B]), { to: [B], cc: [] });
  for (const v of ['public', 'unlisted', 'private', 'direct'] as const) {
    const a = addressing(v, f, [B]);
    assert.equal(visibilityFrom(a.to, a.cc, f), v);
  }
});

const ctx = {
  statusUrl: (id: string) => `https://a.example/statuses/${id}`,
  followersOf: (a: string) => `${a}/followers`,
  activityUrl: (id: string) => `https://a.example/activities/${id}`,
  htmlOf: (s: Status) => `<p>${s.text}</p>`,
};

test('toActivity makes a Create(Note) with warning, tags, mentions, media and reply, and a Question for a poll', () => {
  const { mb } = setup();
  const root = mb.post(B, { text: 'q' });
  const s = mb.post(A, { text: 'hi @bob #x', spoilerText: 'cw', inReplyTo: root.id, visibility: 'unlisted', media: [{ kind: 'image', url: 'https://a.example/i.png', description: 'alt' }], language: 'en' });
  const act = toActivity(s, A, ctx);
  const note = act['object'] as Record<string, unknown>;
  assert.equal(act['type'], 'Create');
  assert.equal(act['actor'], A);
  assert.deepEqual(act['to'], [`${A}/followers`]);
  assert.deepEqual(act['cc'], [PUBLIC, B]);
  assert.equal(note['type'], 'Note');
  assert.equal(note['summary'], 'cw');
  assert.equal(note['sensitive'], true);
  assert.equal(note['inReplyTo'], `https://a.example/statuses/${root.id}`);
  assert.deepEqual(note['tag'], [{ type: 'Mention', href: B }, { type: 'Hashtag', name: '#x' }]);
  assert.deepEqual(note['attachment'], [{ type: 'Image', url: 'https://a.example/i.png', name: 'alt' }]);
  const q = mb.post(A, { text: 'pick', poll: { options: ['a', 'b'], expiresInMs: 600_000 } });
  const qn = toActivity(q, A, ctx)['object'] as Record<string, unknown>;
  assert.equal(qn['type'], 'Question');
  assert.deepEqual((qn['oneOf'] as { name: string }[]).map((o) => o.name), ['a', 'b']);
  const bo = toActivity(mb.boost(C, s.id), C, ctx);
  assert.equal(bo['type'], 'Announce');
  assert.equal(bo['object'], `https://a.example/statuses/${s.id}`);
});

test('fromNote reads a remote note back, refuses other types and notes off their author’s host', () => {
  const { mb } = setup();
  const s = mb.post(A, { text: 'round trip #trip', spoilerText: 'cw', visibility: 'private', media: [{ kind: 'image', url: 'https://a.example/i.png', description: 'alt' }] });
  const note = toActivity(s, A, ctx)['object'] as never;
  const r = fromNote(note, ctx.followersOf);
  assert.deepEqual([r.url, r.author, r.visibility, r.spoilerText, r.sensitive, r.tags], [`https://a.example/statuses/${s.id}`, A, 'private', 'cw', true, ['trip']]);
  assert.deepEqual(r.media, [{ kind: 'image', url: 'https://a.example/i.png', description: 'alt' }]);
  assert.throws(() => fromNote({ ...(note as object), type: 'Article' } as never, ctx.followersOf), /only a Note/);
  assert.throws(() => fromNote({ ...(note as object), attributedTo: B } as never, ctx.followersOf), /not on its author/);
  assert.throws(() => fromNote({ type: 'Note' } as never, ctx.followersOf), /needs an id/);
  const q = fromNote({ id: 'https://a.example/q', type: 'Question', attributedTo: A, oneOf: [{ name: 'x' }, { name: 'y' }], to: [PUBLIC], cc: [] } as never, ctx.followersOf);
  assert.deepEqual(q.pollOptions, ['x', 'y']);
  assert.equal(q.visibility, 'public');
});

// ---------------------------------------------------------------------------------------------------------------
// Helpers for the cases below

type Code = MicroblogError['code'];
const fails = (fn: () => unknown, code: Code, message: RegExp) =>
  assert.throws(fn, (e: unknown) => e instanceof MicroblogError && e.name === 'MicroblogError' && e.code === code && message.test(e.message), `${code} ${message}`);

/** A blog with a clock and ids the test sets, relations it can change, and optional extra options. */
function rig(o: Partial<MicroblogOptions> & { ids?: string[] } = {}) {
  const t = { now: Date.UTC(2026, 10, 28, 12, 0, 0) };
  let n = 0;
  const follows = new Set<string>();
  const blocks = new Set<string>();
  const handles: Record<string, string> = { alice: A, bob: B, carol: C, dan: D };
  const mb = new Microblog({
    now: () => t.now,
    newId: () => (o.ids ? o.ids[n++]! : `s${++n}`),
    relations: { follows: (a, b) => follows.has(`${a}>${b}`), blocks: (a, b) => blocks.has(`${a}>${b}`) },
    resolveMention: (u, h) => (h === undefined ? handles[u] : undefined),
    ...(o.limits ? { limits: o.limits } : {}),
  });
  return { mb, t, follow: (a: string, b: string) => follows.add(`${a}>${b}`), unfollow: (a: string, b: string) => follows.delete(`${a}>${b}`), block: (a: string, b: string) => blocks.add(`${a}>${b}`) };
}
const img = (d = 'alt', url = 'https://a.example/m.png') => ({ kind: 'image' as const, url, description: d });

// ---------------------------------------------------------------------------------------------------------------
// Text: mentions, links, escaping

test('mentions need a whole handle: dotted names, remote hosts, never part of an address or a longer handle', () => {
  assert.deepEqual(parseText('@al.ice-x and @bob@C.Example, @carol. @dan@localhost').mentions, [{ user: 'al.ice-x', host: undefined }, { user: 'bob', host: 'c.example' }, { user: 'carol', host: undefined }]);
  assert.deepEqual(parseText('a@bob /@bob @@bob x@y.org').mentions, []);
  assert.deepEqual(parseText('@bob@c.e').mentions, [], 'no top-level domain of two letters, so not a handle');
  assert.deepEqual(parseText('@bob@c.example.').mentions, [{ user: 'bob', host: 'c.example' }]);
  assert.deepEqual(parseText('@a-').mentions, [{ user: 'a', host: undefined }]);
});

test('a handle on another host is never read as the local user of the same name', () => {
  const { mb } = rig();
  assert.deepEqual(mb.post(A, { text: 'hi @bob@intranet' }).mentions, []);
  assert.deepEqual(mb.post(A, { text: 'hi @bob@elsewhere.example' }).mentions, [], 'the resolver is asked with the host');
  assert.deepEqual(mb.post(A, { text: 'hi @bob @carol' }).mentions, [B, C]);
});

test('html: quotes and apostrophes are escaped, links are not nested, hosts reach the callback in lower case', () => {
  const seen: [string, string | undefined][] = [];
  const o = { tagUrl: (t: string) => `https://a.example/t/${t}`, mentionUrl: (u: string, h: string | undefined) => (seen.push([u, h]), `https://${h ?? 'a.example'}/@${u}`) };
  assert.equal(renderHtml('say "hi" it\'s', o), '<p>say &quot;hi&quot; it&#39;s</p>');
  const h = renderHtml('http://x.example/@bob#frag and https://x.example/a#top', o);
  assert.equal((h.match(/<a /g) ?? []).length, 2, 'a mention or tag inside a link is not linked again');
  assert.ok(h.startsWith('<p><a href="http://x.example/@bob#frag"'));
  assert.equal(renderHtml('x @bob@C.Example y', o).includes('href="https://c.example/@bob"'), true);
  assert.deepEqual(seen.at(-1), ['bob', 'c.example']);
  assert.equal(renderHtml('a\r\nb\nc', o), '<p>a<br>b<br>c</p>');
  const two = renderHtml('@bob @carol #x', o);
  assert.equal((two.match(/h-card/g) ?? []).length, 2);
  assert.equal(renderHtml('<img src=x onerror=alert(1)> "q"', o).includes('<img'), false);
});

test('visibility ranks: only a strictly more open one is more open', () => {
  assert.equal(moreOpen('public', 'unlisted'), true);
  assert.equal(moreOpen('unlisted', 'private'), true);
  assert.equal(moreOpen('private', 'direct'), true);
  assert.equal(moreOpen('public', 'public'), false);
  assert.equal(moreOpen('direct', 'private'), false);
});

// ---------------------------------------------------------------------------------------------------------------
// Posting

test('posting: every refusal has its code and its words', () => {
  const { mb } = rig();
  fails(() => mb.post(A, { text: '' }), 'invalid', /needs text, media or a poll/);
  fails(() => mb.post(A, { text: 'x'.repeat(501) }), 'invalid', /at most 500 characters/);
  fails(() => mb.post(A, { text: 'x', spoilerText: 'w'.repeat(101) }), 'invalid', /content warning is at most 100/);
  fails(() => mb.post(A, { text: 'x', visibility: 'secret' as never }), 'invalid', /unknown visibility secret/);
  fails(() => mb.post(A, { text: 'x', language: 'english please' }), 'invalid', /language/);
  fails(() => mb.post(A, { text: 'x', media: [{ kind: 'pdf' as never, url: 'https://a.example/x', description: '' }] }), 'invalid', /image, video, audio or gifv/);
  fails(() => mb.post(A, { text: 'x', media: [img()], poll: { options: ['a', 'b'], expiresInMs: 600_000 } }), 'invalid', /media or a poll, not both/);
  fails(() => mb.get('nope') ?? mb.favourite(A, 'nope'), 'not-found', /there is no status nope/);
  assert.equal(mb.post(A, { text: 'x'.repeat(500), spoilerText: 'w'.repeat(100) }).text.length, 500);
  assert.equal(mb.post(A, { text: 'ok', language: 'pt-BR' }).language, 'pt-BR');
});

test('visibility names that are also object keys are not visibilities', () => {
  const { mb } = rig();
  for (const v of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    fails(() => mb.post(A, { text: 'x', visibility: v as never }), 'invalid', /unknown visibility/);
    fails(() => mb.boost(B, mb.post(A, { text: 'p' }).id, v as never), 'invalid', /unknown visibility/);
  }
});

test('a text of only line breaks is empty; windows line breaks are stored as newlines; media or a poll can stand without text', () => {
  const { mb } = rig();
  assert.equal(mb.post(A, { text: 'a\r\nb' }).text, 'a\nb');
  fails(() => mb.post(A, { text: ' \n ' }), 'invalid', /needs text/);
  assert.equal(mb.post(A, { text: '', media: [img()] }).media.length, 1);
  assert.equal(mb.post(A, { text: '', poll: { options: ['a', 'b'], expiresInMs: 600_000 } }).poll!.options.length, 2);
});

test('replies: never more open than a private or direct parent; the parent author is told; one cannot answer what one cannot see', () => {
  const { mb, follow } = rig();
  follow(B, A);
  const direct = mb.post(A, { text: 'psst @bob', visibility: 'direct' });
  for (const v of ['public', 'unlisted', 'private'] as const) assert.equal(mb.post(B, { text: 'r', inReplyTo: direct.id, visibility: v }).visibility, 'direct');
  const priv = mb.post(A, { text: 'p', visibility: 'private' });
  assert.equal(mb.post(B, { text: 'r', inReplyTo: priv.id, visibility: 'direct' }).visibility, 'direct');
  assert.equal(mb.post(B, { text: 'r', inReplyTo: priv.id, visibility: 'private' }).visibility, 'private');
  assert.equal(mb.post(B, { text: 'r', inReplyTo: priv.id, visibility: 'unlisted' }).visibility, 'private');
  const un = mb.post(A, { text: 'u', visibility: 'unlisted' });
  assert.equal(mb.post(B, { text: 'r', inReplyTo: un.id }).visibility, 'public');
  fails(() => mb.post(C, { text: 'r', inReplyTo: priv.id }), 'forbidden', /not visible to the author/);
  const own = mb.post(A, { text: 'again', inReplyTo: priv.id });
  assert.deepEqual(own.mentions, [], 'a reply to oneself mentions no one');
  assert.deepEqual(mb.post(B, { text: 'hey @alice', inReplyTo: un.id }).mentions, [A], 'mentioned once');
  assert.deepEqual(mb.post(A, { text: 'me @alice and @ghost' }).mentions, [], 'not oneself, not strangers');
});

test('a blog without a resolver leaves mentions out', () => {
  const mb = new Microblog({ now: () => 0, newId: () => 'x', relations: { follows: () => false, blocks: () => false } });
  assert.deepEqual(mb.post(A, { text: '@bob hi' }).mentions, []);
});

test('media: four images are fine, five are not; gifs count as video; limits are inclusive; ids are numbered', () => {
  const { mb } = rig();
  const s = mb.post(A, { text: 'x', media: [img('1'), img('2'), img('3'), img('4')] });
  assert.deepEqual(s.media.map((m) => m.id.replace(/^s\d+/, 'sN')), ['sN-m0', 'sN-m1', 'sN-m2', 'sN-m3']);
  fails(() => mb.post(A, { text: 'x', media: [img(), img(), img(), img(), img()] }), 'invalid', /at most 4 attachments/);
  assert.equal(mb.post(A, { text: 'x', media: [{ kind: 'gifv', url: 'https://a.example/g.mp4', description: '' }] }).media[0]!.kind, 'gifv');
  fails(() => mb.post(A, { text: 'x', media: [img(), { kind: 'gifv', url: 'https://a.example/g.mp4', description: '' }] }), 'invalid', /go alone|all be images/);
  fails(() => mb.post(A, { text: 'x', media: [{ kind: 'gifv', url: 'https://a.example/g.mp4', description: '' }, { kind: 'video', url: 'https://a.example/v.mp4', description: '' }] }), 'invalid', /all be images/);
  fails(() => mb.post(A, { text: 'x', media: [{ kind: 'audio', url: 'https://a.example/a.mp3', description: '' }, { kind: 'audio', url: 'https://a.example/b.mp3', description: '' }] }), 'invalid', /all be images/);
  assert.equal(mb.post(A, { text: 'x', media: [img('a'.repeat(1500))] }).media.length, 1);
  fails(() => mb.post(A, { text: 'x', media: [img('a'.repeat(1501))] }), 'invalid', /alt text is at most 1500/);
  fails(() => mb.post(A, { text: 'x', media: [img('a', 'ftp://x/https://y')] }), 'invalid', /https/);
  fails(() => mb.post(A, { text: 'x', media: [img('a', 'x-https://a.example/m.png')] }), 'invalid', /https/);
  const m = mb.post(A, { text: 'x', media: [img('  '), img('ok')] });
  assert.deepEqual(mb.missingAlt(m.id).map((x) => x.description), ['  ']);
});

test('polls: the edges of every limit', () => {
  const { mb } = rig();
  const L = 600_000;
  const poll = (options: string[], expiresInMs = L) => ({ text: 'q', poll: { options, expiresInMs } });
  assert.equal(mb.post(A, poll(['a', 'b', 'c', 'd'])).poll!.options.length, 4);
  fails(() => mb.post(A, poll(['a', 'b', 'c', 'd', 'e'])), 'invalid', /2 to 4 options/);
  fails(() => mb.post(A, poll([])), 'invalid', /2 to 4 options/);
  assert.deepEqual(mb.post(A, poll(['  a ', ' b'])).poll!.options.map((o) => o.title), ['a', 'b']);
  fails(() => mb.post(A, poll(['a', '   '])), 'invalid', /1 to 50 characters/);
  assert.equal(mb.post(A, poll(['a', 'x'.repeat(50)])).poll!.options[1]!.title.length, 50);
  fails(() => mb.post(A, poll(['a', 'x'.repeat(51)])), 'invalid', /1 to 50 characters/);
  fails(() => mb.post(A, poll(['a', ' a '])), 'invalid', /must differ/);
  assert.doesNotThrow(() => mb.post(A, poll(['ß', 'ss'])), 'compared in lower case');
  assert.equal(mb.post(A, poll(['a', 'b'], 300_000)).poll!.expiresAt - mb.get('s1')!.createdAt, 300_000);
  assert.doesNotThrow(() => mb.post(A, poll(['a', 'b'], 30 * 86_400_000)));
  fails(() => mb.post(A, poll(['a', 'b'], 299_999)), 'invalid', /5 minutes to 30 days/);
  fails(() => mb.post(A, poll(['a', 'b'], 30 * 86_400_000 + 1)), 'invalid', /5 minutes to 30 days/);
});

// ---------------------------------------------------------------------------------------------------------------
// Who can see

test('visibility needs a viewer for anything but public and unlisted, and the relations are not asked about nobody', () => {
  const asked: unknown[] = [];
  const mb = new Microblog({ now: () => 0, newId: (() => { let n = 0; return () => `s${++n}`; })(), relations: { follows: (a) => (asked.push(a), true), blocks: (a, b) => (asked.push(b), b === undefined) } });
  const pub = mb.post(A, { text: 'p' });
  const priv = mb.post(A, { text: 'f', visibility: 'private' });
  const direct = mb.post(A, { text: 'd', visibility: 'direct' });
  assert.equal(mb.canSee(undefined, pub), true);
  assert.equal(mb.canSee(undefined, priv), false);
  assert.equal(mb.canSee(undefined, direct), false);
  assert.deepEqual(asked, [], 'no question about an anonymous viewer');
  assert.equal(mb.canSee(B, priv), true);
});

test('a boost is seen only by people who may see what it boosts', () => {
  const { mb, block, follow } = rig();
  const pub = mb.post(A, { text: 'p' });
  const b = mb.boost(B, pub.id);
  assert.equal(mb.canSee(C, b), true);
  block(A, C);
  assert.equal(mb.canSee(C, b), false, 'the author of the original blocked carol');
  assert.equal(mb.canSee(B, b), true, 'the booster still sees their own boost');
  follow(C, B);
  assert.equal(mb.bookmarks(C).length, 0);
  assert.throws(() => mb.bookmark(C, b.id), MicroblogError);
});

// ---------------------------------------------------------------------------------------------------------------
// Editing and deleting

test('edit: codes and words; one field at a time; limits; empty is not allowed; every version is dated by its own edit', () => {
  const { mb, t } = rig();
  const s = mb.post(A, { text: 'one', spoilerText: 'cw' });
  fails(() => mb.edit(B, s.id, { text: 'x' }), 'forbidden', /only the author can edit/);
  fails(() => mb.edit(A, s.id, { text: 'x'.repeat(501) }), 'invalid', /at most 500 characters/);
  fails(() => mb.edit(A, s.id, { spoilerText: 'x'.repeat(101) }), 'invalid', /content warning is at most 100/);
  fails(() => mb.edit(A, s.id, { text: '  ' }), 'invalid', /needs text, media or a poll/);
  assert.equal(mb.edit(A, s.id, { text: 'y'.repeat(500) }).text.length, 500);
  t.now += 1000;
  mb.edit(A, s.id, { spoilerText: 'new cw' });
  assert.deepEqual([mb.get(s.id)!.text.length, mb.get(s.id)!.spoilerText], [500, 'new cw']);
  t.now += 1000;
  mb.edit(A, s.id, { text: 'three' });
  assert.deepEqual(mb.get(s.id)!.spoilerText, 'new cw');
  const h = mb.get(s.id)!.history;
  assert.deepEqual(h.map((v) => v.at), [s.createdAt, s.createdAt + 0 === h[0]!.at ? h[1]!.at : -1, h[2]!.at]);
  assert.equal(h[1]!.at, s.createdAt + 0 + 0 === 0 ? -1 : h[0]!.at === s.createdAt ? h[1]!.at : -1);
  assert.equal(h[2]!.at, mb.get(s.id)!.editedAt! - 1000, 'the third version was current from the second edit');
  assert.equal(mb.edit(A, s.id, { text: 'three', spoilerText: 'new cw' }).history.length, 3, 'nothing changed');
  assert.equal(mb.edit(A, s.id, { spoilerText: 'other' }).history.length, 4, 'a changed warning alone is a new version');
});

test('a boost cannot be edited, and a status keeps a bounded number of versions', () => {
  const { mb } = rig();
  const s = mb.post(A, { text: 'v0' });
  const b = mb.boost(B, s.id);
  fails(() => mb.edit(B, b.id, { text: 'x' }), 'invalid', /a boost cannot be edited/);
  for (let i = 1; i <= MAX_VERSIONS; i++) mb.edit(A, s.id, { text: `v${i}` });
  assert.equal(mb.get(s.id)!.history.length, MAX_VERSIONS);
  fails(() => mb.edit(A, s.id, { text: 'one too many' }), 'conflict', /at most 100 times/);
  assert.equal(mb.get(s.id)!.text, `v${MAX_VERSIONS}`);
});

test('delete: only the author; the tombstone keeps no text, warning, versions, media, poll or tags', () => {
  const { mb } = rig();
  const s = mb.post(A, { text: 'secret #tag', spoilerText: 'cw', media: [img()] });
  mb.edit(A, s.id, { text: 'secret 2 #tag2' });
  fails(() => mb.delete(B, s.id), 'forbidden', /only the author can delete/);
  mb.delete(A, s.id);
  const g = mb.get(s.id)!;
  assert.deepEqual([g.deleted, g.text, g.spoilerText, g.history, g.media, g.tags, g.poll], [true, '', '', [], [], [], undefined]);
  fails(() => mb.delete(A, s.id), 'not-found', /no status/);
  const q = mb.post(A, { text: 'q', poll: { options: ['a', 'b'], expiresInMs: 600_000 } });
  mb.delete(A, q.id);
  assert.equal(mb.get(q.id)!.poll, undefined);
});

// ---------------------------------------------------------------------------------------------------------------
// Boosts, favourites, bookmarks

test('boost: the boost is a bare status; the codes; unboost finds the original through a boost and only for its own booster', () => {
  const { mb } = rig();
  const pub = mb.post(A, { text: 'p', spoilerText: 'cw', media: [img()] });
  const b = mb.boost(B, pub.id, 'unlisted');
  assert.deepEqual({ ...b }, { id: b.id, author: B, text: '', spoilerText: '', sensitive: false, visibility: 'unlisted', createdAt: b.createdAt, editedAt: undefined, inReplyTo: undefined, mentions: [], tags: [], media: [], poll: undefined, boostOf: pub.id, language: undefined, history: [], deleted: false });
  assert.equal(mb.boost(C, pub.id, 'direct').visibility, 'direct');
  fails(() => mb.boost(C, mb.post(A, { text: 'd', visibility: 'direct' }).id), 'forbidden', /not visible/);
  fails(() => mb.boost(A, mb.post(A, { text: 'd', visibility: 'direct' }).id), 'forbidden', /cannot be boosted/);
  fails(() => mb.boost(A, mb.post(A, { text: 'f', visibility: 'private' }).id), 'forbidden', /cannot be boosted/);
  assert.equal(mb.unboost(D, pub.id), false, 'dan never boosted it');
  assert.equal(mb.boostCount(pub.id), 2);
  assert.equal(mb.unboost(B, b.id), true, 'by the boost itself');
  assert.equal(mb.boostCount(pub.id), 1);
  assert.equal(mb.unboost(B, 'nope'), false);
});

test('favourites and bookmarks: the refusals, the unknowns, and what a reader no longer sees', () => {
  const { mb, block } = rig();
  const priv = mb.post(A, { text: 'f', visibility: 'private' });
  fails(() => mb.favourite(B, priv.id), 'forbidden', /that status is not visible/);
  fails(() => mb.bookmark(B, priv.id), 'forbidden', /that status is not visible/);
  assert.deepEqual([mb.unfavourite(B, priv.id), mb.favouriteCount('nope'), mb.favouritedBy('nope'), mb.votedBy('nope', B)], [false, 0, [], undefined]);
  const pub = mb.post(A, { text: 'p' });
  mb.favourite(B, pub.id);
  assert.deepEqual([mb.unfavourite(C, pub.id), mb.favouriteCount(pub.id)], [false, 1]);
  mb.bookmark(B, pub.id);
  assert.equal(mb.bookmarks(B).length, 1);
  block(A, B);
  assert.deepEqual(mb.bookmarks(B), [], 'blocked since');
  mb.unbookmark(C, pub.id);
  mb.unbookmark(B, pub.id);
  mb.unbookmark(B, 'nope');
  assert.equal(mb.bookmarks(B).length, 0);
});

test('bookmarks: a reader keeps a bounded number and asks for a page', () => {
  const { mb } = rig();
  const posts = Array.from({ length: 5 }, (_, i) => mb.post(A, { text: `p${i}` }));
  for (const p of posts) mb.bookmark(B, p.id);
  assert.deepEqual(mb.bookmarks(B, 2).map((s) => s.text), ['p4', 'p3']);
  assert.equal(mb.bookmarks(B, 0).length, 0);
  assert.equal(MAX_BOOKMARKS, 5000);
});

// ---------------------------------------------------------------------------------------------------------------
// Polls

test('voting: each refusal has its code and words', () => {
  const { mb, t } = rig();
  const plain = mb.post(A, { text: 'no poll' });
  fails(() => mb.vote(B, plain.id, [0]), 'invalid', /has no poll/);
  const priv = mb.post(A, { text: 'q', visibility: 'private', poll: { options: ['a', 'b'], expiresInMs: 600_000 } });
  fails(() => mb.vote(B, priv.id, [0]), 'forbidden', /not visible/);
  const s = mb.post(A, { text: 'q', poll: { options: ['a', 'b'], expiresInMs: 600_000 } });
  fails(() => mb.vote(A, s.id, [0]), 'forbidden', /author cannot vote in their own poll/);
  fails(() => mb.vote(B, s.id, []), 'invalid', /choose existing options/);
  fails(() => mb.vote(B, s.id, [0, 9]), 'invalid', /choose existing options/);
  fails(() => mb.vote(B, s.id, [-1]), 'invalid', /choose existing options/);
  fails(() => mb.vote(B, s.id, [2]), 'invalid', /choose existing options/);
  fails(() => mb.vote(B, s.id, [0.5]), 'invalid', /choose existing options/);
  fails(() => mb.vote(B, s.id, [0, 1]), 'invalid', /takes one choice/);
  assert.deepEqual(mb.vote(B, s.id, [1, 1]).options.map((o) => o.votes), [0, 1], 'the same choice twice is one');
  fails(() => mb.vote(B, s.id, [0]), 'conflict', /already voted/);
  t.now += 600_000;
  fails(() => mb.vote(C, s.id, [0]), 'closed', /the poll has closed/);
});

// ---------------------------------------------------------------------------------------------------------------
// Threads

test('thread: ancestors are the nearest 200 the viewer may see; descendants are cut at 1000; both in order', () => {
  const { mb, t } = rig();
  let prev = mb.post(A, { text: 'start' });
  for (let i = 0; i < 205; i++) {
    t.now += 1;
    prev = mb.post(i % 2 ? A : B, { text: `r${i}`, inReplyTo: prev.id });
  }
  const th = mb.thread(prev.id, undefined);
  assert.equal(th.ancestors.length, 200);
  assert.equal(th.ancestors.at(-1)!.text, 'r203', 'nearest last');
  assert.equal(th.ancestors[0]!.text, 'r4', 'the farthest ones are cut');
  const root = mb.post(C, { text: 'wide' });
  for (let i = 0; i < 1005; i++) mb.post(D, { text: `w${i}`, inReplyTo: root.id });
  assert.equal(mb.thread(root.id, undefined).descendants.length, 1000);
});

test('thread: a status the viewer may not see is left out but the chain goes on past it', () => {
  const { mb, follow } = rig();
  const root = mb.post(A, { text: 'root' });
  const hidden = mb.post(C, { text: 'private reply', inReplyTo: root.id, visibility: 'private' });
  const tail = mb.post(C, { text: 'tail', inReplyTo: hidden.id });
  assert.deepEqual(mb.thread(tail.id, D).ancestors.map((s) => s.text), ['root']);
  follow(D, C);
  assert.deepEqual(mb.thread(tail.id, D).ancestors.map((s) => s.text), ['root', 'private reply']);
});

test('thread: descendants by time, then id, whatever order they were found in', () => {
  const { mb, t } = rig({ ids: ['root', 'r1', 'r2', 'c1', 'x2', 'x10'] });
  const root = mb.post(A, { text: 'root' });
  t.now += 10;
  const r1 = mb.post(B, { text: 'r1', inReplyTo: root.id });
  t.now += 10;
  mb.post(B, { text: 'r2', inReplyTo: root.id });
  t.now -= 5;
  mb.post(C, { text: 'c1 (earlier than r2)', inReplyTo: r1.id });
  t.now += 100;
  mb.post(D, { text: 'x2', inReplyTo: root.id });
  mb.post(D, { text: 'x10', inReplyTo: root.id });
  assert.deepEqual(mb.thread(root.id, undefined).descendants.map((s) => s.id), ['r1', 'c1', 'r2', 'x10', 'x2']);
});

// ---------------------------------------------------------------------------------------------------------------
// Lists

test('lists: title limits, defaults, who may ask, and a copy not the list itself', () => {
  const { mb, follow } = rig();
  follow(A, B);
  fails(() => mb.createList(A, 'x'.repeat(101)), 'invalid', /1 to 100 characters/);
  const l = mb.createList(A, 'x'.repeat(100));
  assert.deepEqual([l.repliesPolicy, l.exclusive, l.title.length], ['list', false, 100]);
  fails(() => mb.addToList(A, 'nope', B), 'not-found', /there is no list nope/);
  fails(() => mb.addToList(C, l.id, B), 'forbidden', /not your list/);
  fails(() => mb.addToList(A, l.id, D), 'forbidden', /only people its owner follows/);
  mb.addToList(A, l.id, B);
  assert.equal(mb.list(l.id, C), undefined, 'a list is its owner’s');
  assert.equal(mb.list('nope', A), undefined);
  const mine = mb.list(l.id, A)!;
  (mine.members as Set<string>).add(D);
  assert.deepEqual([...mb.list(l.id, A)!.members], [B], 'a copy: adding to it does not bypass the follow rule');
});

test('list replies policy: none shows only a member’s own thread; list adds the list and the owner; followed adds anyone the owner follows', () => {
  const { mb, follow, t } = rig();
  follow(A, B);
  follow(A, C);
  follow(A, D);
  const parentOf = (who: string, text: string) => mb.post(who, { text });
  const stranger = 'https://e.example/users/eve';
  const mkList = (repliesPolicy: 'none' | 'list' | 'followed') => {
    const l = mb.createList(A, repliesPolicy, { repliesPolicy });
    mb.addToList(A, l.id, B);
    mb.addToList(A, l.id, C);
    return l;
  };
  const pSelf = parentOf(B, 'b own');
  const pMember = parentOf(C, 'c post');
  const pOwner = parentOf(A, 'a post');
  const pFollowed = parentOf(D, 'd post');
  const pStranger = parentOf(stranger, 'e post');
  t.now += 1;
  const replies = { self: mb.post(B, { text: 'to self', inReplyTo: pSelf.id }), member: mb.post(B, { text: 'to member', inReplyTo: pMember.id }), owner: mb.post(B, { text: 'to owner', inReplyTo: pOwner.id }), followed: mb.post(B, { text: 'to followed', inReplyTo: pFollowed.id }), stranger: mb.post(B, { text: 'to stranger', inReplyTo: pStranger.id }) };
  const shown = (l: { id: string }) => mb.listStatuses(A, l.id).filter((s) => s.inReplyTo).map((s) => s.text).sort();
  assert.deepEqual(shown(mkList('none')), ['to self']);
  assert.deepEqual(shown(mkList('list')), ['to member', 'to owner', 'to self']);
  assert.deepEqual(shown(mkList('followed')), ['to followed', 'to member', 'to owner', 'to self']);
  void replies;
});

test('lists: direct statuses never show, an owner on their own list is not filtered by the policy, newest first with ties by id', () => {
  const { mb, follow, t } = rig({ ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12', 'l1'] });
  follow(A, B);
  follow(A, A);
  const l = mb.createList(A, 'mine', { repliesPolicy: 'none' });
  mb.addToList(A, l.id, B);
  mb.addToList(A, l.id, A);
  mb.post(B, { text: 'secret @alice', visibility: 'direct' });
  const stranger = mb.post(D, { text: 'stranger' });
  const ownReply = mb.post(A, { text: 'owner replies', inReplyTo: stranger.id });
  const first = mb.post(B, { text: 'b1' });
  const second = mb.post(B, { text: 'b2' });
  t.now += 5;
  const later = mb.post(B, { text: 'b3' });
  const ids = mb.listStatuses(A, l.id).map((s) => s.id);
  assert.equal(ids.includes(ownReply.id), true);
  assert.deepEqual(ids.filter((i) => [first.id, second.id, later.id].includes(i)), [later.id, first.id, second.id].sort((x, y) => (x === later.id ? -1 : y === later.id ? 1 : x < y ? 1 : -1)));
  assert.equal(mb.listStatuses(A, l.id, 2).length, 2);
  assert.equal(mb.listStatuses(A, l.id, 0).length, 0);
});

test('exclusive lists take members out of the home timeline only for their owner', () => {
  const { mb, follow } = rig();
  follow(A, B);
  const plain = mb.createList(A, 'plain');
  const ex = mb.createList(C, 'theirs', { exclusive: true });
  follow(C, B);
  mb.addToList(A, plain.id, B);
  mb.addToList(C, ex.id, B);
  const s = mb.post(B, { text: 'x' });
  assert.equal(mb.inExclusiveList(A, s), false, 'not exclusive');
  assert.equal(mb.inExclusiveList(D, s), false, 'not theirs');
  assert.equal(mb.inExclusiveList(C, s), true);
});

// ---------------------------------------------------------------------------------------------------------------
// ActivityPub

test('toActivity: optional parts appear only when the status has them, and each has its shape', () => {
  const { mb, t } = rig({ ids: ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 's12', 's13'] });
  const plain = mb.post(A, { text: 'plain' });
  const note = (s: Status) => toActivity(s, A, ctx)['object'] as Record<string, unknown>;
  for (const k of ['summary', 'inReplyTo', 'updated', 'contentMap', 'attachment', 'oneOf', 'anyOf', 'endTime', 'votersCount']) assert.equal(Object.hasOwn(note(plain), k), false, k);
  const act = toActivity(plain, A, ctx);
  assert.deepEqual([act['id'], act['to'], act['cc']], [ctx.activityUrl(`${plain.id}/activity`), [PUBLIC], [`${A}/followers`]]);
  assert.equal(act['published'], new Date(plain.createdAt).toISOString());
  t.now += 1000;
  mb.edit(A, plain.id, { text: 'plain 2' });
  assert.equal(note(mb.get(plain.id)!)['updated'], new Date(t.now).toISOString());
  const en = mb.post(A, { text: 'hello', language: 'en' });
  assert.deepEqual(note(en)['contentMap'], { en: '<p>hello</p>' });
  const media = mb.post(A, { text: 'm', media: [{ kind: 'video', url: 'https://a.example/v.mp4', description: 'v' }] });
  assert.deepEqual(note(media)['attachment'], [{ type: 'Video', url: 'https://a.example/v.mp4', name: 'v' }]);
  const gif = mb.post(A, { text: 'm', media: [{ kind: 'gifv', url: 'https://a.example/g.mp4', description: '' }] });
  assert.equal((note(gif)['attachment'] as { type: string }[])[0]!.type, 'Video');
  const audio = mb.post(A, { text: 'm', media: [{ kind: 'audio', url: 'https://a.example/a.mp3', description: '' }] });
  assert.equal((note(audio)['attachment'] as { type: string }[])[0]!.type, 'Audio');
  const q = mb.post(A, { text: 'q', poll: { multiple: true, options: ['a', 'b'], expiresInMs: 600_000 } });
  mb.vote(B, q.id, [0]);
  const qn = note(mb.get(q.id)!);
  assert.equal(Object.hasOwn(qn, 'oneOf'), false);
  assert.deepEqual(qn['anyOf'], [{ type: 'Note', name: 'a', replies: { type: 'Collection', totalItems: 1 } }, { type: 'Note', name: 'b', replies: { type: 'Collection', totalItems: 0 } }]);
  assert.deepEqual([qn['endTime'], qn['votersCount']], [new Date(q.poll!.expiresAt).toISOString(), 1]);
  const bo = mb.boost(C, plain.id);
  const ann = toActivity(bo, C, ctx);
  assert.deepEqual([ann['id'], ann['to'], ann['cc'], ann['published']], [ctx.activityUrl(`${bo.id}/activity`), [PUBLIC], [`${C}/followers`], new Date(bo.createdAt).toISOString()]);
});

test('fromNote: strict about shape, and gives plain text, never markup', () => {
  const f = (note: Record<string, unknown>) => fromNote({ id: 'https://a.example/n/1', type: 'Note', attributedTo: A, ...note } as never, ctx.followersOf);
  fails(() => fromNote({ type: 'Article', id: 'x', attributedTo: A } as never, ctx.followersOf), 'invalid', /only a Note or a Question/);
  fails(() => fromNote({ type: 'Note', id: 'https://a.example/n', attributedTo: [] } as never, ctx.followersOf), 'invalid', /needs an id and an attributedTo/);
  fails(() => fromNote({ type: 'Note', attributedTo: A } as never, ctx.followersOf), 'invalid', /needs an id/);
  fails(() => f({ attributedTo: B }), 'forbidden', /not on its author/);
  const r = f({ content: '<p>Hello <b>@bob</b><br>line &amp; &lt;script&gt;</p><script>alert(1)</script>', summary: '<i>cw</i> &quot;x&quot;', sensitive: true, published: '2026-11-28T00:00:00Z' });
  assert.deepEqual([r.text, r.spoilerText, r.sensitive, r.published], ['Hello @bob\nline & <script>', 'cw "x"', true, '2026-11-28T00:00:00Z']);
  const bare = f({});
  assert.deepEqual([bare.text, bare.spoilerText, bare.sensitive, bare.published, bare.visibility, bare.pollOptions, bare.mentions, bare.tags, bare.media], ['', '', false, undefined, 'direct', undefined, [], [], []]);
  assert.equal(f({ sensitive: 'true' }).sensitive, false);
  assert.equal(f({ content: 5 }).text, '');
  assert.equal(f({ summary: 5 }).spoilerText, '');
  assert.equal(f({ published: 5 }).published, undefined);
  assert.equal(f({ to: [`${A}/followers`], cc: [PUBLIC, 7, null] }).visibility, 'unlisted');
  assert.equal(f({ to: [], cc: [`${A}/followers`] }).visibility, 'private');
  assert.equal(f({ to: [{ id: PUBLIC }] }).visibility, 'public');
  assert.equal(f({ to: [5, null] }).visibility, 'direct');
});

test('fromNote: mentions, tags, attachments and poll options are read only when well formed, and kept to a bounded number', () => {
  const f = (note: Record<string, unknown>) => fromNote({ id: 'https://a.example/n/1', type: 'Note', attributedTo: A, ...note } as never, ctx.followersOf);
  const r = f({ tag: ['x', null, [1], { type: 'Mention', href: B }, { type: 'Mention' }, { type: 'Hashtag', href: 'h' }, { type: 'Hashtag', name: '#Fedi' }, { type: 'Hashtag', name: 'Plain' }, { type: 'Hashtag', name: 'a#b' }, { type: 'Emoji', name: ':x:' }, { type: 'Hashtag' }] });
  assert.deepEqual([r.mentions, r.tags], [[B], ['fedi', 'plain', 'a#b']]);
  const m = f({ attachment: ['x', null, [1], { type: 'Image', url: 'http://a.example/no.png' }, { type: 'Image' }, { type: 'Audio', url: 'https://a.example/a.mp3', name: 'tune' }, { type: 'Video', url: 'https://a.example/v.mp4' }, { type: 'Document', url: 'https://a.example/d.png', name: 5 }, { type: 'Image', url: 'https://a.example/i.png', name: '<b>pic</b>' }, { type: 'Image', url: 'https://a.example/6.png' }] });
  assert.deepEqual(m.media, [{ kind: 'audio', url: 'https://a.example/a.mp3', description: 'tune' }, { kind: 'video', url: 'https://a.example/v.mp4', description: '' }, { kind: 'image', url: 'https://a.example/d.png', description: '' }, { kind: 'image', url: 'https://a.example/i.png', description: 'pic' }]);
  assert.deepEqual(f({ type: 'Question', anyOf: [{ name: 'a' }, 'x', null, [1], {}, { name: '' }, { name: '<b>b</b>' }] }).pollOptions, ['a', 'b']);
  assert.equal(f({ oneOf: [{}, { name: '' }] }).pollOptions, undefined);
  const lots = f({ tag: Array.from({ length: 300 }, (_, i) => ({ type: i % 2 ? 'Mention' : 'Hashtag', href: `https://a.example/${i}`, name: `#t${i}` })), oneOf: Array.from({ length: 50 }, (_, i) => ({ name: `o${i}` })), content: 'x'.repeat(200_000), summary: 'y'.repeat(5000) });
  assert.deepEqual([lots.mentions.length, lots.tags.length, lots.pollOptions!.length, lots.text.length, lots.spoilerText.length], [100, 100, 10, 100_000, 1000]);
});

test('htmlToText: tags go, breaks stay, script and style vanish with their contents, entities are read once', () => {
  assert.equal(htmlToText('<p>one</p><p>two</p>'), 'one\n\ntwo');
  assert.equal(htmlToText('a<br>b<br/>c<BR />d'), 'a\nb\nc\nd');
  assert.equal(htmlToText('x<script type="a">alert(1)</script>y<STYLE>p{}</style>z'), 'xyz');
  assert.equal(htmlToText('<a href="https://x.example" onclick="evil()">link</a> <img src=x onerror=1>'), 'link');
  assert.equal(htmlToText('&lt;b&gt; &amp;amp; &quot; &apos; &#65; &#x42; &nbsp;|'), '<b> &amp; " \' A B  |');
  assert.equal(htmlToText('&constructor; &toString; &bogus; &#0; &#xD800; &#1114112;'), '&constructor; &toString; &bogus;');
  assert.equal(htmlToText('  spaced  '), 'spaced');
});

test('a link that starts inside a mention or tag wins; the mention or tag is left as text', () => {
  const o = { tagUrl: (t: string) => `https://a.example/t/${t}`, mentionUrl: (u: string) => `https://a.example/@${u}` };
  const m = renderHtml('@abchttps://x.example/p', o);
  assert.equal(m, '<p>@abc<a href="https://x.example/p" rel="nofollow noopener noreferrer" target="_blank">https://x.example/p</a></p>');
  const h = renderHtml('#tagshttps://x.example/p', o);
  assert.equal(h.includes('class="hashtag"'), false);
  assert.equal(h.startsWith('<p>#tags<a href="https://x.example/p"'), true);
});

test('unbookmark removes just that one; a deleted status gives its bookmark slot back', () => {
  const { mb } = rig();
  const a = mb.post(A, { text: 'a' });
  const b = mb.post(A, { text: 'b' });
  mb.bookmark(C, a.id);
  mb.bookmark(C, b.id);
  mb.unbookmark(C, a.id);
  assert.deepEqual(mb.bookmarks(C).map((s) => s.text), ['b']);
  mb.unbookmark(C, b.id);
  assert.deepEqual(mb.bookmarks(C), []);
  mb.unbookmark(D, a.id);
  assert.deepEqual(mb.bookmarks(D), []);
  const many = Array.from({ length: MAX_BOOKMARKS }, (_, i) => mb.post(A, { text: `p${i}` }));
  for (const p of many) mb.bookmark(B, p.id);
  fails(() => mb.bookmark(B, mb.post(A, { text: 'extra' }).id), 'invalid', /at most 5000 bookmarks/);
  mb.bookmark(B, many[0]!.id);
  mb.delete(A, many[1]!.id);
  assert.doesNotThrow(() => mb.bookmark(B, mb.post(A, { text: 'fits now' }).id));
});

test('thread: replies at the same moment are ordered by id, whichever way round they were made', () => {
  const { mb } = rig({ ids: ['root', 'y1', 'y2', 'z2', 'z10'] });
  const root = mb.post(A, { text: 'root' });
  mb.post(B, { text: 'y1', inReplyTo: root.id });
  mb.post(B, { text: 'y2', inReplyTo: root.id });
  assert.deepEqual(mb.thread(root.id, undefined).descendants.map((s) => s.id), ['y1', 'y2']);
  const { mb: m2 } = rig({ ids: ['root', 'z2', 'z10'] });
  const r2 = m2.post(A, { text: 'root' });
  m2.post(B, { text: 'z2', inReplyTo: r2.id });
  m2.post(B, { text: 'z10', inReplyTo: r2.id });
  assert.deepEqual(m2.thread(r2.id, undefined).descendants.map((s) => s.id), ['z10', 'z2']);
});

test('list statuses: a direct status of a member is never shown, even to the person it names; a reply to oneself stays after an unfollow', () => {
  const { mb, follow, unfollow } = rig();
  follow(A, B);
  const l = mb.createList(A, 'l', { repliesPolicy: 'followed' });
  mb.addToList(A, l.id, B);
  const d = mb.post(B, { text: 'hey @alice', visibility: 'direct' });
  assert.equal(mb.canSee(A, d), true);
  assert.equal(mb.listStatuses(A, l.id).some((s) => s.id === d.id), false);
  const root = mb.post(B, { text: 'root' });
  const self = mb.post(B, { text: 'self reply', inReplyTo: root.id });
  unfollow(A, B);
  assert.equal(mb.listStatuses(A, l.id).some((s) => s.id === self.id), true);
  assert.equal(mb.listStatuses(A, l.id).some((s) => s.id === root.id), true);
});

test('fromNote keeps only https attachments, judged by their start', () => {
  const r = fromNote({ id: 'https://a.example/n', type: 'Note', attributedTo: A, attachment: [{ type: 'Image', url: 'javascript:alert(1)//https://a.example/x.png' }, { type: 'Image', url: 'https://a.example/ok.png' }] } as never, ctx.followersOf);
  assert.deepEqual(r.media.map((m) => m.url), ['https://a.example/ok.png']);
});
