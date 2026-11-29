import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Reputation, SpamConfigError, SpamScorer, entropy, explain, extractLinks, identities, mixedScriptWords, networkOf } from './index.ts';
import type { Config, Hit, Rule, Submission } from './index.ts';

const DAY = 86_400_000;
const make = (c: Config = {}) => {
  const clock = { now: 10 * DAY };
  const scorer = new SpamScorer({ honeypots: ['website_url'], words: { viagra: 50, 'free money': 30 }, now: () => clock.now, velocity: {}, ...c });
  return { scorer, clock };
};
const human: Submission = { kind: 'comment', content: 'Thanks for the clear write-up, the second example helped me fix my build.', renderedAt: 0, submittedAt: 45_000, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/126.0' };
const rules = (r: { hits: readonly Hit[] }) => r.hits.map((h) => h.rule);
const points = (r: { hits: readonly Hit[] }, rule: string) => r.hits.filter((h) => h.rule === rule).reduce((n, h) => n + h.points, 0);

test('an ordinary comment scores nothing and is accepted', () => {
  const { scorer } = make();
  const r = scorer.score(human);
  assert.deepEqual({ score: r.score, verdict: r.verdict, hits: r.hits }, { score: 0, verdict: 'accept', hits: [] });
  assert.equal(explain(r), 'Accepted (score 0): nothing looked wrong.');
});

test('a filled honeypot is decisive: nothing, not even a long good record, outweighs it', () => {
  const { scorer } = make();
  for (let i = 0; i < 20; i++) scorer.feedback({ ...human, userId: 'ana' }, 'ham');
  const r = scorer.score({ ...human, userId: 'ana', signedIn: true, fields: { website_url: 'http://spam.example', other: 'x' } });
  assert.equal(r.decisive, true);
  assert.equal(r.verdict, 'reject');
  assert.equal(r.hits[0]?.rule, 'honeypot');
  assert.equal(r.hits[0]?.detail, 'the hidden field "website_url" was filled in');
  assert.equal(scorer.score({ ...human, content: 'A different and entirely ordinary comment that nobody has sent before.', fields: { website_url: '   ' } }, { dryRun: true }).verdict, 'accept', 'blank is not filled');
});

test('forms come back too fast, before they were shown, stale, or with no record at all', () => {
  const { scorer } = make();
  const at = (renderedAt: number | undefined, submittedAt: number | undefined) => points(scorer.score({ ...human, ...(renderedAt !== undefined ? { renderedAt } : { renderedAt: undefined as never }), submittedAt: submittedAt as never }, { dryRun: true }), 'fill-time');
  assert.equal(at(1000, 1500), 45);
  assert.equal(at(1000, 3000), 30);
  assert.equal(at(1000, 4000), 0, 'exactly the minimum is a person');
  assert.equal(at(1000, 60_000), 0);
  assert.equal(at(5000, 1000), 25);
  assert.equal(at(0, 2 * DAY), 10);
  assert.equal(at(undefined, undefined), 10);
  assert.equal(points(scorer.score({ content: 'x' }), 'fill-time'), 0, 'no kind, no expectation');
});

test('links are counted, weighed against the words, and checked for tricks', () => {
  const { scorer } = make();
  const s = (content: string) => scorer.score({ ...human, content }, { dryRun: true });
  assert.equal(points(s('See https://a.example and https://b.example for details of the design.'), 'links'), 0);
  const five = s('buy http://a.example http://b.example http://c.example http://d.example http://e.example');
  assert.equal(points(five, 'links'), 24, 'three more than allowed, 8 each');
  assert.equal(points(five, 'link-share'), 15);
  assert.equal(points(s('Look at https://bit.ly/abc please, it explains the whole thing in full.'), 'link-shortener'), 15);
  assert.equal(points(s('Try http://192.168.4.4/login to see how the page looks when signed in.'), 'link-ip'), 20);
  assert.equal(points(s('Go to http://paypal.com@evil.example/pay to read the full terms of the deal.'), 'link-userinfo'), 25);
  assert.equal(points(s('Visit http://xn--pypal-4ve.com/x to read the full terms of the deal today.'), 'link-punycode'), 15);
  assert.equal(points(s('https://spam.example/buy'), 'link-only'), 25);
  assert.equal(points(s('www.spam.example'), 'link-only'), 25);
  assert.equal(points(s('Visit https://example.org. It is a good read, honestly, from start to end.'), 'link-only'), 0);
  assert.deepEqual(extractLinks('a http://x.example/a?b=1, and www.y.example.').map((l) => l.host), ['x.example', 'www.y.example']);
});

test('weighted words match whole words, ignore case, accents and punctuation, and each counts once', () => {
  const { scorer } = make();
  const s = (content: string) => scorer.score({ ...human, content }, { dryRun: true });
  assert.equal(points(s('Cheap VIAGRA here, cheap viagra there'), 'word'), 50);
  assert.equal(points(s('Cheap Víágra!!!'), 'word'), 50);
  assert.equal(points(s('The Viagrarium opens at noon'), 'word'), 0, 'inside another word is not a match');
  assert.equal(points(s('earn FREE   money, now'), 'word'), 30);
  assert.equal(points(s('free, money is not the point'), 'word'), 30, 'punctuation between words does not hide a phrase');
  assert.equal(points(s('a free lunch and money talks'), 'word'), 0);
});

test('hidden characters, mixed alphabets, shouting, repetition and empty text are each noticed', () => {
  const { scorer } = make();
  const s = (content: string) => scorer.score({ ...human, content }, { dryRun: true });
  assert.equal(points(s('hel​lo wor‌ld'), 'hidden-characters'), 20);
  assert.equal(points(s('hello wor​ld'), 'hidden-characters'), 0, 'one is not enough to judge');
  assert.deepEqual(mixedScriptWords('Visit pаypal now, Привет and hello'), ['pаypal']);
  assert.equal(points(s('log in to pаypal today'), 'mixed-scripts'), 25);
  assert.equal(points(s('Привет, как дела у вас сегодня'), 'mixed-scripts'), 0, 'a whole Cyrillic text is fine');
  assert.equal(points(s('BUY NOW BEST PRICES GUARANTEED TODAY ONLY'), 'shouting'), 10);
  assert.equal(points(s('WOW!!!!!!!!!!!!! amazing'), 'repetition'), 10);
  assert.equal(points(s('   '), 'empty'), 10);
  assert.equal(points(s('x'.repeat(30_000)), 'oversized'), 15);
});

test('email addresses from throw-away domains, random names and links as names are scored', () => {
  const { scorer } = make();
  const s = (extra: Partial<Submission>) => scorer.score({ ...human, ...extra }, { dryRun: true });
  assert.equal(points(s({ email: 'a@Mailinator.com' }), 'email-disposable'), 30);
  assert.equal(points(s({ email: 'ana.lopez@example.com' }), 'email-random'), 0);
  assert.equal(points(s({ email: 'ana.lopez+news@example.com' }), 'email-random'), 0);
  assert.equal(points(s({ email: 'a8k3j9x2m5q7w1z4@example.com' }), 'email-random'), 15);
  assert.equal(points(s({ email: 'not-an-email' }), 'email'), 20);
  assert.equal(points(s({ email: 'a@b' }), 'email'), 20);
  assert.equal(points(s({ email: 'a@b.co', name: 'http://buy.example' }), 'name-link'), 25);
  assert.equal(s({}).hits.length, 0, 'no email, nothing to check');
  assert.ok(entropy('aaaa') === 0 && entropy('ab') === 1 && entropy('abcd') === 2 && entropy('') === 0);
});

test('a script is not a browser', () => {
  const { scorer } = make();
  const s = (userAgent: string) => points(scorer.score({ ...human, userAgent }, { dryRun: true }), 'user-agent');
  assert.equal(s('curl/8.4.0'), 20);
  assert.equal(s('python-requests/2.31'), 20);
  assert.equal(s('Go-http-client/1.1'), 20);
  assert.equal(s(''), 15);
  assert.equal(s('Mozilla/5.0 (Macintosh) Safari/605.1.15'), 0);
});

// ------------------------------------------------------------ velocity, copies, reputation

test('a burst from one address, one network or one account costs points, and the cost fades as time passes', () => {
  const { scorer, clock } = make({ velocity: { ip: { burst: 2, perSecond: 0.1 }, network: { burst: 3, perSecond: 0.1 }, user: { burst: 2, perSecond: 0.1 } } });
  const send = (ip: string, userId?: string) => scorer.score({ ...human, ip, ...(userId ? { userId } : {}) });
  assert.equal(points(send('203.0.113.7'), 'velocity'), 0);
  assert.equal(points(send('203.0.113.7'), 'velocity'), 0);
  const third = send('203.0.113.7');
  assert.equal(points(third, 'velocity'), 25, 'the address is over; the network has used its third token');
  assert.match(third.hits.find((h) => h.rule === 'velocity')?.detail ?? '', /this address is sending faster than usual \(wait \d+ s\)/);
  assert.equal(points(send('203.0.113.99'), 'velocity'), 20, 'another address on the same /24 trips only the network');
  assert.equal(points(send('198.51.100.1', 'u1'), 'velocity'), 0);
  assert.equal(points(send('198.51.100.2', 'u1'), 'velocity'), 0);
  assert.equal(points(send('198.51.100.3', 'u1'), 'velocity'), 30, 'the account is over');
  clock.now += 60_000;
  assert.equal(points(send('203.0.113.7'), 'velocity'), 0, 'six tokens came back');
});

test('a dry run looks without counting', () => {
  const { scorer } = make({ velocity: { ip: { burst: 1, perSecond: 0.01 } } });
  const s: Submission = { ...human, ip: '203.0.113.7', content: 'The same sentence long enough to be compared with itself later on.' };
  for (let i = 0; i < 5; i++) assert.equal(points(scorer.score(s, { dryRun: true }), 'velocity'), 0);
  assert.equal(points(scorer.score(s), 'velocity'), 0);
  assert.equal(points(scorer.score(s, { dryRun: true }), 'velocity'), 25, 'the real one used the only token');
  assert.equal(points(scorer.score(s, { dryRun: true }), 'duplicate-self'), 15);
});

test('the same text from different senders is copying, within a window; from the same sender, a repeat', () => {
  const { scorer, clock } = make();
  const text = 'Hello friend, I found a great opportunity that you should really look at today.';
  const a = scorer.score({ ...human, content: text, ip: '203.0.113.1' });
  assert.equal(points(a, 'duplicate'), 0);
  const b = scorer.score({ ...human, content: text.toUpperCase().replace(/,/g, ' '), ip: '203.0.113.2' });
  assert.equal(points(b, 'duplicate'), 35, 'case and punctuation do not hide it');
  const c = scorer.score({ ...human, content: text, ip: '203.0.113.3' });
  assert.equal(points(c, 'duplicate'), 45, 'two other senders');
  const again = scorer.score({ ...human, content: text, ip: '203.0.113.3' });
  assert.equal(points(again, 'duplicate-self'), 0, 'others also sent it, so it counts as copying');
  assert.ok(points(again, 'duplicate') > 0);
  clock.now += 2 * 3_600_000;
  assert.equal(points(scorer.score({ ...human, content: text, ip: '203.0.113.9' }), 'duplicate'), 0, 'forgotten after the window');
  assert.equal(points(scorer.score({ ...human, content: 'short', ip: '203.0.113.1' }), 'duplicate'), 0, 'short texts are not compared');
});

test('reputation: a spam history adds points, a clean one removes them, and both fade with time', () => {
  const { scorer, clock } = make();
  const bad: Submission = { ...human, ip: '198.51.100.20' };
  const good: Submission = { ...human, userId: 'ana', ip: '203.0.113.5' };
  assert.equal(points(scorer.score(bad, { dryRun: true }), 'reputation'), 0);
  scorer.feedback(bad, 'spam');
  const one = points(scorer.score(bad, { dryRun: true }), 'reputation');
  assert.ok(one >= 25, `one spam gives ${one}`);
  scorer.feedback(bad, 'spam');
  assert.ok(points(scorer.score(bad, { dryRun: true }), 'reputation') > one);
  for (let i = 0; i < 10; i++) scorer.feedback(good, 'ham');
  const trusted = points(scorer.score(good, { dryRun: true }), 'reputation');
  assert.ok(trusted < 0 && trusted >= -30, `trusted gives ${trusted}`);
  const lone: Submission = { ...human, userId: 'mallory' };
  scorer.feedback(lone, 'spam');
  const before = points(scorer.score(lone, { dryRun: true }), 'reputation');
  assert.equal(before, 25);
  clock.now += 14 * DAY;
  assert.ok(Math.abs(points(scorer.score(lone, { dryRun: true }), 'reputation') - 12.5) < 1, 'one half-life halves it');
  clock.now += 200 * DAY;
  assert.equal(points(scorer.score(bad, { dryRun: true }), 'reputation'), 0, 'a spammer is eventually forgiven');
});

test('someone else on the same network or email domain shares part of the record', () => {
  const { scorer } = make();
  scorer.feedback({ ...human, ip: '198.51.100.20', email: 'x@spamdomain.example', content: 'x' }, 'spam');
  const neighbour = scorer.score({ ...human, ip: '198.51.100.77', email: 'y@spamdomain.example' }, { dryRun: true });
  assert.ok(points(neighbour, 'reputation') > 0);
  assert.match(neighbour.hits.find((h) => h.rule === 'reputation')?.detail ?? '', /net:198\.51\.100\.0\/24/);
  assert.deepEqual(identities({ content: '', userId: 'u', ip: '2001:db8::1', email: 'a@B.co' }), ['user:u', 'ip:2001:db8::1', 'net:2001:0db8:0000:0000::/64', 'domain:b.co']);
});

test('text marked as spam is recognised when it comes back, and cleared when marked as fine', () => {
  const { scorer } = make();
  const s: Submission = { ...human, content: 'Win a free holiday today, simply reply to this message with your details.' };
  scorer.feedback(s, 'spam');
  const r = scorer.score({ ...s, content: s.content.toUpperCase() }, { dryRun: true });
  assert.equal(points(r, 'known-spam'), 80);
  assert.equal(r.verdict, 'reject');
  scorer.feedback(s, 'ham');
  assert.equal(points(scorer.score(s, { dryRun: true }), 'known-spam'), 0);
});

// ------------------------------------------------------------ verdicts and configuration

const fixed = (n: number): Rule => ({ id: 'fixed', check: () => ({ rule: 'fixed', points: n, detail: `fixed ${n}` }) });

test('the thresholds decide accept, review and reject at exactly their boundaries', () => {
  for (const [n, want] of [[0, 'accept'], [29, 'accept'], [30, 'review'], [69, 'review'], [70, 'reject'], [500, 'reject'], [-50, 'accept']] as const) {
    const { scorer } = make({ onlyCustomRules: true, rules: [fixed(n)] });
    const r = scorer.score(human);
    assert.equal(r.verdict, want, `${n}`);
    assert.equal(r.score, Math.max(0, n));
  }
  const strict = make({ onlyCustomRules: true, rules: [fixed(10)], thresholds: { review: 5, reject: 10 } }).scorer.score(human);
  assert.equal(strict.verdict, 'reject');
});

test('configuration is checked, and a custom rule that fails is recorded without stopping the rest', () => {
  assert.throws(() => new SpamScorer({ thresholds: { review: 0, reject: 10 } }), SpamConfigError);
  assert.throws(() => new SpamScorer({ thresholds: { review: 50, reject: 50 } }), SpamConfigError);
  assert.throws(() => new SpamScorer({ rules: [{ id: 'honeypot', check: () => undefined }] }), /listed twice/);
  assert.throws(() => new Reputation(0), SpamConfigError);
  const broken: Rule = { id: 'broken', check: () => { throw new Error('lookup failed'); } };
  const { scorer } = make({ rules: [broken, fixed(40)] });
  const r = scorer.score(human);
  assert.equal(r.verdict, 'review');
  assert.deepEqual(r.hits.map((h) => [h.rule, h.points]), [['fixed', 40], ['broken-error', 0]]);
  assert.match(explain(r), /^Held for review \(score 40\): fixed 40 \(\+40, fixed\)\.$/);
});

test('a spam message is explained in one readable sentence, biggest reason first', () => {
  const { scorer } = make();
  const r = scorer.score({ kind: 'comment', content: 'FREE MONEY!!! buy viagra at https://bit.ly/x now', userAgent: 'curl/8', renderedAt: 0, submittedAt: 500 });
  assert.equal(r.verdict, 'reject');
  assert.deepEqual(rules(r).slice(0, 2), ['word', 'fill-time']);
  assert.match(explain(r), /^Rejected as spam \(score \d+\): contains "viagra" \(\+50, word\); the form came back after 500 ms/);
  assert.match(explain(r), /contains "viagra" \(\+50, word\)/);
});

// ------------------------------------------------------------ helpers and hostile input

test('networks are the /24 of an IPv4 and the /64 of an IPv6, and junk has none', () => {
  assert.equal(networkOf('203.0.113.77'), '203.0.113.0/24');
  assert.equal(networkOf('2001:db8::1'), '2001:0db8:0000:0000::/64');
  assert.equal(networkOf('2001:DB8:1:2:3:4:5:6'), '2001:0db8:0001:0002::/64');
  assert.equal(networkOf('::1'), '0000:0000:0000:0000::/64');
  for (const bad of ['999.1.1.1', '1.2.3', 'zz::1', '1::2::3', '', 'localhost', '1:2:3:4:5:6:7:8:9', '12345::1']) assert.equal(networkOf(bad), undefined, bad);
});

test('huge and hostile texts are handled in bounded time', () => {
  const { scorer } = make();
  const t0 = Date.now();
  const nasty = ['a'.repeat(200_000), 'http://' + 'a.'.repeat(50_000), ('x'.repeat(8) + ' ').repeat(30_000), '​'.repeat(100_000), 'pа'.repeat(50_000), '<a href="' + 'x'.repeat(100_000)];
  for (const content of nasty) {
    const r = scorer.score({ ...human, content }, { dryRun: true });
    assert.ok(['accept', 'review', 'reject'].includes(r.verdict));
  }
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`);
  const r = scorer.score({ ...human, content: 'a'.repeat(200_000) }, { dryRun: true });
  assert.equal(points(r, 'oversized'), 15);
  assert.equal(scorer.score({ ...human, content: 'ok\u0000text with a null', ip: 'not an ip', email: '\u0000@\u0000' }, { dryRun: true }).verdict !== undefined, true);
});

// ------------------------------------------------------------ details the other tests leave open

const SHORTENERS = ['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'cutt.ly', 'rebrand.ly', 'shorturl.at', 'tiny.cc'];
const DISPOSABLE = ['mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com', 'trashmail.com', 'yopmail.com', 'sharklasers.com', 'getnada.com', 'throwawaymail.com', 'maildrop.cc'];
const score = (scorer: SpamScorer, over: Partial<Submission>) => scorer.score({ ...human, ...over }, { dryRun: true });
const hitsOf = (r: { hits: readonly Hit[] }, rule: string) => r.hits.filter((h) => h.rule === rule);

test('every shipped address shortener and throw-away mail domain is known, and ordinary ones are not', () => {
  const { scorer } = make();
  for (const d of SHORTENERS) assert.deepEqual(hitsOf(score(scorer, { content: `Read https://${d}/abc for the details of the full write-up.` }), 'link-shortener').map((h) => [h.points, h.detail]), [[15, `${d} hides where a link goes`]], d);
  for (const d of DISPOSABLE) assert.deepEqual(hitsOf(score(scorer, { email: `x@${d}` }), 'email-disposable').map((h) => [h.points, h.detail]), [[30, `${d} gives out throw-away addresses`]], d);
  const plain = score(scorer, { content: 'Read https://docs.example.org/guide for the details of the full write-up.', email: 'ana@example.org' });
  assert.deepEqual(plain.hits, []);
  const custom = make({ shorteners: ['Short.Example'], disposableDomains: ['Trash.Example'] }).scorer;
  assert.equal(points(score(custom, { content: 'Read https://short.example/a for the details of the full write-up.' }), 'link-shortener'), 15);
  assert.equal(points(score(custom, { content: 'Read https://bit.ly/a for the details of the full write-up.' }), 'link-shortener'), 0);
  assert.equal(points(score(custom, { email: 'a@trash.example' }), 'email-disposable'), 30);
  assert.equal(points(score(custom, { email: 'a@mailinator.com' }), 'email-disposable'), 0);
});

test('every shipped rule id is taken, so a custom rule cannot silently shadow it', () => {
  for (const id of ['honeypot', 'fill-time', 'links', 'words', 'text-shape', 'email', 'user-agent', 'velocity', 'duplicate', 'reputation']) assert.throws(() => new SpamScorer({ rules: [{ id, check: () => undefined }] }), { message: `rule ${id} is listed twice` }, id);
  assert.throws(() => new SpamScorer({ onlyCustomRules: true, rules: [fixed(1), fixed(2)] }), SpamConfigError);
  assert.doesNotThrow(() => new SpamScorer({ onlyCustomRules: true, rules: [{ id: 'honeypot', check: () => undefined }] }));
  assert.deepEqual(make({ onlyCustomRules: true, rules: [fixed(5)] }).scorer.score(human).hits.map((h) => h.rule), ['fixed']);
  assert.deepEqual(make({ onlyCustomRules: true }).scorer.score(human), { score: 0, verdict: 'accept', hits: [], decisive: false });
  assert.throws(() => new SpamScorer({ thresholds: { review: 10, reject: 5 } }), { message: 'the review threshold must be above zero and the reject threshold above it' });
  assert.throws(() => new Reputation(-1), { message: 'a half-life must be more than zero' });
});

test('forms: each kind with no record costs ten, one missing time is enough, and the edges fall on the right side', () => {
  const { scorer } = make();
  const at = (extra: Partial<Submission>) => scorer.score({ content: 'Thanks, that was clear and useful.', userAgent: 'Mozilla/5.0', ...extra }, { dryRun: true });
  for (const kind of ['form', 'signup', 'comment'] as const) assert.deepEqual(hitsOf(at({ kind }), 'fill-time').map((h) => [h.points, h.detail]), [[10, 'there is no record of when the form was shown']], kind);
  assert.deepEqual(hitsOf(at({ kind: 'form', renderedAt: 0 }), 'fill-time').map((h) => h.points), [10]);
  assert.deepEqual(hitsOf(at({ kind: 'form', submittedAt: 9000 }), 'fill-time').map((h) => h.points), [10]);
  assert.deepEqual(hitsOf(at({}), 'fill-time'), []);
  const t = (took: number) => hitsOf(at({ kind: 'form', renderedAt: 1000, submittedAt: 1000 + took }), 'fill-time').map((h) => [h.points, h.detail]);
  assert.deepEqual(t(-1), [[25, 'the form came back before it was shown']]);
  assert.deepEqual(t(0), [[45, 'the form came back after 0 ms; a person needs at least 3000 ms']]);
  assert.deepEqual(t(999)[0]?.[0], 45);
  assert.deepEqual(t(1000)[0]?.[0], 30, 'a third of the minimum is the edge');
  assert.deepEqual(t(2999)[0]?.[0], 30);
  assert.deepEqual(t(3000), []);
  assert.deepEqual(t(DAY), [], 'exactly a day old is still fresh');
  assert.deepEqual(t(DAY + 1), [[10, 'the form is more than a day old']]);
});

test('link counts, shares and wording are exact', () => {
  const { scorer } = make();
  const s = (content: string, cfg?: Config) => (cfg ? make(cfg).scorer : scorer).score({ ...human, content }, { dryRun: true });
  const five = s('buy http://a.example http://b.example http://c.example http://d.example http://e.example');
  assert.deepEqual(hitsOf(five, 'links').map((h) => h.detail), ['5 links; more than 2 is a lot']);
  assert.deepEqual(hitsOf(five, 'link-share').map((h) => h.detail), ['83% of the words are links']);
  assert.deepEqual(hitsOf(s('See http://a.example and http://b.example now.'), 'links'), [], 'exactly the allowed number is not "a lot"');
  assert.deepEqual(hitsOf(s('See http://a.example and http://b.example now.', { maxLinks: 1 }), 'links').map((h) => [h.points, h.detail]), [[8, '2 links; more than 1 is a lot']]);
  assert.deepEqual(hitsOf(s('one two three four five six http://a.example http://b.example'), 'link-share').map((h) => h.detail), ['25% of the words are links']);
  assert.deepEqual(hitsOf(s('see http://a.example now'), 'link-share'), [], 'one link is never a share');
  assert.deepEqual(hitsOf(s('http://a.example http://b.example'), 'link-share').map((h) => h.detail), ['100% of the words are links'], 'two links is enough');
  assert.deepEqual(hitsOf(s('   http://a.example   http://b.example  '), 'link-share').map((h) => h.detail), ['100% of the words are links'], 'space around words is not a word');
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  assert.deepEqual(hitsOf(s(`http://a.example http://b.example http://c.example ${words(17)}`), 'link-share'), [], 'three of twenty is exactly the limit');
  assert.equal(hitsOf(s(`http://a.example http://b.example http://c.example ${words(16)}`), 'link-share').length, 1);
  const long = `http://a.example http://b.example ${'w '.repeat(15_000)}`;
  assert.equal(hitsOf(s(long, { maxLinkShare: 0.00015 }), 'link-share').length, 1, 'only the part that is read is counted');
  assert.deepEqual(extractLinks(`${'a'.repeat(20_000)} http://x.example`), []);
  assert.deepEqual(extractLinks(`http://x.example ${'a'.repeat(20_000)}`).map((l) => l.host), ['x.example']);
});

test('link tricks are each named in words, and ordinary links raise none', () => {
  const { scorer } = make();
  const s = (content: string) => score(scorer, { content });
  assert.deepEqual(s('Read http://docs.example.org/a for the details of the whole thing.').hits, []);
  assert.deepEqual(hitsOf(s('Try http://192.168.4.4/login to see how the page looks when signed in.'), 'link-ip').map((h) => h.detail), ['a link to a bare IP address']);
  assert.deepEqual(hitsOf(s('Try http://1.2.3.4.example.com/login to see how the page looks when signed in.'), 'link-ip'), []);
  assert.deepEqual(hitsOf(s('Try http://example.com/1.2.3.4 to see how the page looks when signed in today.'), 'link-ip'), []);
  assert.equal(hitsOf(s('Go to http://bob@evil.example/pay to read the full terms of the deal.'), 'link-userinfo').length, 1, 'a name alone');
  assert.equal(hitsOf(s('Go to http://:secret@evil.example/pay to read the full terms of the deal.'), 'link-userinfo').length, 1, 'a password alone');
  assert.deepEqual(hitsOf(s('Go to http://bob:pw@evil.example/pay to read the full terms of the deal.'), 'link-userinfo').map((h) => h.detail), ['a link with a name in front of the address, a way to imitate another site']);
  assert.deepEqual(hitsOf(s('Visit http://xn--pypal-4ve.com/x to read the full terms of the deal today.'), 'link-punycode').map((h) => h.detail), ['xn--pypal-4ve.com is written with look-alike letters']);
  assert.deepEqual(hitsOf(s('Visit http://docs.example.com/axn--b to read the full terms of the deal today.'), 'link-punycode'), []);
  assert.deepEqual(hitsOf(s('Visit http://axn--b.example.com/x to read the full terms of the deal today.'), 'link-punycode'), []);
  assert.deepEqual(extractLinks('http://[::1').map((l) => ({ ...l })), [{ raw: 'http://[::1', host: '', userinfo: false, ipHost: false, punycode: false }]);
  assert.deepEqual(extractLinks('see http://x.example/a.. ok').map((l) => l.raw), ['http://x.example/a']);
  assert.deepEqual(extractLinks('see https://www.x.example/a').map((l) => l.host), ['www.x.example']);
  assert.deepEqual(extractLinks('see www.x.example/a').map((l) => l.host), ['www.x.example']);
  assert.deepEqual(extractLinks('see http://bob@x.example/a').map((l) => l.userinfo), [true]);
  assert.deepEqual(extractLinks('see http://x.example/a').map((l) => l.userinfo), [false]);
  assert.equal(points(s('http://spam.example/buy'), 'link-only'), 25, 'plain http');
  assert.equal(points(s('https://a.example ... !!! ???'), 'link-only'), 25, 'only marks beside it');
  assert.equal(points(s('https://a.example abc'), 'link-only'), 25);
  assert.equal(points(s('https://a.example abcd'), 'link-only'), 0, 'four letters are a message');
  assert.deepEqual(hitsOf(s('https://a.example'), 'link-only').map((h) => h.detail), ['it is nothing but a link']);
  assert.equal(points(s('no links here at all, only words and more words'), 'link-only'), 0);
});

test('words: punctuation, spacing, digits, hidden marks and empty entries behave', () => {
  const s = (words: Record<string, number>, content: string) => points(score(make({ words }).scorer, { content }), 'word');
  assert.equal(s({ '(viagra)': 40 }, 'cheap viagra now'), 40, 'punctuation around a listed word is ignored');
  assert.equal(s({ 'free -- money': 30 }, 'get free money now'), 30);
  assert.equal(s({ 'win 1000': 30 }, 'you could win 1000 today'), 30);
  assert.equal(s({ 'win 1000': 30 }, 'you could win 2000 today'), 0);
  assert.equal(s({ '': 10, '!!': 10, '   ': 10 }, ''), 0, 'an empty entry matches nothing');
  assert.equal(s({ '': 10, '!!': 10 }, 'plain text here'), 0);
  assert.equal(s({ viagra: 50 }, 'cheap via​gra now'), 50, 'a zero-width space does not split a word');
  assert.equal(s({ viagra: 50 }, `${'x '.repeat(11_000)} viagra`), 0, 'text beyond what is read is not read');
  assert.deepEqual(hitsOf(score(make({ words: { Viagra: 50 } }).scorer, { content: 'viagra' }), 'word').map((h) => h.detail), ['contains "Viagra"']);
});

test('text shape: counts, edges and wording', () => {
  const { scorer } = make();
  const s = (content: string) => score(scorer, { content });
  assert.deepEqual(hitsOf(s('a​b​c​'), 'hidden-characters').map((h) => h.detail), ['3 invisible characters']);
  assert.equal(points(s(`${'x'.repeat(20_000)}​​`), 'hidden-characters'), 0, 'past what is read');
  assert.deepEqual(hitsOf(s('log in to pаypal, gооgle, аpple and fаcebook now'), 'mixed-scripts').map((h) => h.detail), ['"pаypal", "gооgle", "аpple" mixes alphabets']);
  assert.deepEqual(mixedScriptWords('pаy'), ['pаy'], 'three letters are enough to judge');
  assert.deepEqual(mixedScriptWords('аb'), [], 'two are not');
  assert.deepEqual(mixedScriptWords(`${'x '.repeat(11_000)} pаypal`), [], 'past what is read');
  assert.equal(points(s('ABCDEFGHIJKLMNOPQRST'), 'shouting'), 10, 'twenty letters');
  assert.equal(points(s('ABCDEFGHIJKLMNOPQRS'), 'shouting'), 0, 'nineteen letters');
  assert.equal(points(s('ABCDEFGHIJKLMN' + 'abcdef'), 'shouting'), 0, 'fourteen of twenty is exactly 70 percent, which is not above it');
  assert.equal(points(s('ABCDEFGHIJKLMNO' + 'abcde'), 'shouting'), 10, 'fifteen of twenty');
  assert.equal(points(s('ABCDEFGHIJKLMNOPQRSTUVWXYZ' + '1234567890'.repeat(5)), 'shouting'), 10, 'digits are not letters');
  assert.equal(points(s('漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字'), 'shouting'), 0, 'letters with no case are not capitals');
  assert.equal(points(s('ǅ'.repeat(25)), 'shouting'), 0, 'title case is not capitals');
  assert.equal(points(s('abcdefghijklmnopqrstuvwxyz'), 'shouting'), 0);
  assert.equal(points(s('x'.repeat(10)), 'repetition'), 10);
  assert.deepEqual(hitsOf(s('x'.repeat(10)), 'repetition').map((h) => h.detail), ['a character repeated ten times or more']);
  assert.deepEqual(hitsOf(s('ABCDEFGHIJKLMNOPQRST'), 'shouting').map((h) => h.detail), ['almost all capital letters']);
  assert.equal(points(s('x'.repeat(9)), 'repetition'), 0);
  assert.equal(points(s('bookkeeper aaa mississippi'), 'repetition'), 0);
  assert.equal(points(s('x'.repeat(20_000)), 'oversized'), 0, 'exactly what is read is not oversized');
  assert.equal(points(s('x'.repeat(20_001)), 'oversized'), 15);
  assert.deepEqual(hitsOf(s('x'.repeat(30_000)), 'oversized').map((h) => h.detail), ['30000 characters; only the first 20000 were read']);
  assert.deepEqual(hitsOf(s(' '), 'empty').map((h) => h.detail), ['there is no text']);
});

test('email: the whole field must be one address, and its wording and random-name rule are exact', () => {
  const { scorer } = make();
  const s = (email: string) => score(scorer, { email });
  assert.deepEqual(hitsOf(s('hello a@b.co'), 'email').map((h) => [h.points, h.detail]), [[20, 'the email address is not an address']]);
  assert.equal(points(s('a@b.co trailing'), 'email'), 20);
  assert.equal(points(s('  a@b.co  '), 'email'), 0, 'surrounding space is trimmed');
  assert.deepEqual(hitsOf(s('a8k3j9x2m5q7w1z4@example.com'), 'email-random').map((h) => h.detail), ['the name before @ looks randomly made']);
  assert.equal(points(s('abcdefghijklmnop@example.com'), 'email-random'), 0, 'no digits');
  assert.equal(points(s('1234567890._-@example.com'), 'email-random'), 0, 'no letters');
  assert.equal(points(s('a8k3j9x2@example.com'), 'email-random'), 0, 'eight characters are too short');
  assert.equal(points(s('a1a1a1a1a1a1a1a1@example.com'), 'email-random'), 0, 'low variety');
  assert.equal(points(score(scorer, { email: 'a@b.co', name: 'Ana' }), 'name-link'), 0);
  assert.deepEqual(hitsOf(score(scorer, { email: 'a@b.co', name: 'see www.x.example' }), 'name-link').map((h) => h.detail), ['the name is a web address']);
  assert.equal(points(s('a@example.org'), 'email-disposable'), 0);
});

test('the user agent rule: a script is named, blanks are blank', () => {
  const { scorer } = make();
  const s = (userAgent: string) => hitsOf(score(scorer, { userAgent }), 'user-agent').map((h) => [h.points, h.detail]);
  assert.deepEqual(s('curl/8'), [[20, 'the sender is a script, not a browser']]);
  assert.deepEqual(s('   '), [[15, 'the browser did not say what it is']]);
  assert.deepEqual(s('Mozilla/5.0 Firefox/126'), []);
  for (const ua of ['Wget/1.21', 'python-urllib/3.11', 'libwww-perl/6', 'Java/17', 'okhttp/4', 'Scrapy/2', 'Apache-HttpClient/4', 'PHP/8']) assert.equal(s(ua)[0]?.[0], 20, ua);
});

test('velocity: details name who is fast, the defaults are 5 per address, 15 per network and 5 per account, and a rule that fails says why', () => {
  const clock = { now: 10 * DAY };
  const sc = new SpamScorer({ now: () => clock.now, velocity: undefined as never });
  const send = (ip: string, userId?: string) => sc.score({ ...human, ip, content: `message ${Math.random()} that is long enough to count`, ...(userId ? { userId } : {}) });
  for (let i = 0; i < 5; i++) assert.equal(points(send('203.0.113.7'), 'velocity'), 0);
  const sixth = send('203.0.113.7');
  assert.deepEqual(hitsOf(sixth, 'velocity').map((h) => [h.points, h.detail]), [[25, 'this address is sending faster than usual (wait 20 s)']]);
  clock.now += 10_000;
  assert.equal(points(send('203.0.113.7'), 'velocity'), 25, 'half a token is not enough');
  clock.now += 10_000;
  assert.equal(points(send('203.0.113.7'), 'velocity'), 0, 'one token every twenty seconds');
  for (let i = 1; i <= 15; i++) assert.equal(points(send(`198.51.100.${i}`), 'velocity'), 0, `address ${i}`);
  assert.deepEqual(hitsOf(send('198.51.100.99'), 'velocity').map((h) => [h.points, h.detail]), [[20, 'this network is sending faster than usual (wait 10 s)']]);
  for (let i = 0; i < 5; i++) assert.equal(points(send(`192.0.2.${i + 1}`, 'u1'), 'velocity'), 0);
  assert.deepEqual(hitsOf(send('192.0.2.50', 'u1'), 'velocity').map((h) => [h.points, h.detail]), [[30, 'this account is sending faster than usual (wait 30 s)']]);
  const real = new SpamScorer({ velocity: { ip: { burst: 1, perSecond: 0.001 } } });
  real.score({ ...human, ip: '203.0.113.5' });
  assert.equal(points(real.score({ ...human, ip: '203.0.113.5' }), 'velocity'), 25, 'the clock is the real one unless given');
  const none = new SpamScorer({ velocity: { ip: undefined as never, user: undefined as never } });
  assert.doesNotThrow(() => none.score({ ...human, ip: '203.0.113.5', userId: 'u' }));
  const throws = make({ rules: [{ id: 'x', check: () => { throw 'boom'; } }, { id: 'y', check: () => { throw new Error('lookup failed'); } }] }).scorer.score(human);
  assert.deepEqual(throws.hits.map((h) => h.detail).sort(), ['the rule failed: boom', 'the rule failed: lookup failed']);
});

test('copied text: the length that counts, the window edge, the cap on remembered senders, and the memory limit', () => {
  const { scorer, clock } = make();
  const base = 'abcdefghij klmnopqrs';
  assert.equal(base.length, 20);
  scorer.score({ ...human, content: base, ip: '203.0.113.1' });
  assert.equal(points(scorer.score({ ...human, content: base, ip: '203.0.113.2' }, { dryRun: true }), 'duplicate'), 35, 'twenty characters are compared');
  scorer.score({ ...human, content: base.slice(0, 19), ip: '203.0.113.1' });
  assert.equal(points(scorer.score({ ...human, content: base.slice(0, 19), ip: '203.0.113.2' }, { dryRun: true }), 'duplicate'), 0, 'nineteen are not');
  scorer.score({ ...human, content: `   ${base.slice(0, 19)}   `, ip: '203.0.113.1' });
  assert.equal(points(scorer.score({ ...human, content: `   ${base.slice(0, 19)}  `, ip: '203.0.113.2' }, { dryRun: true }), 'duplicate'), 0, 'space around does not count toward the length');
  const text = 'The very same sentence about a wonderful opportunity for everybody.';
  scorer.score({ ...human, content: text, ip: '198.51.100.1' });
  clock.now += 3_600_000;
  assert.equal(points(scorer.score({ ...human, content: text, ip: '198.51.100.2' }, { dryRun: true }), 'duplicate'), 35, 'exactly an hour later is still inside the window');
  clock.now += 1;
  assert.equal(points(scorer.score({ ...human, content: text, ip: '198.51.100.2' }, { dryRun: true }), 'duplicate'), 0);
  const crowd = 'A message sent by a very large crowd of senders at one time.';
  for (let i = 0; i < 60; i++) scorer.score({ ...human, content: crowd, ip: `10.0.${Math.floor(i / 200)}.${i + 1}` });
  const r = scorer.score({ ...human, content: crowd, ip: '10.9.9.9' }, { dryRun: true });
  assert.deepEqual(hitsOf(r, 'duplicate').map((h) => [h.points, h.detail]), [[60, 'the same text came from 50 other senders']]);
  assert.deepEqual(hitsOf(scorer.score({ ...human, content: text, ip: '198.51.100.2' }), 'duplicate-self'), []);
  const self = make().scorer;
  self.score({ ...human, content: text, ip: '198.51.100.1' });
  assert.deepEqual(hitsOf(self.score({ ...human, content: text, ip: '198.51.100.1' }, { dryRun: true }), 'duplicate-self').map((h) => [h.points, h.detail]), [[15, 'the same text was sent before by this sender']]);
  const one = make().scorer;
  one.score({ ...human, content: text, ip: '198.51.100.1' });
  assert.deepEqual(hitsOf(one.score({ ...human, content: text, ip: '198.51.100.2' }, { dryRun: true }), 'duplicate').map((h) => h.detail), ['the same text came from 1 other sender']);
  const anon = make().scorer;
  anon.score({ content: text, userAgent: 'Mozilla/5.0' });
  assert.equal(points(anon.score({ content: text, userAgent: 'Mozilla/5.0' }, { dryRun: true }), 'duplicate-self'), 15, 'senders with no name are one sender');
  const different = make().scorer;
  different.score({ ...human, content: 'ab cd ef gh ij kl mn op qr st uv wx yz', ip: '1.1.1.1' });
  assert.equal(points(different.score({ ...human, content: 'abcdefghijklmnopqrstuvwxyz', ip: '1.1.1.2' }, { dryRun: true }), 'duplicate'), 0, 'spaces between words matter');
  assert.equal(points(different.score({ ...human, content: 'AB, cd; ef gh ij!! kl mn op qr st uv wx yz', ip: '1.1.1.2' }, { dryRun: true }), 'duplicate'), 35);
  assert.equal(points(different.score({ ...human, content: 'ab cd ef gh ij kl mn op qr st uv wx yz​', ip: '1.1.1.2' }, { dryRun: true }), 'duplicate'), 35, 'a hidden mark does not make it new');
  assert.equal(points(different.score({ ...human, content: '  ab cd ef gh ij kl mn op qr st uv wx yz  ', ip: '1.1.1.2' }, { dryRun: true }), 'duplicate'), 35);
});

test('the memory for copied text is bounded: the oldest are forgotten, the newest are kept', () => {
  const { scorer } = make();
  const body = (i: number) => `Distinct message number ${i} with enough words to be compared.`;
  const probe = (i: number) => points(scorer.score({ ...human, content: body(i), ip: '203.0.113.200' }, { dryRun: true }), 'duplicate-self');
  for (let i = 0; i < 20_000; i++) scorer.score({ ...human, content: body(i), ip: '203.0.113.200' });
  assert.equal(probe(0), 15, 'twenty thousand are all remembered');
  scorer.score({ ...human, content: body(20_000), ip: '203.0.113.200' });
  assert.equal(probe(0), 0, 'one more and the oldest five thousand go');
  assert.equal(probe(4999), 0);
  assert.equal(probe(5000), 15);
  assert.equal(probe(20_000), 15);
});

test('reputation: wording, fading, caps, pruning and who is trusted', () => {
  const { scorer, clock } = make();
  const a: Submission = { ...human, ip: '198.51.100.20', userId: 'ana' };
  scorer.feedback(a, 'spam');
  assert.deepEqual(hitsOf(score(scorer, { ...a, content: 'x y z' }), 'reputation').map((h) => [h.points, h.detail]), [[60, 'earlier submissions: user:ana +25, ip:198.51.100.20 +25, net:198.51.100.0/24 +25']]);
  const kind: Submission = { ...human, ip: '203.0.113.30', userId: 'bea' };
  scorer.feedback(kind, 'ham');
  assert.deepEqual(hitsOf(score(scorer, kind), 'reputation').map((h) => [h.points, h.detail]), [[-9, 'earlier submissions: user:bea -3, ip:203.0.113.30 -3, net:203.0.113.0/24 -3']], 'a clean record has no plus sign');
  const mixed: Submission = { ...human, ip: '203.0.113.31', userId: 'cy' };
  scorer.feedback({ ...human, userId: 'cy' }, 'spam');
  assert.match(hitsOf(score(scorer, mixed), 'reputation')[0]?.detail ?? '', /^earlier submissions: user:cy \+25, net:203\.0\.113\.0\/24 -3$/);
  for (let i = 0; i < 10; i++) scorer.feedback({ ...human, userId: 'dee' }, 'ham');
  assert.equal(scorer.reputation.points('user:dee', clock.now), -30, 'ten clean records reach the floor');
  scorer.feedback({ ...human, userId: 'eve' }, 'ham');
  assert.equal(scorer.reputation.points('user:eve', clock.now), -3);
  clock.now += 14 * DAY;
  assert.ok(Math.abs(scorer.reputation.points('user:dee', clock.now) + 15) < 1e-9, 'a clean record also halves');
  assert.equal(new Reputation().points('nobody', 0), 0);
  const rep = new Reputation(1000);
  rep.record(['a', 'b'], 'spam', 0);
  assert.equal(rep.size, 2);
  assert.equal(rep.prune(0), 0, 'fresh records stay');
  assert.equal(rep.prune(10_000), 2, 'faded records go, and the count says how many');
  assert.equal(rep.size, 0);
});

test('reputation memory is pruned only past a hundred thousand identities', () => {
  const rep = new Reputation(1000);
  for (let i = 0; i < 99_999; i++) rep.record([`k${i}`], 'ham', 0);
  rep.record(['late'], 'ham', 1_000_000);
  assert.equal(rep.size, 100_000, 'exactly a hundred thousand is not past it');
  rep.record(['later'], 'ham', 1_000_000);
  assert.equal(rep.size, 2, 'one more and every faded record goes');
  const small = new Reputation(1000);
  small.record(['a'], 'ham', 0);
  small.record(['b'], 'ham', 1_000_000);
  assert.equal(small.size, 2, 'small memories are left alone');
});

test('a signed-in member is not scored on a thin record, and a missing e-mail domain does not break identities', () => {
  const { scorer } = make();
  const m: Submission = { ...human, userId: 'ana', signedIn: true };
  for (let i = 0; i < 10; i++) scorer.feedback({ ...human, userId: 'ana' }, 'ham');
  assert.equal(points(score(scorer, m), 'reputation'), -30, 'a long clean record still counts');
  const thin: Submission = { ...human, userId: 'tom', signedIn: true };
  scorer.feedback({ ...human, userId: 'tom' }, 'ham');
  assert.equal(points(score(scorer, thin), 'reputation'), 0, 'one clean record is not enough to matter for a member');
  assert.equal(points(score(scorer, { ...thin, signedIn: false }), 'reputation'), -3, 'but it counts for a visitor');
  assert.deepEqual(identities({ content: '', email: 'no-at-sign' }), []);
  assert.deepEqual(identities({ content: '', email: 'a@' }), []);
  assert.equal(networkOf('2001:db8::'), '2001:0db8:0000:0000::/64');
  assert.equal(networkOf('255.255.255.255'), '255.255.255.0/24');
  assert.equal(networkOf('256.1.1.1'), undefined);
  assert.equal(networkOf('::1:2:3:4:5:6'), '0000:0000:0001:0002::/64');
  assert.equal(networkOf('1:2:3:4:5:6:7::'), '0001:0002:0003:0004::/64');
  assert.equal(networkOf('2001:db8::'), '2001:0db8:0000:0000::/64');
  for (const bad of ['a1.2.3.4', '1.2.3.4.5', 'x1.2.3.4.5', '1.2.3.4x']) assert.equal(networkOf(bad), undefined, bad);
});

test('a known spam text needs twenty characters, and a decisive hit sets the floor of the score', () => {
  const { scorer } = make();
  const s20 = 'abcdefghij klmnopqrs';
  scorer.feedback({ ...human, content: s20 }, 'spam');
  assert.deepEqual(hitsOf(score(scorer, { content: s20 }), 'known-spam').map((h) => [h.points, h.detail]), [[80, 'this text was marked as spam before']]);
  scorer.feedback({ ...human, content: s20 }, 'ham');
  assert.equal(points(score(scorer, { content: s20 }), 'known-spam'), 0);
  const s19 = s20.slice(0, 19);
  scorer.feedback({ ...human, content: s19 }, 'spam');
  assert.equal(points(score(scorer, { content: s19 }), 'known-spam'), 0, 'nineteen characters are never remembered');
  scorer.feedback({ ...human, content: `  ${s19}  ` }, 'spam');
  assert.equal(points(score(scorer, { content: `  ${s19}  ` }), 'known-spam'), 0, 'space does not count');
  const withLong = 'a long enough sentence that was marked as spam earlier on today';
  scorer.feedback({ ...human, content: withLong }, 'spam');
  scorer.feedback({ ...human, content: `${s19}` }, 'ham');
  assert.equal(points(score(scorer, { content: withLong }), 'known-spam'), 80);
  const d = (points: number) => make({ onlyCustomRules: true, rules: [{ id: 'd', check: () => ({ rule: 'd', points, detail: 'x', decisive: true }) }] }).scorer.score(human);
  assert.equal(d(5).score, 70, 'a decisive hit reaches the reject threshold at least');
  assert.equal(d(5).verdict, 'reject');
  assert.equal(d(100).score, 100);
  assert.equal(scorer.score({ ...human, fields: { website_url: 'x' } }, { dryRun: true }).score, 100);
  assert.equal(make({ onlyCustomRules: true, rules: [fixed(5)], thresholds: { review: 3, reject: 9 } }).scorer.score(human).verdict, 'review');
});

test('the twenty-character rule for known spam counts what was written, not what normalising leaves', () => {
  const { scorer } = make();
  const long = 'hello world!!!!!!!!!!!';
  const short = 'hello world';
  scorer.feedback({ ...human, content: long }, 'spam');
  assert.equal(points(score(scorer, { content: long }), 'known-spam'), 80);
  assert.equal(points(score(scorer, { content: short }), 'known-spam'), 0, 'eleven characters are never matched, even if they normalise to a known text');
  assert.equal(points(score(scorer, { content: `   ${short}      ` }), 'known-spam'), 0, 'padding does not make it long enough');
  const other = make().scorer;
  other.feedback({ ...human, content: short }, 'spam');
  other.feedback({ ...human, content: `    ${short}       ` }, 'spam');
  assert.equal(points(score(other, { content: long }), 'known-spam'), 0, 'a short text marked as spam is not remembered');
  const clear = make().scorer;
  clear.feedback({ ...human, content: long }, 'spam');
  clear.feedback({ ...human, content: short }, 'ham');
  assert.equal(points(score(clear, { content: long }), 'known-spam'), 80, 'a short text marked fine does not clear a long one');
  clear.feedback({ ...human, content: `   ${short}       ` }, 'ham');
  assert.equal(points(score(clear, { content: long }), 'known-spam'), 80);
});

test('an explanation shows minus signs, hides zero-point notes, and lists every reason', () => {
  const neg: Rule = { id: 'neg', check: () => ({ rule: 'neg', points: -5, detail: 'a good record' }) };
  const zero: Rule = { id: 'zero', check: () => ({ rule: 'zero', points: 0, detail: 'a note' }) };
  const r = make({ onlyCustomRules: true, rules: [neg, zero, fixed(40)] }).scorer.score(human);
  assert.equal(explain(r), 'Held for review (score 35): fixed 40 (+40, fixed); a good record (-5, neg).');
  assert.equal(explain({ score: 0, verdict: 'accept', hits: [], decisive: false }), 'Accepted (score 0): nothing looked wrong.');
  assert.equal(explain({ ...r, verdict: 'reject' }).slice(0, 17), 'Rejected as spam ');
  const two = make({ honeypots: ['a', 'b'] }).scorer.score({ ...human, fields: { a: 'x', b: 'y' } }, { dryRun: true });
  assert.equal(two.hits[0]?.detail, 'the hidden fields "a", "b" were filled in');
  const none = new SpamScorer({}).score({ ...human, fields: { 'Stryker was here': 'x' } }, { dryRun: true });
  assert.deepEqual(none.hits, [], 'no honeypots configured');
});

// ------------------------------------------------------------ tricks a sender can try

test('an e-mail field of any length is judged in bounded time', () => {
  const { scorer } = make();
  const t0 = Date.now();
  for (const email of ['a@' + 'x.'.repeat(60_000) + '@', 'a'.repeat(200_000), 'a@' + 'b.'.repeat(60_000)]) assert.equal(points(scorer.score({ ...human, email }, { dryRun: true }), 'email'), 20);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  assert.equal(points(scorer.score({ ...human, email: `${'a'.repeat(250)}@example.com` }, { dryRun: true }), 'email'), 20, 'longer than an address can be');
  assert.equal(points(scorer.score({ ...human, email: `${'a'.repeat(60)}@example.com` }, { dryRun: true }), 'email'), 0);
  assert.equal(points(scorer.score({ ...human, email: `${'a'.repeat(254 - 12)}@example.com` }, { dryRun: true }), 'email'), 0, 'exactly 254 characters is the longest address');
});

test('a honeypot is filled whatever type of value the sender puts in it', () => {
  const { scorer } = make();
  const sent = (v: unknown) => scorer.score({ ...human, fields: { website_url: v as string } }, { dryRun: true });
  for (const v of [5, 0, true, false, ['x'], { a: 1 }, 'x', ' y ']) {
    const r = sent(v);
    assert.equal(r.decisive, true, JSON.stringify(v));
    assert.equal(r.verdict, 'reject');
    assert.deepEqual(rules(r), ['honeypot']);
  }
  for (const v of ['', '  ', undefined, null]) assert.equal(sent(v).hits.length, 0, JSON.stringify(v));
});

test('a rule that returns points that are not numbers cannot make the score NaN or push a message through', () => {
  for (const bad of [NaN, Infinity, -Infinity, undefined, 'x' as unknown as number]) {
    const { scorer } = make({ onlyCustomRules: true, rules: [{ id: 'bad', check: () => ({ rule: 'bad', points: bad as number, detail: 'd' }) }, fixed(40)] });
    const r = scorer.score(human);
    assert.equal(r.score, 40, String(bad));
    assert.equal(r.verdict, 'review');
    assert.ok(Number.isFinite(r.score));
    assert.deepEqual(r.hits.map((h) => h.rule).sort(), ['bad-error', 'fixed']);
  }
  const low = make({ onlyCustomRules: true, rules: [fixed(-1e9), { ...fixed(1e9), id: 'up' }] }).scorer.score(human);
  assert.deepEqual(low.hits.map((h) => h.points).sort((x, y) => x - y), [-10_000, 10_000], 'one rule cannot say more than ten thousand either way');
  const huge = make({ onlyCustomRules: true, rules: [fixed(1e308), { ...fixed(1e308), id: 'second' }] }).scorer.score(human);
  assert.ok(Number.isFinite(huge.score) && huge.verdict === 'reject');
  const nulls = make({ onlyCustomRules: true, rules: [{ id: 'n', check: () => [null, undefined, { rule: 'n', points: 5, detail: 'd' }] as unknown as Hit[] }] }).scorer.score(human);
  assert.equal(nulls.score, 5);
  const decisive = make({ onlyCustomRules: true, rules: [{ id: 'd', check: () => ({ rule: 'd', points: NaN, detail: 'd', decisive: true }) }] }).scorer.score(human);
  assert.ok(Number.isFinite(decisive.score));
});

test('a missing user agent costs as much as an empty one, and a missing or non-numeric form time counts as no record', () => {
  const { scorer } = make();
  const { userAgent: _drop, ...noUa } = human;
  assert.equal(points(scorer.score(noUa, { dryRun: true }), 'user-agent'), 15);
  assert.equal(points(scorer.score({ ...human, userAgent: '   ' }, { dryRun: true }), 'user-agent'), 15);
  for (const bad of [NaN, Infinity]) {
    assert.equal(points(scorer.score({ ...human, renderedAt: bad }, { dryRun: true }), 'fill-time'), 10, String(bad));
    assert.equal(points(scorer.score({ ...human, submittedAt: bad }, { dryRun: true }), 'fill-time'), 10, String(bad));
  }
});

test('invisible characters and look-alike letters do not hide a word, a link, or a mixed alphabet', () => {
  const { scorer } = make();
  const s = (content: string) => scorer.score({ ...human, content }, { dryRun: true });
  for (const [name, mark] of [['zero-width space', '\u200b'], ['bidi isolate', '\u2066'], ['pop isolate', '\u2069'], ['bidi override', '\u202e'], ['arabic letter mark', '\u061c'], ['tag character', '\u{e0041}'], ['hangul filler', '\u3164'], ['joiner', '\u034f'], ['word joiner', '\u2060'], ['soft hyphen', '\u00ad'], ['invisible separator', '\u2063'], ['mongolian vowel separator', '\u180e'], ['choseong filler', '\u115f'], ['jungseong filler', '\u1160'], ['khmer vowel', '\u17b4'], ['khmer vowel 2', '\u17b5'], ['halfwidth filler', '\uffa0'], ['braille blank', '\u2800'], ['byte order mark', '\ufeff'], ['mongolian selector', '\u180b'], ['mongolian selector 4', '\u180f'], ['left-to-right embedding', '\u202a'], ['tag end', '\u{e007f}'], ['language tag', '\u{e0001}']] as const) {
    assert.equal(points(s(`cheap via${mark}gra here`), 'word'), 50, name);
    assert.equal(points(s(`log in to p${mark}аypal today`), 'mixed-scripts'), 25, name);
    assert.equal(points(s(`a${mark}b${mark}c`), 'hidden-characters'), 20, name);
    assert.equal(points(s(`see h${mark}ttp://a.example/x and htt${mark}p://b.example/y and http://c.example/z`), 'links'), 8, name);
  }
  assert.equal(points(s('cheap ѵіаgrа here'), 'word'), 50, 'Cyrillic look-alikes');
  assert.equal(points(s('cheap vιagra here'), 'word'), 50, 'Greek look-alikes');
  assert.equal(points(s('cheap ｖｉａｇｒａ here'), 'word'), 50, 'full-width letters');
  assert.equal(points(s('Привет, как дела? Это обычный русский текст о погоде и о жизни в городе.'), 'word'), 0, 'real Russian is not changed into a match');
  assert.deepEqual(mixedScriptWords('pа\u200bypal'), ['pаypal']);
  assert.deepEqual(mixedScriptWords('pa\u0301ypаl'), ['pa\u0301ypаl'], 'a combining accent does not split the word');
  assert.equal(points(s('x'.repeat(30_000)), 'unread-text'), 20, 'text past what is read costs enough to hold it for review');
  assert.equal(s('x'.repeat(30_000)).verdict, 'review');
  assert.equal(points(s('x'.repeat(100)), 'unread-text'), 0);
});

test('a link to a bare IPv6 address is a link to a bare IP address', () => {
  const { scorer } = make();
  const r = score(scorer, { content: 'Try http://[2001:db8::1]:8080/login to see how the page looks when signed in today.' });
  assert.deepEqual(hitsOf(r, 'link-ip').map((h) => h.detail), ['a link to a bare IP address']);
  assert.deepEqual(extractLinks('go to http://[::1]/x now').map((l) => [l.raw, l.host, l.ipHost]), [['http://[::1]/x', '[::1]', true]]);
  assert.deepEqual(extractLinks('a http://x.example/p?q=[1] b').map((l) => l.raw), ['http://x.example/p?q=[1']);
});

test('an address with too many groups for its "::" has no network and does not make anything throw', () => {
  for (const bad of ['1:2:3:4:5:6:7:8::9', '1:2:3:4:5:6:7::8:9', '1:2:3:4:5:6:7:8::', '::1:2:3:4:5:6:7:8']) {
    assert.equal(networkOf(bad), undefined, bad);
    assert.doesNotThrow(() => identities({ content: '', ip: bad }), bad);
  }
  const { scorer } = make({ velocity: { ip: { burst: 1, perSecond: 0.001 }, network: { burst: 1, perSecond: 0.001 } } });
  const s: Submission = { ...human, ip: '1:2:3:4:5:6:7:8::9' };
  scorer.score(s);
  assert.deepEqual(rules(scorer.score(s)).filter((r) => r.startsWith('velocity')), ['velocity'], 'the address is still judged, and no rule failed');
  assert.doesNotThrow(() => scorer.feedback(s, 'spam'));
});

test('look-alike folding applies to a listed word as well as to the text, so real Russian and Greek words still match', () => {
  const s = (words: Record<string, number>, content: string) => points(score(make({ words }).scorer, { content }), 'word');
  assert.equal(s({ 'бесплатно': 30 }, 'получите БЕСПЛАТНО сегодня'), 30, 'a listed Russian word still matches Russian text');
  assert.equal(s({ 'бесплатно': 30 }, 'получите бесплатный подарок'), 0);
  assert.equal(s({ 'δωρεάν': 30 }, 'πάρτε δωρεάν σήμερα'), 30, 'and a Greek one');
  assert.equal(s({ 'ѕех': 30 }, 'meet for sex tonight'), 30, 'a listed word written with look-alikes still matches the Latin spelling');
  assert.equal(s({ 'Привет': 5 }, 'привет всем'), 5);
  assert.equal(s({ 'бо': 10 }, 'и о том'), 0, 'letters with no Latin twin are kept, so different words stay different');
  assert.equal(s({ 'бо': 10 }, 'ну бо так'), 10);
});
