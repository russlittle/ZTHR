import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_SCRUB_PARAMS, EventType, ReplayPlanError, Redactor, RollingBuffer, SessionRecorder, chunkSession, decideRecording, eventBytes, parseSelectors, projectStorage, scrubText, scrubUrl, sessionBucket, sweep, tierFor,
  type ReplayEvent, type SNode, type StoredSession, type TierPlan,
} from './index.ts';

let nid = 0;
const el = (tag: string, attrs: Record<string, string> = {}, ...children: SNode[]): SNode => ({ id: ++nid, type: 'element', tag, attrs, children });
const tx = (text: string): SNode => ({ id: ++nid, type: 'text', text });
const snap = (root: SNode, ts = 1000): ReplayEvent => ({ type: 2, ts, data: { node: { id: 0, type: 'document', children: [root] } } });
const meta = (href: string, ts = 900): ReplayEvent => ({ type: 4, ts, data: { href, width: 1280, height: 800 } });

const find = (n: SNode, pred: (n: SNode) => boolean): SNode | undefined => (pred(n) ? n : n.children?.map((c) => find(c, pred)).find(Boolean));
const snapNode = (e: ReplayEvent | undefined): SNode => (e as Extract<ReplayEvent, { type: 2 }>).data.node.children![0]!;

test('selectors: tag, class, id, attributes, compound, descendant and child; anything else is refused', () => {
  const c = parseSelectors(['div.card > p', '#main [data-x^=ab]', 'input[type=password], .a.b']);
  assert.equal(c.length, 4);
  for (const bad of ['', 'div:hover', 'a + b', '::before', 'div[', '>']) assert.throws(() => parseSelectors([bad]), ReplayPlanError, bad);
  assert.throws(() => parseSelectors(['a'.repeat(201)]), /over 200/);
});

test('text inside mask selectors becomes asterisks of the same length; spaces and other text stay', () => {
  const root = el('body', {}, el('p', { class: 'public' }, tx('Hello world')), el('div', { class: 'secret' }, el('span', {}, tx('Jane Doe, 12 Elm St'))));
  const r = new Redactor({ maskSelectors: ['.secret'] });
  const out = snapNode(r.event(snap(root)));
  assert.equal(find(out, (n) => n.text === 'Hello world')?.text, 'Hello world');
  assert.equal(find(out, (n) => n.type === 'text' && n.text!.includes('*'))?.text, '**** **** ** *** **');
  assert.equal(r.stats.masked, 1);
});

test('maskAllText masks everything, and unmask selectors give back a subtree', () => {
  const root = el('body', {}, el('h1', {}, tx('Title')), el('nav', { id: 'menu' }, el('a', {}, tx('Home'))), el('p', {}, tx('Body')));
  const out = snapNode(new Redactor({ maskAllText: true, unmaskSelectors: ['#menu'] }).event(snap(root)));
  const texts = (n: SNode): string[] => (n.type === 'text' ? [n.text!] : (n.children ?? []).flatMap(texts));
  assert.deepEqual(texts(out), ['*****', 'Home', '****']);
});

test('inputs: password, e-mail, card fields and all inputs on request are masked; the typed text of events too', () => {
  const pw = el('input', { type: 'password', value: 'hunter22' });
  const em = el('input', { type: 'email', value: 'a@b.co' });
  const cc = el('input', { type: 'text', autocomplete: 'cc-number', value: '4111111111111111' });
  const nm = el('input', { type: 'text', value: 'Visible Name' });
  const root = el('form', {}, pw, em, cc, nm);
  const r = new Redactor({});
  const out = snapNode(r.event(snap(root)));
  const vals = out.children!.map((c) => c.attrs!['value']);
  assert.deepEqual(vals, ['********', '******', '****************', 'Visible Name']);
  const typed = r.event({ type: 3, ts: 1100, data: { source: 5, id: pw.id, text: 'hunter22' } }) as Extract<ReplayEvent, { type: 3 }>;
  assert.deepEqual(typed.data, { source: 5, id: pw.id, text: '********' });
  const plain = r.event({ type: 3, ts: 1100, data: { source: 5, id: nm.id, text: 'Visible Name' } }) as Extract<ReplayEvent, { type: 3 }>;
  assert.equal((plain.data as { text: string }).text, 'Visible Name');
  const all = snapNode(new Redactor({ maskAllInputs: true }).event(snap(el('form', {}, el('input', { type: 'text', value: 'abc' })))));
  assert.equal(all.children![0]!.attrs!['value'], '***');
});

test('ignored inputs record nothing, and blocked elements become empty boxes that keep only their size', () => {
  const secret = el('input', { type: 'text', class: 'sensitive', value: 'x' });
  const ad = el('div', { class: 'ad', width: '300', height: '250', style: 'background:red', id: 'a1' }, el('img', { src: 'https://x.example/a.png', alt: 'Buy now' }), tx('Buy now!'));
  const root = el('body', {}, secret, ad);
  const r = new Redactor({ ignoreSelectors: ['.sensitive'], blockSelectors: ['.ad'] });
  const out = snapNode(r.event(snap(root)));
  const box = out.children![1]!;
  assert.deepEqual(box.attrs, { 'data-replay-blocked': 'true', width: '300', height: '250' });
  assert.deepEqual(box.children, []);
  assert.equal(r.event({ type: 3, ts: 1, data: { source: 5, id: secret.id, text: 'typed' } }), undefined);
  assert.equal(r.stats.dropped, 1);
  assert.equal(r.stats.blocked, 1);
  const inside = ad.children![0]!;
  assert.equal(r.event({ type: 3, ts: 2, data: { source: 5, id: inside.id, text: 'x' } }), undefined);
});

test('dangerous attributes go: handlers, srcdoc, javascript urls, big data urls; tokens in urls are redacted', () => {
  const big = `data:image/png;base64,${'A'.repeat(3000)}`;
  const root = el('body', {}, el('a', { href: 'https://app.example/cb?code=abc123&page=2', onclick: 'steal()' }, tx('x')), el('iframe', { srcdoc: '<script>1</script>', src: 'javascript:alert(1)' }), el('img', { src: big }), el('img', { src: 'data:image/gif;base64,R0lG' }));
  const out = snapNode(new Redactor({}).event(snap(root)));
  const [a, f, big1, small] = out.children!;
  assert.deepEqual(a!.attrs, { href: 'https://app.example/cb?code=%5Bredacted%5D&page=2' });
  assert.deepEqual(f!.attrs, {});
  assert.deepEqual(big1!.attrs, {});
  assert.deepEqual(small!.attrs, { src: 'data:image/gif;base64,R0lG' });
  assert.equal(scrubUrl('https://u:p@x.example/p?token=abc&q=1#access_token=zzz'), 'https://x.example/p?token=%5Bredacted%5D&q=1#[redacted]');
  assert.equal(scrubUrl('/rel?sid=1'), '/rel?sid=%5Bredacted%5D');
  assert.equal(scrubUrl('http://[bad'), '[url]');
});

test('free text is scrubbed of e-mail, Luhn-valid card numbers, SSNs and phone numbers, and nothing else', () => {
  assert.equal(scrubText('write to jane.doe+x@mail.example.com now'), 'write to [email] now');
  assert.equal(scrubText('card 4111 1111 1111 1111 ok'), 'card [card] ok');
  assert.equal(scrubText('order 4111 1111 1111 1112 stays'), 'order 4111 1111 1111 1112 stays', 'sixteen digits that fail Luhn are not a card, and too long for a phone');
  assert.equal(scrubText('ref 12345678901234567890 end'), 'ref 12345678901234567890 end');
  assert.equal(scrubText('ssn 123-45-6789.'), 'ssn [ssn].');
  assert.equal(scrubText('call +1 (937) 555-0100 today'), 'call [phone] today');
  assert.equal(scrubText('version 1.2.3 and 2026-11-28'), 'version 1.2.3 and 2026-11-28');
  const out = snapNode(new Redactor({}).event(snap(el('p', {}, tx('mail me at a@b.example')))));
  assert.equal(out.children![0]!.text, 'mail me at [email]');
});

test('mutations are masked by what the node was: new text under a masked parent, changed values, removed nodes forgotten', () => {
  const list = el('ul', { class: 'private' });
  const field = el('input', { type: 'password', value: '' });
  const r = new Redactor({ maskSelectors: ['.private'] });
  r.event(snap(el('body', {}, list, field)));
  const added = r.event({ type: 3, ts: 2000, data: { source: 0, adds: [{ parentId: list.id, node: el('li', {}, tx('Alice Smith')) }] } }) as Extract<ReplayEvent, { type: 3 }>;
  const li = (added.data as unknown as { adds: { node: SNode }[] }).adds[0]!.node;
  assert.equal(li.children![0]!.text, '***** *****');
  const textId = li.children![0]!.id;
  const changed = r.event({ type: 3, ts: 2100, data: { source: 0, texts: [{ id: textId, value: 'Bob Jones' }], attributes: [{ id: field.id, attributes: { value: 'pass', onfocus: 'x()', class: 'a' } }] } }) as Extract<ReplayEvent, { type: 3 }>;
  const d = changed.data as unknown as { texts: { value: string }[]; attributes: { attributes: Record<string, string | null> }[] };
  assert.equal(d.texts[0]!.value, '*** *****');
  assert.deepEqual(d.attributes[0]!.attributes, { value: '****', class: 'a' });
  r.event({ type: 3, ts: 2200, data: { source: 0, removes: [{ parentId: list.id, id: li.id }] } });
});

test('page rules: pause drops events, mask-all masks the page, and the page address is scrubbed', () => {
  const r = new Redactor({ pages: [{ match: '/checkout/**', action: 'pause' }, { match: '/account', action: 'mask-all' }, { match: 're:^/admin/\\d+$', action: 'pause' }] });
  const m = r.event(meta('https://shop.example/checkout/pay?token=zzz')) as Extract<ReplayEvent, { type: 4 }>;
  assert.equal(m.data.href, 'https://shop.example/checkout/pay?token=%5Bredacted%5D');
  assert.equal(r.paused, true);
  assert.equal(r.event(snap(el('p', {}, tx('card')))), undefined);
  assert.equal(r.event({ type: 3, ts: 5, data: { source: 3, id: 1, x: 0, y: 5 } }), undefined);
  r.event(meta('https://shop.example/account'));
  assert.equal(r.paused, false);
  assert.equal(snapNode(r.event(snap(el('p', {}, tx('Jane'))))).children![0]!.text, '****');
  r.event(meta('https://shop.example/home'));
  assert.equal(snapNode(r.event(snap(el('p', {}, tx('Jane'))))).children![0]!.text, 'Jane');
  r.event(meta('https://shop.example/admin/42'));
  assert.equal(r.paused, true);
  assert.throws(() => new Redactor({ pages: [{ match: 're:(a+)+', action: 'pause' }] }), /could run for ever/);
  assert.throws(() => new Redactor({ pages: [{ match: 're:(', action: 'pause' }] }), /does not compile/);
});

test('sampling: consent, signals, regions, forced users and a stable share of sessions', () => {
  const ok = { sessionId: 's1', consent: 'granted' as const };
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, consent: 'unknown' }), { record: false, buffer: false, reason: 'no consent given' });
  assert.equal(decideRecording({ rate: 1 }, { ...ok, consent: 'denied' }).reason, 'consent denied');
  assert.equal(decideRecording({ rate: 1, requireConsent: false }, { sessionId: 's1', consent: 'unknown' }).record, true);
  assert.equal(decideRecording({ rate: 1 }, { ...ok, globalPrivacyControl: true }).reason, 'Global Privacy Control');
  assert.equal(decideRecording({ rate: 1 }, { ...ok, doNotTrack: true }).reason, 'Do Not Track');
  assert.equal(decideRecording({ rate: 1, respectSignals: false }, { ...ok, doNotTrack: true }).record, true);
  assert.equal(decideRecording({ rate: 1, excludeRegions: ['DE'] }, { ...ok, region: 'DE' }).reason, 'region DE excluded');
  assert.equal(decideRecording({ rate: 0, forceUsers: ['u1'] }, { ...ok, userId: 'u1' }).reason, 'user always recorded');
  assert.deepEqual(decideRecording({ rate: 0, errorWindowMs: 30_000 }, ok), { record: false, buffer: true, reason: 'sampled out' });
  assert.throws(() => decideRecording({ rate: 1.5 }, ok), ReplayPlanError);
  let n = 0;
  for (let i = 0; i < 10_000; i++) if (decideRecording({ rate: 0.1 }, { sessionId: `session-${i}`, consent: 'granted' }).record) n++;
  assert.ok(n > 850 && n < 1150, `about 10% sampled, got ${n}`);
  assert.equal(sessionBucket('abc'), sessionBucket('abc'));
  assert.ok(sessionBucket('abc') >= 0 && sessionBucket('abc') < 1);
});

test('the rolling buffer keeps the window from a snapshot on, so an error can rescue a session', () => {
  const b = new RollingBuffer(10_000);
  const snaps = [0, 10_000, 20_000, 30_000, 40_000].map((t) => snap(el('p', {}, tx(`s${t}`)), t));
  b.push(meta('https://x.example/', -1));
  for (let t = 0; t <= 40_000; t += 1000) {
    if (t % 10_000 === 0) b.push(snaps[t / 10_000]!);
    else b.push({ type: 3, ts: t, data: { source: 3, id: 1, x: 0, y: t } });
  }
  const out = b.flush();
  assert.equal(out[0]!.type, 4, 'the page address came before the window, so it is put first');
  assert.equal(out[1], snaps[3], 'the window starts at the snapshot that covers it');
  assert.deepEqual(out.slice(1).map((e) => e.ts), [30_000, 31_000, 32_000, 33_000, 34_000, 35_000, 36_000, 37_000, 38_000, 39_000, 40_000]);
  const big = new RollingBuffer(1e9, 5);
  big.push(snaps[0]!);
  for (let i = 1; i <= 4; i++) big.push(snaps[i]!);
  assert.equal(big.flush().length, 5);
  assert.throws(() => new RollingBuffer(0), ReplayPlanError);
});

test('a recorder enforces event, byte and duration limits, and discards sessions that are too short', () => {
  const mk = (limits: Partial<{ maxEvents: number; maxBytes: number; maxDurationMs: number; minDurationMs: number }> = {}) => new SessionRecorder({}, { maxEvents: 5, maxBytes: 1e6, maxDurationMs: 60_000, minDurationMs: 2000, ...limits });
  const mv = (ts: number): ReplayEvent => ({ type: 3, ts, data: { source: 3, id: 1, x: 0, y: 0 } });
  const a = mk();
  for (let i = 0; i < 5; i++) assert.equal(a.accept(mv(i * 1000)).ok, true);
  assert.deepEqual(a.accept(mv(6000)), { ok: false, reason: 'limit-events' });
  assert.deepEqual(a.accept(mv(7000)), { ok: false, reason: 'stopped' });
  assert.deepEqual([a.close().keep, a.close().reason], [true, 'kept up to the limit-events']);
  const b = mk({ maxDurationMs: 3000 });
  b.accept(mv(0));
  assert.deepEqual(b.accept(mv(3001)), { ok: false, reason: 'limit-duration' });
  const c = mk({ maxBytes: 100 });
  assert.deepEqual(c.accept(snap(el('p', {}, tx('a long enough text to pass one hundred bytes of json for sure, yes'))))  , { ok: false, reason: 'limit-bytes' });
  const d = mk();
  d.accept(mv(0));
  d.accept(mv(1000));
  assert.deepEqual([d.close().keep, d.close().reason], [false, 'shorter than the minimum']);
  assert.equal(d.close(true).keep, true, 'an error keeps even a short session');
  assert.equal(mk().close().reason, 'no events');
  const p = new SessionRecorder({ pages: [{ match: '/pay', action: 'pause' }] }, { maxEvents: 9, maxBytes: 1e6, maxDurationMs: 1e6, minDurationMs: 0 });
  p.accept(meta('https://x.example/pay'));
  assert.deepEqual(p.accept(mv(1000)), { ok: false, reason: 'paused' });
});

test('chunks are cut at snapshots and by size, and each snapshot chunk can be played alone', () => {
  const ev: ReplayEvent[] = [meta('https://x.example/', 0), snap(el('p', {}, tx('a')), 1)];
  for (let t = 2; t < 12; t++) ev.push({ type: 3, ts: t, data: { source: 3, id: 1, x: 0, y: t } });
  ev.push(snap(el('p', {}, tx('b')), 20));
  ev.push({ type: 3, ts: 21, data: { source: 3, id: 1, x: 0, y: 1 } });
  const c = chunkSession(ev, { maxEvents: 4, maxBytes: 1e6 });
  assert.deepEqual(c.map((x) => x.events.length), [1, 4, 4, 3, 2]);
  assert.deepEqual(c.map((x) => x.seekable), [false, true, false, false, true]);
  assert.equal(c.reduce((n, x) => n + x.events.length, 0), ev.length);
  assert.equal(c.at(-1)!.endTs, 21);
  assert.deepEqual(c.map((x) => x.index), [0, 1, 2, 3, 4]);
  assert.throws(() => chunkSession(ev, { maxEvents: 0, maxBytes: 1 }), ReplayPlanError);
  const bySize = chunkSession(ev, { maxEvents: 100, maxBytes: 150 });
  assert.ok(bySize.every((x) => x.events.length === 1 || x.bytes <= 150));
  assert.equal(EventType.FullSnapshot, 2);
});

const DAY = 86_400_000;
const plan: TierPlan = { hotDays: 7, warmDays: 30, coldDays: 90 };
const NOW = Date.UTC(2026, 10, 28);
const sess = (id: string, ageDays: number, over: Partial<StoredSession> = {}): StoredSession => ({ id, createdAt: NOW - ageDays * DAY, bytes: 1000, tier: 'hot', ...over });

test('tiers by age, longer for starred and error sessions, held by tickets and legal holds', () => {
  assert.deepEqual(tierFor(sess('a', 3), plan, NOW), { tier: 'hot', reason: 'young' });
  assert.equal(tierFor(sess('a', 8), plan, NOW).tier, 'warm');
  assert.equal(tierFor(sess('a', 40), plan, NOW).tier, 'cold');
  assert.equal(tierFor(sess('a', 100), plan, NOW).tier, 'deleted');
  assert.equal(tierFor(sess('a', 20, { starred: true }), plan, NOW).tier, 'hot', 'three times longer in hot');
  assert.equal(tierFor(sess('a', 100, { hadError: true }), plan, NOW).tier, 'cold');
  assert.deepEqual(tierFor(sess('a', 400, { ticket: 'SUP-9' }), plan, NOW), { tier: 'cold', reason: 'kept: linked to SUP-9' });
  assert.equal(tierFor(sess('a', 400, { legalHold: true }), plan, NOW).reason, 'kept: legal hold');
  assert.throws(() => tierFor(sess('a', 1), { hotDays: 30, warmDays: 7, coldDays: 90 }, NOW), /must grow/);
});

test('sweep lists moves only forward, and never deletes a legal hold', () => {
  const list = [sess('young', 2), sess('old', 8), sess('cold', 40, { tier: 'warm' }), sess('gone', 120, { tier: 'cold' }), sess('held', 500, { tier: 'cold', legalHold: true }), sess('already', 40, { tier: 'cold' })];
  assert.deepEqual(sweep(list, plan, NOW), [
    { id: 'old', from: 'hot', to: 'warm', reason: 'aged past hot' },
    { id: 'cold', from: 'warm', to: 'cold', reason: 'aged past warm' },
    { id: 'gone', from: 'cold', to: 'deleted', reason: 'past retention' },
  ]);
});

test('storage projection from rates: bytes in each tier and in all', () => {
  const p = projectStorage({ sessionsPerDay: 10_000, sampleRate: 0.1, meanBytes: 200_000, plan });
  assert.equal(p.hotBytes, 1000 * 200_000 * 7);
  assert.equal(p.warmBytes, 1000 * 200_000 * 23);
  assert.equal(p.coldBytes, 1000 * 200_000 * 60);
  assert.equal(p.totalBytes, 1000 * 200_000 * 90);
});

// ---------------------------------------------------------------------------------------------------------------
// Selectors, URLs, sampling, buffers, chunks and tiers: the behaviours that were only half pinned down
// ---------------------------------------------------------------------------------------------------------------

const timed = (f: () => unknown): number => {
  const t0 = Date.now();
  f();
  return Date.now() - t0;
};
type Inc = Extract<ReplayEvent, { type: 3 }>;
const mutation = (r: Redactor, data: object, ts = 5000) => (r.event({ type: 3, ts, data: { source: 0, ...data } } as ReplayEvent) as Inc).data as unknown as { texts: { id: number; value: string }[]; attributes: { id: number; attributes: Record<string, string | null> }[]; removes: unknown[]; adds: { parentId: number; node: SNode }[] };
const typed = (r: Redactor, id: number, text: string): string | undefined => ((r.event({ type: 3, ts: 7000, data: { source: 5, id, text } }) as Inc | undefined)?.data as { text: string } | undefined)?.text;
const allTexts = (n: SNode): string[] => (n.type === 'text' ? [n.text!] : (n.children ?? []).flatMap(allTexts));
/** Which of the given nodes end up masked when `sel` is the mask selector: each node holds the text 'ab'. */
const masked = (sel: string, build: () => SNode[]): boolean[] => {
  const nodes = build();
  const out = snapNode(new Redactor({ maskSelectors: [sel] }).event(snap(el('body', {}, ...nodes))));
  return out.children!.map((c) => allTexts(c).join('|').includes('*') && !allTexts(c).join('|').includes('a'));
};

test('selectors that are refused say so by name and in words', () => {
  let err: unknown;
  try {
    parseSelectors(['div:hover']);
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ReplayPlanError);
  assert.equal((err as Error).name, 'ReplayPlanError');
  assert.equal((err as Error).message, 'unsupported selector "div:hover"');
  assert.throws(() => parseSelectors(['a b:hover']), { message: 'unsupported selector "b:hover"' });
  assert.throws(() => parseSelectors(['.']), { message: 'unsupported selector "."' });
  assert.throws(() => parseSelectors(['>']), { message: 'unsupported selector ""' });
  assert.throws(() => parseSelectors(['']), { message: 'an empty selector' });
  assert.throws(() => parseSelectors(['a,']), { message: 'an empty selector' });
  assert.throws(() => parseSelectors(['a, ,b']), { message: 'an empty selector' });
  assert.throws(() => parseSelectors(['  ']), { message: 'an empty selector' });
  assert.throws(() => parseSelectors(['a'.repeat(201)]), { message: 'a selector over 200 characters' });
  assert.doesNotThrow(() => parseSelectors(['a'.repeat(200)]));
  assert.doesNotThrow(() => parseSelectors(['*']));
  assert.doesNotThrow(() => parseSelectors(['*.x', '*[a]', 'div   >   p', 'div>p', 'div >p', 'div> p', 'a  b\tc']));
  assert.throws(() => parseSelectors(['*x']), ReplayPlanError);
});

test('a selector is matched on tag, class, id and each kind of attribute test', () => {
  const t = () => tx('ab');
  assert.deepEqual(masked('p', () => [el('p', {}, t()), el('div', {}, t()), el('P', {}, t())]), [true, false, true]);
  assert.deepEqual(masked('P', () => [el('p', {}, t()), el('div', {}, t())]), [true, false], 'tag names ignore case');
  assert.deepEqual(masked('*', () => [el('p', {}, t()), el('div', {}, t())]), [true, true]);
  assert.deepEqual(masked('*.x', () => [el('p', { class: 'x' }, t()), el('div', {}, t())]), [true, false]);
  assert.deepEqual(masked('p.x', () => [el('p', { class: 'x' }, t()), el('div', { class: 'x' }, t()), el('p', {}, t())]), [true, false, false]);
  assert.deepEqual(masked('.a.b', () => [el('p', { class: 'a b' }, t()), el('p', { class: 'a' }, t()), el('p', { class: 'b c a' }, t()), el('p', { class: 'a  b' }, t())]), [true, false, true, true]);
  assert.deepEqual(masked('.was', () => [el('p', {}, t())]), [false], 'no class attribute, no class');
  assert.deepEqual(masked('.Stryker', () => [el('p', {}, t())]), [false]);
  assert.deepEqual(masked('#i', () => [el('p', { id: 'i' }, t()), el('p', { id: 'j' }, t()), el('p', {}, t())]), [true, false, false]);
  assert.deepEqual(masked('[data-x]', () => [el('p', { 'data-x': '' }, t()), el('p', { 'data-x': 'v' }, t()), el('p', {}, t())]), [true, true, false]);
  assert.deepEqual(masked('[DATA-X]', () => [el('p', { 'data-x': 'v' }, t())]), [true], 'attribute names ignore case');
  assert.deepEqual(masked('[a=b]', () => [el('p', { a: 'b' }, t()), el('p', { a: 'bc' }, t()), el('p', { a: 'cb' }, t()), el('p', {}, t())]), [true, false, false, false]);
  assert.deepEqual(masked('[a="b c"]'.replace(' ', ''), () => [el('p', { a: 'bc' }, t()), el('p', { a: 'b' }, t())]), [true, false]);
  assert.deepEqual(masked('[a=]', () => [el('p', { a: '' }, t()), el('p', { a: 'x' }, t())]), [true, false]);
  assert.deepEqual(masked('[a^=ab]', () => [el('p', { a: 'abc' }, t()), el('p', { a: 'xab' }, t()), el('p', { a: 'ab' }, t()), el('p', {}, t())]), [true, false, true, false]);
  assert.deepEqual(masked('[a$=ab]', () => [el('p', { a: 'xab' }, t()), el('p', { a: 'abx' }, t()), el('p', {}, t())]), [true, false, false]);
  assert.deepEqual(masked('[a*=ab]', () => [el('p', { a: 'xaby' }, t()), el('p', { a: 'xay' }, t()), el('p', {}, t())]), [true, false, false]);
  assert.deepEqual(masked('p.k#i[a^=x][b]', () => [el('p', { class: 'k', id: 'i', a: 'xy', b: '' }, t()), el('p', { class: 'k', id: 'i', a: 'xy' }, t()), el('p', { class: 'k', id: 'i', a: 'y', b: '' }, t())]), [true, false, false]);
  assert.deepEqual(masked('.a, #z', () => [el('p', { class: 'a' }, t()), el('p', { id: 'z' }, t()), el('p', {}, t())]), [true, true, false]);
});

test('descendant and child combinators look at the right ancestors', () => {
  const t = () => tx('ab');
  const tree = (sel: string) => {
    const leaves = { direct: el('p', { class: 'leaf' }, t()), deep: el('p', { class: 'leaf' }, t()), none: el('p', { class: 'leaf' }, t()), other: el('p', { class: 'leaf' }, t()) };
    const body = el('body', {}, el('div', { class: 'box' }, leaves.direct, el('section', {}, el('span', {}, leaves.deep))), el('div', { class: 'other' }, leaves.other), leaves.none);
    const out = snapNode(new Redactor({ maskSelectors: [sel] }).event(snap(body)));
    const hit = (n: SNode) => allTexts(n).every((x) => x === '**');
    return { direct: hit(find(out, (n) => n.id === leaves.direct.id)!), deep: hit(find(out, (n) => n.id === leaves.deep.id)!), none: hit(find(out, (n) => n.id === leaves.none.id)!), other: hit(find(out, (n) => n.id === leaves.other.id)!) };
  };
  assert.deepEqual(tree('.box .leaf'), { direct: true, deep: true, none: false, other: false });
  assert.deepEqual(tree('.box > .leaf'), { direct: true, deep: false, none: false, other: false });
  assert.deepEqual(tree('.box>.leaf'), { direct: true, deep: false, none: false, other: false });
  assert.deepEqual(tree('.box   .leaf'), { direct: true, deep: true, none: false, other: false });
  assert.deepEqual(tree('.box section span > .leaf'), { direct: false, deep: true, none: false, other: false });
  assert.deepEqual(tree('.box > section .leaf'), { direct: false, deep: true, none: false, other: false });
  assert.deepEqual(tree('body > .box .leaf'), { direct: true, deep: true, none: false, other: false });
  assert.deepEqual(tree('body > .leaf'), { direct: false, deep: false, none: true, other: false });
  assert.deepEqual(tree('html .leaf'), { direct: false, deep: false, none: false, other: false });
  assert.deepEqual(tree('.missing .leaf'), { direct: false, deep: false, none: false, other: false });
  assert.deepEqual(tree('.box .other .leaf'), { direct: false, deep: false, none: false, other: false });
});

test('a node added under a parent that was never seen is still judged on its own and does not break matching', () => {
  const r = new Redactor({ maskSelectors: ['.gone p'], maskAllText: false });
  r.event(snap(el('p', {}, tx('x'))));
  const added = mutation(r, { adds: [{ parentId: 777, node: el('p', { class: 'x' }, tx('plain text')) }, { parentId: 778, node: el('input', { type: 'text', value: 'abc' }) }, { parentId: 779, node: tx('bare text') }] }).adds;
  assert.equal(added[2]!.node.text, 'bare text', 'a text node straight under an unknown parent');
  assert.equal(added[0]!.node.children![0]!.text, 'plain text', 'nothing is inherited from an unknown parent');
  assert.equal(added[1]!.node.attrs!['value'], 'abc');
  const all = new Redactor({ maskAllText: true });
  all.event(snap(el('p', {}, tx('x'))));
  assert.equal(mutation(all, { adds: [{ parentId: 777, node: el('p', {}, tx('plain text')) }] }).adds[0]!.node.children![0]!.text, '***** ****', 'an unknown parent does not unmask');
  const blocked = new Redactor({ blockSelectors: ['.gone p'] });
  blocked.event(snap(el('p', {}, tx('x'))));
  assert.deepEqual(mutation(blocked, { adds: [{ parentId: 777, node: el('p', {}, tx('plain text')) }] }).adds[0]!.node.attrs, {});
});

test('nothing is masked, blocked, ignored or unmasked when the plan names nothing', () => {
  const h = el('here', { }, tx('visible a@b.example'), el('input', { type: 'text', value: 'kept' }), tx('also c@d.example'));
  const root = el('stryker', {}, el('was', {}, h));
  const r = new Redactor({});
  const out = snapNode(r.event(snap(root)));
  const inner = out.children![0]!.children![0]!;
  assert.equal(inner.children![0]!.text, 'visible [email]');
  assert.equal(inner.children![1]!.attrs!['value'], 'kept');
  assert.equal(inner.children![2]!.text, 'also [email]');
  assert.deepEqual(r.stats, { masked: 0, blocked: 0, dropped: 0, scrubbed: 2 }, 'only the two texts that changed are counted');
  const everything = snapNode(new Redactor({ maskAllText: true }).event(snap(root)));
  assert.deepEqual(allTexts(everything), ['******* ***********', '**** ***********'], 'with nothing unmasked, everything is');
  const only = new Redactor({ scrubPatterns: false });
  const o2 = snapNode(only.event(snap(el('p', {}, tx('mail a@b.example'), el('input', { value: 'a@b.example' })))));
  assert.equal(o2.children![0]!.text, 'mail a@b.example');
  assert.equal(o2.children![1]!.attrs!['value'], 'a@b.example');
  assert.equal(only.stats.scrubbed, 0);
  assert.equal(((only.event({ type: 3, ts: 2, data: { source: 5, id: o2.children![1]!.id, text: 'a@b.example' } }) as Inc).data as { text: string }).text, 'a@b.example');
});

test('every default field type, autofill hint and tag that holds typed text is masked, and others are not', () => {
  for (const type of ['password', 'email', 'tel', 'number', 'search', 'PASSWORD', 'Search']) assert.equal(snapNode(new Redactor({}).event(snap(el('input', { type, value: 'abcd' })))).attrs!['value'], '****', type);
  for (const type of ['text', 'url', 'checkbox']) assert.equal(snapNode(new Redactor({}).event(snap(el('input', { type, value: 'abcd' })))).attrs!['value'], 'abcd', type);
  assert.equal(snapNode(new Redactor({}).event(snap(el('input', { value: 'abcd' })))).attrs!['value'], 'abcd', 'no type is a text field');
  for (const tag of ['textarea', 'select']) assert.equal(snapNode(new Redactor({}).event(snap(el(tag, { value: 'abcd' })))).attrs!['value'], '****', tag);
  for (const tag of ['div', 'button', 'INPUT']) {
    const v = snapNode(new Redactor({}).event(snap(el(tag, { type: 'password', value: 'abcd' })))).attrs!['value'];
    assert.equal(v, tag === 'INPUT' ? '****' : 'abcd', tag);
  }
  assert.equal(snapNode(new Redactor({ maskSelectors: ['.m'] }).event(snap(el('input', { type: 'text', class: 'm', value: 'abcd' })))).attrs!['value'], '****');
  assert.equal(snapNode(new Redactor({ ignoreSelectors: ['.m'] }).event(snap(el('input', { type: 'text', class: 'm', value: 'abcd' })))).attrs!['value'], '****');
});

test('masking counts what it masks, and only what it changed', () => {
  const r = new Redactor({ maskSelectors: ['.m'] });
  const out = snapNode(r.event(snap(el('div', { class: 'm' }, el('input', { type: 'text', value: 'abc', placeholder: 'Your name', alt: 'Alt text', title: 'Ti', 'aria-label': 'Lbl' }), el('input', { type: 'text', value: '' }), tx('words here')))));
  assert.deepEqual(out.children![0]!.attrs, { type: 'text', value: '***', placeholder: '**** ****', alt: '*** ****', title: '**', 'aria-label': '***' });
  assert.equal(out.children![1]!.attrs!['value'], '');
  assert.equal(r.stats.masked, 6, 'value, placeholder, alt, title, aria-label and the text; the empty value changed nothing');
  const plain = snapNode(new Redactor({}).event(snap(el('div', {}, el('input', { type: 'text', value: 'abc', placeholder: 'Your name', alt: 'Alt text', title: 'Ti', 'aria-label': 'Lbl' })))));
  assert.deepEqual(plain.children![0]!.attrs, { type: 'text', value: 'abc', placeholder: 'Your name', alt: 'Alt text', title: 'Ti', 'aria-label': 'Lbl' });
});

test('elements keep their own shape in the output; a box keeps only the sizes it has', () => {
  const r = new Redactor({ blockSelectors: ['.b'] });
  const out = r.event(snap(el('body', {}, el('div', { class: 'b', width: '10' }, tx('x')), el('p', {}))));
  const doc = (out as Extract<ReplayEvent, { type: 2 }>).data.node;
  assert.deepEqual(Object.keys(doc).sort(), ['attrs', 'children', 'id', 'type']);
  assert.equal(doc.type, 'document');
  const body = doc.children![0]!;
  assert.equal(body.tag, 'body');
  assert.deepEqual(body.children![0], { id: body.children![0]!.id, type: 'element', tag: 'div', attrs: { 'data-replay-blocked': 'true', width: '10' }, children: [] });
  assert.deepEqual(body.children![1], { id: body.children![1]!.id, type: 'element', tag: 'p', attrs: {}, children: [] });
  const bare = snapNode(new Redactor({}).event(snap({ id: ++nid, type: 'element', tag: 'Section' })));
  assert.deepEqual(bare, { id: bare.id, type: 'element', tag: 'Section', attrs: {}, children: [] });
});

test('script and style text never leaves the page, and text under a blocked element is empty', () => {
  const root = el('body', {}, el('script', {}, tx('secret()')), el('style', {}, tx('.a{}')), el('div', { class: 'b' }, el('p', {}, tx('inner'))));
  const r = new Redactor({ blockSelectors: ['.b'] });
  const out = snapNode(r.event(snap(root)));
  assert.deepEqual(out.children!.slice(0, 2).map((c) => c.children![0]), [{ id: root.children![0]!.children![0]!.id, type: 'text', text: '' }, { id: root.children![1]!.children![0]!.id, type: 'text', text: '' }]);
  const box = root.children![2]!;
  const m = mutation(r, { adds: [{ parentId: box.id, node: tx('late text') }, { parentId: box.children![0]!.id, node: el('b', {}, tx('late')) }], texts: [{ id: box.children![0]!.id, value: 'x' }], attributes: [{ id: box.children![0]!.id, attributes: { value: 'v', class: 'c' } }] });
  assert.deepEqual(m.adds[0]!.node, { id: m.adds[0]!.node.id, type: 'text', text: '' });
  assert.deepEqual(m.adds[1]!.node.attrs, { 'data-replay-blocked': 'true' });
  assert.deepEqual(m.texts, [{ id: box.children![0]!.id, value: '' }]);
  assert.deepEqual(m.attributes, [{ id: box.children![0]!.id, attributes: {} }], 'a node inside a box has no attributes to send');
  assert.equal(typed(r, box.children![0]!.id, 'x'), undefined);
  const deeper = el('div', { class: 'b' }, el('p', {}, el('em', {}, tx('deep'))));
  const r2 = new Redactor({ blockSelectors: ['.b'] });
  r2.event(snap(el('body', {}, deeper)));
  assert.equal(typed(r2, deeper.children![0]!.children![0]!.children![0]!.id, 'x'), undefined);
  assert.equal(mutation(r2, { texts: [{ id: deeper.children![0]!.children![0]!.children![0]!.id, value: 'x' }] }).texts[0]!.value, '');
  assert.equal(r2.stats.dropped, 1, 'one typed event dropped');
});

test('address attributes: schemes only count at the start, long data urls go, short ones stay, custom parameter lists apply', () => {
  const at = (attrs: Record<string, string>, plan: object = {}) => snapNode(new Redactor(plan).event(snap(el('a', attrs)))).attrs!;
  assert.deepEqual(at({ href: 'https://x.example/?next=javascript:alert(1)' }), { href: 'https://x.example/?next=javascript:alert(1)' });
  assert.equal(at({ href: `https://x.example/?q=data:${'a'.repeat(3000)}` })['href']?.length, `https://x.example/?q=data:${'a'.repeat(3000)}`.length, 'a long address is not a data url');
  assert.equal(at({ src: `data:text/plain,${'a'.repeat(2048 - 16)}` })['src']?.length, 2048, 'exactly 2048 characters is kept');
  assert.equal(at({ src: `data:text/plain,${'a'.repeat(2049 - 16)}` })['src'], undefined);
  assert.deepEqual(at({ href: 'https://x.example/?data:=1&token=abc' }), { href: 'https://x.example/?data%3A=1&token=%5Bredacted%5D' });
  assert.deepEqual(at({ href: '/a?foo=1&token=2' }, { scrubParams: ['foo'] }), { href: '/a?foo=%5Bredacted%5D&token=2' });
  assert.deepEqual(at({ href: '/a?foo=1&token=2' }), { href: '/a?foo=1&token=%5Bredacted%5D' });
  assert.deepEqual(at({ action: '/a?sig=1', poster: '/p?sig=1', src: '/s?sig=1', other: '/o?sig=1' }), { action: '/a?sig=%5Bredacted%5D', poster: '/p?sig=%5Bredacted%5D', src: '/s?sig=%5Bredacted%5D', other: '/o?sig=1' });
  assert.deepEqual(at({ HREF: '/a?sig=1' }), { href: '/a?sig=%5Bredacted%5D' });
});

test('mutated addresses: javascript goes to nothing, others are scrubbed with the plan\'s own parameter list', () => {
  const link = el('a', { href: '/x' });
  const r = new Redactor({ scrubParams: ['foo'] });
  r.event(snap(el('body', {}, link)));
  const a = mutation(r, { attributes: [{ id: link.id, attributes: { href: 'javascript:alert(1)', src: 'https://x.example/?foo=1&token=2', class: 'k' } }] }).attributes[0]!.attributes;
  assert.deepEqual(a, { href: '', src: 'https://x.example/?foo=%5Bredacted%5D&token=2', class: 'k' });
  const b = mutation(new Redactor({}), { attributes: [] });
  assert.deepEqual(b, { source: 0, texts: [], attributes: [], removes: [], adds: [] });
});

test('mutations carry back what they removed, and a removed node is forgotten', () => {
  const list = el('ul', {}, el('li', {}, tx('one')));
  const r = new Redactor({});
  r.event(snap(el('body', {}, list)));
  const li = list.children![0]!;
  const removes = [{ parentId: list.id, id: li.id }];
  assert.deepEqual(mutation(r, { removes }).removes, removes);
  assert.equal(typed(r, li.id, 'late'), undefined, 'events about a removed node are dropped');
  assert.equal(r.stats.dropped, 1);
  assert.equal(mutation(r, { texts: [{ id: li.children![0]!.id, value: 'ghost' }] }).texts[0]!.value, '*****', 'its text is gone too, and unknown text is masked');
});

test('page rules: a bad address reads as the root, an exact glob stays exact, and counts go up by one', () => {
  const r = new Redactor({ pages: [{ match: '/', action: 'pause' }, { match: '/a.b', action: 'mask-all' }, { match: '/s/*', action: 'mask-all' }, { match: '/q/**', action: 'pause' }] });
  r.event(meta('http://[bad'));
  assert.equal(r.paused, true);
  assert.equal(r.event(snap(el('p', {}, tx('x')))), undefined);
  assert.equal(r.stats.dropped, 1);
  assert.equal(r.event({ type: 3, ts: 1, data: { source: 3, id: 1, x: 0, y: 0 } }), undefined);
  assert.equal(r.stats.dropped, 2);
  const mk = (path: string) => {
    r.event(meta(`https://x.example${path}`));
    return r.paused ? 'pause' : (snapNode(r.event(snap(el('p', {}, tx('Jane'))))).children![0]!.text === '****' ? 'mask-all' : 'record');
  };
  assert.equal(mk('/a.b'), 'mask-all');
  assert.equal(mk('/axb'), 'record', 'a dot in a glob is a dot');
  assert.equal(mk('/a.bc'), 'record', 'and the glob matches the whole path');
  assert.equal(mk('/s/one'), 'mask-all');
  assert.equal(mk('/s/one/two'), 'record', 'one star stays inside a segment');
  assert.equal(mk('/q/one/two'), 'pause', 'two stars cross segments');
  assert.equal(mk('/other'), 'record');
  const custom = new Redactor({ scrubParams: ['foo'] });
  assert.equal((custom.event(meta('https://x.example/p?foo=1&token=2')) as Extract<ReplayEvent, { type: 4 }>).data.href, 'https://x.example/p?foo=%5Bredacted%5D&token=2');
  assert.equal((new Redactor({}).event(meta('https://x.example/p?foo=1&token=2')) as Extract<ReplayEvent, { type: 4 }>).data.href, 'https://x.example/p?foo=1&token=%5Bredacted%5D');
});

test('page rule expressions: too long or able to run for ever are refused, ordinary ones are kept', () => {
  const re = (src: string) => () => new Redactor({ pages: [{ match: `re:${src}`, action: 'pause' }] });
  assert.doesNotThrow(re('^/' + 'a'.repeat(198)));
  assert.throws(re('^/' + 'a'.repeat(199)), /too long or could run for ever/);
  assert.doesNotThrow(re('^(ab)+$'));
  assert.doesNotThrow(re('^/(a|b)/x$'));
  for (const bad of ['(ab+)+', '(a+b)+', '(a*)*', '(a+){2,}', '(ab*c)*']) assert.throws(re(bad), /could run for ever/, bad);
});

test('the default address parameters are all redacted, in any case', () => {
  const names = ['token', 'access_token', 'id_token', 'auth', 'key', 'api_key', 'apikey', 'password', 'secret', 'session', 'sid', 'code', 'signature', 'sig'];
  assert.deepEqual([...DEFAULT_SCRUB_PARAMS], names);
  for (const name of names) {
    assert.equal(scrubUrl(`https://x.example/p?${name}=v&keep=1`), `https://x.example/p?${name}=%5Bredacted%5D&keep=1`, name);
    assert.equal(scrubUrl(`/p?${name.toUpperCase()}=v`), `/p?${name.toUpperCase()}=%5Bredacted%5D`, name);
  }
  assert.equal(scrubUrl('/p?token=1&token=2'), '/p?token=%5Bredacted%5D');
  assert.equal(scrubUrl('https://x.example/p?a=1', ['A']), 'https://x.example/p?a=%5Bredacted%5D');
});

test('addresses: only a real scheme makes one absolute, only secret fragments are replaced, user names always go', () => {
  assert.equal(scrubUrl('/x?next=http://y.example/'), '/x?next=http://y.example/');
  assert.equal(scrubUrl('//cdn.example/x?token=1'), '/x?token=%5Bredacted%5D');
  assert.equal(scrubUrl('https://only@x.example/p'), 'https://x.example/p');
  assert.equal(scrubUrl('https://:pw@x.example/p'), 'https://x.example/p');
  assert.equal(scrubUrl('/page#section-2'), '/page#section-2');
  assert.equal(scrubUrl('https://x.example/p#top'), 'https://x.example/p#top');
  assert.equal(scrubUrl('/p#state=1&token=abc'), '/p#[redacted]');
  assert.equal(scrubUrl('/p#/route?code=1'), '/p#[redacted]');
  assert.equal(scrubUrl('/p#id_token=1'), '/p#[redacted]');
  assert.equal(scrubUrl('/p#access_token=1'), '/p#[redacted]');
  assert.equal(scrubUrl('/p#mycode=1'), '/p#mycode=1', 'a longer name is not a secret name');
});

test('text scrubbing: card numbers by Luhn, phone numbers by digit count', () => {
  for (const n of ['5500000000000004', '378282246310005', '6011111111111117', '4012888888881881', '30569309025904', '4111-1111-1111-1111', '5500 0000 0000 0004']) assert.equal(scrubText(`pay ${n} now`), 'pay [card] now', n);
  for (const n of ['5500000000000005', '6011111111111118', '4111 1111 1111 1112']) assert.equal(scrubText(n), n, `${n} fails Luhn`);
  assert.equal(scrubText('378282246310006'), '[phone]', 'fifteen digits that fail Luhn are a phone-sized number');
  assert.equal(scrubText('937-555-0100'), '[phone]');
  assert.equal(scrubText('937 555 0100'), '[phone]', 'exactly ten digits');
  assert.equal(scrubText('937 555 010'), '937 555 010', 'nine digits');
  assert.equal(scrubText('123456789012345'), '[phone]', 'exactly fifteen digits');
  assert.equal(scrubText('1234567890123456789'), '1234567890123456789', 'longer than a phone');
  assert.equal(scrubText('+44 20 7946 0958'), '[phone]');
  assert.equal(scrubText('a937-555-0100'), 'a937-555-0100', 'inside a word');
  assert.equal(scrubText('id-937-555-0100'), 'id-937-555-0100');
  assert.equal(scrubText('(937) 555-0100'), '([phone]', 'the digits go, the opening bracket stays');
});

test('sampling: an exact-rate session is out, the decision always says why, and options default sensibly', () => {
  const ok = { sessionId: 'abc', consent: 'granted' as const };
  const b = sessionBucket('abc');
  assert.deepEqual(decideRecording({ rate: b }, ok), { record: false, buffer: false, reason: 'sampled out' });
  assert.deepEqual(decideRecording({ rate: Math.min(1, b + 1e-9) }, ok), { record: true, buffer: false, reason: 'sampled in' });
  assert.deepEqual(decideRecording({ rate: 1 }, ok), { record: true, buffer: false, reason: 'sampled in' });
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, doNotTrack: true }), { record: false, buffer: false, reason: 'Do Not Track' });
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, globalPrivacyControl: true }), { record: false, buffer: false, reason: 'Global Privacy Control' });
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, consent: 'denied' }), { record: false, buffer: false, reason: 'consent denied' });
  assert.deepEqual(decideRecording({ rate: 1, excludeRegions: ['DE'] }, { ...ok, region: 'DE' }), { record: false, buffer: false, reason: 'region DE excluded' });
  assert.deepEqual(decideRecording({ rate: 0 }, ok), { record: false, buffer: false, reason: 'sampled out' });
  assert.deepEqual(decideRecording({ rate: 0, errorWindowMs: 0 }, ok), { record: false, buffer: false, reason: 'sampled out' });
  assert.equal(decideRecording({ rate: 0, errorWindowMs: 1 }, ok).buffer, true);
  assert.throws(() => decideRecording({ rate: -0.1 }, ok), { message: 'the sampling rate is from 0 to 1' });
  assert.throws(() => decideRecording({ rate: 1.1 }, ok), { message: 'the sampling rate is from 0 to 1' });
  assert.throws(() => decideRecording({ rate: NaN }, ok), ReplayPlanError);
  assert.doesNotThrow(() => decideRecording({ rate: 0 }, ok));
  assert.doesNotThrow(() => decideRecording({ rate: 1 }, ok));
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, region: 'DE' }), { record: true, buffer: false, reason: 'sampled in' }, 'a region with no exclusion list');
  assert.deepEqual(decideRecording({ rate: 1, excludeRegions: ['FR'] }, { ...ok, region: 'DE' }).record, true);
  assert.deepEqual(decideRecording({ rate: 0 }, { ...ok, userId: 'u1' }), { record: false, buffer: false, reason: 'sampled out' }, 'a user with no force list');
  assert.deepEqual(decideRecording({ rate: 0, forceUsers: ['u2'] }, { ...ok, userId: 'u1' }).record, false);
  assert.deepEqual(decideRecording({ rate: 0, forceUsers: ['u1'] }, ok).record, false, 'no user id, no force');
  assert.deepEqual(decideRecording({ rate: 0, forceUsers: ['u1'] }, { ...ok, userId: 'u1' }), { record: true, buffer: false, reason: 'user always recorded' });
  assert.deepEqual(decideRecording({ rate: 1, excludeRegions: ['DE'], forceUsers: ['u1'] }, { ...ok, region: 'DE', userId: 'u1' }), { record: false, buffer: false, reason: 'region DE excluded' }, 'a region ban beats a forced user');
  assert.deepEqual(decideRecording({ rate: 1, requireConsent: true }, { ...ok, consent: 'unknown' }).record, false);
  assert.deepEqual(decideRecording({ rate: 1, respectSignals: true }, { ...ok, doNotTrack: true }).record, false);
  assert.deepEqual(decideRecording({ rate: 1 }, { ...ok, doNotTrack: false, globalPrivacyControl: false }).record, true);
  assert.equal(decideRecording({ rate: 1 }, { ...ok, doNotTrack: true, globalPrivacyControl: true }).reason, 'Global Privacy Control');
});

test('the rolling buffer: segments begin at snapshots, old ones go only when the next covers the window, and the count is kept', () => {
  const mv = (ts: number): ReplayEvent => ({ type: 3, ts, data: { source: 3, id: 1, x: 0, y: ts } });
  const sn = (ts: number) => snap(el('p', {}, tx(`s${ts}`)), ts);
  const b = new RollingBuffer(100);
  b.push(sn(0));
  b.push(mv(10));
  b.push(sn(50));
  b.push(mv(60));
  assert.deepEqual(b.flush().map((e) => e.ts), [0, 10, 50, 60], 'the first segment is kept until the second one covers the window');
  b.push(mv(149));
  assert.deepEqual(b.flush().map((e) => e.ts), [0, 10, 50, 60, 149]);
  b.push(mv(151));
  assert.deepEqual(b.flush().map((e) => e.ts), [50, 60, 149, 151], 'the snapshot at 50 is now the oldest, and the cutoff is 51');
  assert.equal(b.flush()[0]!.type, 2);
  b.push(mv(1000));
  assert.deepEqual(b.flush().map((e) => e.ts), [50, 60, 149, 151, 1000], 'a lone segment is never dropped');
  b.push(sn(1001));
  assert.deepEqual(b.flush().map((e) => e.ts), [50, 60, 149, 151, 1000, 1001], 'the new snapshot is inside the window, so the older segment is still needed');
  b.push(mv(1100));
  assert.deepEqual(b.flush().map((e) => e.ts), [50, 60, 149, 151, 1000, 1001, 1100]);
  b.push(mv(1101));
  assert.deepEqual(b.flush().map((e) => e.ts), [1001, 1100, 1101], 'the snapshot at 1001 now reaches back to the cutoff');
  const first = new RollingBuffer(100);
  first.push(mv(1));
  first.push(sn(2));
  first.push(sn(3));
  assert.deepEqual(first.flush().map((e) => e.ts), [1, 2, 3]);
  first.push(mv(200));
  assert.deepEqual(first.flush().map((e) => e.ts), [3, 200]);
  const capped = new RollingBuffer(1e9, 6);
  for (let i = 0; i < 4; i++) {
    capped.push(sn(i * 10));
    capped.push(mv(i * 10 + 1));
  }
  assert.deepEqual(capped.flush().map((e) => e.ts), [10, 11, 20, 21, 30, 31], 'the oldest segments go when there are more than six events');
  const exact = new RollingBuffer(1e9, 4);
  for (let i = 0; i < 2; i++) {
    exact.push(sn(i * 10));
    exact.push(mv(i * 10 + 1));
  }
  assert.equal(exact.flush().length, 4, 'exactly the maximum is kept');
  exact.push(sn(30));
  assert.deepEqual(exact.flush().map((e) => e.ts), [10, 11, 30], 'one more and the oldest segment goes; the count follows');
  exact.push(mv(31));
  exact.push(mv(32));
  assert.deepEqual(exact.flush().map((e) => e.ts), [30, 31, 32], 'at five events the older segment goes again');
  assert.equal(new RollingBuffer(5).maxEvents, 5000);
  assert.equal(new RollingBuffer(5).windowMs, 5);
  assert.throws(() => new RollingBuffer(0), { message: 'the window must be more than 0 ms' });
  assert.throws(() => new RollingBuffer(NaN), ReplayPlanError);
  assert.throws(() => new RollingBuffer(-1), ReplayPlanError);
});

test('chunks: size limits are exact, a chunk is seekable when it holds a snapshot anywhere, and bad limits are refused with a reason', () => {
  const mv = (ts: number): ReplayEvent => ({ type: 3, ts, data: { source: 3, id: 1, x: 0, y: ts } });
  const sn = (ts: number) => snap(el('p', {}, tx('s')), ts);
  assert.throws(() => chunkSession([], { maxEvents: 0, maxBytes: 5 }), { message: 'chunks need room for at least one event' });
  assert.throws(() => chunkSession([], { maxEvents: 5, maxBytes: 0 }), { message: 'chunks need room for at least one event' });
  assert.doesNotThrow(() => chunkSession([], { maxEvents: 1, maxBytes: 1 }));
  assert.deepEqual(chunkSession([], { maxEvents: 1, maxBytes: 1 }), []);
  const ev = [mv(1), mv(2), mv(3), mv(4)];
  const one = eventBytes(ev[0]!);
  const exact = chunkSession(ev, { maxEvents: 99, maxBytes: one * 2 });
  assert.deepEqual(exact.map((c) => [c.events.length, c.bytes]), [[2, one * 2], [2, one * 2]], 'a chunk of exactly maxBytes is allowed');
  const tight = chunkSession(ev, { maxEvents: 99, maxBytes: one * 2 - 1 });
  assert.deepEqual(tight.map((c) => c.events.length), [1, 1, 1, 1]);
  assert.deepEqual(chunkSession(ev, { maxEvents: 99, maxBytes: 1 }).map((c) => c.events.length), [1, 1, 1, 1], 'an event bigger than the limit still gets a chunk of its own');
  assert.deepEqual(chunkSession(ev, { maxEvents: 1, maxBytes: 1e6 }).map((c) => c.bytes), [one, one, one, one]);
  const mixed = chunkSession([mv(1), mv(2), sn(3), mv(4), mv(5), sn(6)], { maxEvents: 10, maxBytes: 1e6 });
  assert.deepEqual(mixed.map((c) => [c.events.length, c.seekable, c.startTs, c.endTs]), [[2, false, 1, 2], [3, true, 3, 5], [1, true, 6, 6]]);
  const late = chunkSession([mv(1), mv(2), mv(3)], { maxEvents: 10, maxBytes: 1e6 });
  assert.equal(late[0]!.seekable, false);
  assert.equal(late[0]!.bytes, ev.slice(0, 3).reduce((n, e) => n + eventBytes(e), 0));
  const hidden = chunkSession([sn(1), mv(2)], { maxEvents: 10, maxBytes: 1e6 });
  assert.equal(hidden[0]!.seekable, true);
  assert.equal(chunkSession([meta('https://x.example/', 0)], { maxEvents: 5, maxBytes: 1e6 })[0]!.seekable, false);
});

test('a recorder stops at exactly its limits, and the numbers it reports are the ones it kept', () => {
  const mv = (ts: number): ReplayEvent => ({ type: 3, ts, data: { source: 3, id: 1, x: 0, y: 0 } });
  const one = eventBytes(mv(0));
  const lim = (over: object = {}) => ({ maxEvents: 100, maxBytes: 1e6, maxDurationMs: 1000, minDurationMs: 0, ...over });
  const a = new SessionRecorder({}, lim());
  assert.equal(a.accept(mv(0)).ok, true);
  assert.equal(a.accept(mv(1000)).ok, true, 'exactly the maximum duration is allowed');
  assert.deepEqual(a.accept(mv(1001)), { ok: false, reason: 'limit-duration' });
  assert.equal(a.stoppedBecause, 'limit-duration');
  const b = new SessionRecorder({}, lim({ maxBytes: one * 2 }));
  assert.equal(b.accept(mv(0)).ok, true);
  assert.equal(b.bytes, one);
  assert.equal(b.accept(mv(1)).ok, true, 'exactly the maximum bytes is allowed');
  assert.equal(b.bytes, one * 2);
  assert.deepEqual(b.accept(mv(2)), { ok: false, reason: 'limit-bytes' });
  assert.equal(b.bytes, one * 2, 'a refused event adds nothing');
  assert.equal(new SessionRecorder({}, lim()).bytes, 0);
  assert.equal(new SessionRecorder({}, lim()).stoppedBecause, undefined);
  const t0 = new SessionRecorder({}, lim({ maxDurationMs: 5000, maxEvents: 1 }));
  t0.accept(mv(100));
  assert.deepEqual(t0.accept(mv(4000)), { ok: false, reason: 'limit-events' });
  const dropped = new SessionRecorder({ ignoreSelectors: ['.i'] }, lim());
  const field = el('input', { class: 'i', type: 'text' });
  dropped.accept(snap(el('form', {}, field)));
  assert.deepEqual(dropped.accept({ type: 3, ts: 1, data: { source: 5, id: field.id, text: 'x' } }), { ok: false, reason: 'dropped' });
  const c = new SessionRecorder({}, lim({ minDurationMs: 500 }));
  c.accept(mv(0));
  c.accept(mv(500));
  assert.deepEqual([c.close().keep, c.close().reason, c.close().durationMs], [true, 'kept', 500], 'exactly the minimum is long enough');
  const d = new SessionRecorder({}, lim({ minDurationMs: 500 }));
  d.accept(mv(10));
  d.accept(mv(509));
  assert.deepEqual(d.close(), { keep: false, reason: 'shorter than the minimum', events: [], durationMs: 499 });
  assert.deepEqual(new SessionRecorder({}, lim()).close(), { keep: false, reason: 'no events', events: [], durationMs: 0 });
  const e = new SessionRecorder({}, lim());
  e.accept(mv(100));
  e.accept(mv(160));
  assert.equal(e.close().durationMs, 60, 'the span of the kept events');
  assert.equal(e.close().events.length, 2);
});

test('tiers: each boundary belongs to the older tier, and a plan must not shrink', () => {
  const at = (age: number, over: Partial<StoredSession> = {}) => tierFor(sess('a', age, over), plan, NOW);
  assert.deepEqual([at(6.99).tier, at(7).tier, at(29.99).tier, at(30).tier, at(89.99).tier, at(90).tier], ['hot', 'warm', 'warm', 'cold', 'cold', 'deleted']);
  assert.deepEqual(at(7), { tier: 'warm', reason: 'aged past hot' });
  assert.deepEqual(at(30), { tier: 'cold', reason: 'aged past warm' });
  assert.deepEqual(at(90), { tier: 'deleted', reason: 'past retention' });
  assert.deepEqual([at(20.99, { starred: true }).tier, at(21, { starred: true }).tier, at(89.99, { hadError: true }).tier, at(90, { hadError: true }).tier, at(269.99, { starred: true }).tier, at(270, { starred: true }).tier], ['hot', 'warm', 'warm', 'cold', 'cold', 'deleted']);
  assert.equal(tierFor(sess('a', 10, { starred: true }), { ...plan, keepFactor: 1 }, NOW).tier, 'warm');
  assert.equal(tierFor(sess('a', 179, { starred: true }), { ...plan, keepFactor: 2 }, NOW).tier, 'cold');
  assert.equal(tierFor(sess('a', 180, { starred: true }), { ...plan, keepFactor: 2 }, NOW).tier, 'deleted');
  assert.equal(at(400, { ticket: 'SUP-9', legalHold: true }).reason, 'kept: legal hold');
  assert.deepEqual(at(1, { ticket: 'SUP-9' }), { tier: 'hot', reason: 'young' });
  assert.deepEqual(at(40, { legalHold: true }), { tier: 'cold', reason: 'kept: legal hold' });
  const bad = (p: TierPlan) => () => tierFor(sess('a', 1), p, NOW);
  assert.throws(bad({ hotDays: 0, warmDays: 7, coldDays: 90 }), /must grow/);
  assert.throws(bad({ hotDays: -1, warmDays: 7, coldDays: 90 }), /must grow/);
  assert.throws(bad({ hotDays: 30, warmDays: 7, coldDays: 90 }), /must grow/);
  assert.throws(bad({ hotDays: 7, warmDays: 30, coldDays: 20 }), /must grow/);
  assert.doesNotThrow(bad({ hotDays: 7, warmDays: 7, coldDays: 7 }));
  assert.doesNotThrow(bad({ hotDays: 1, warmDays: 7, coldDays: 7 }));
  assert.deepEqual(tierFor(sess('a', 6), { hotDays: 7, warmDays: 7, coldDays: 7 }, NOW), { tier: 'hot', reason: 'young' });
  assert.equal(tierFor(sess('a', 7), { hotDays: 7, warmDays: 7, coldDays: 7 }, NOW).tier, 'deleted');
});

test('sweep: a legal hold that has aged out stays where it is, a deletion is listed for others, and the order of tiers is respected', () => {
  const list = [sess('held', 500, { tier: 'warm', legalHold: true }), sess('gone', 500, { tier: 'cold' }), sess('ticket', 500, { tier: 'warm', ticket: 'T-1' }), sess('same', 40, { tier: 'cold' }), sess('backwards', 1, { tier: 'cold' }), sess('heldcold', 500, { tier: 'cold', legalHold: true })];
  assert.deepEqual(sweep(list, plan, NOW), [
    { id: 'held', from: 'warm', to: 'cold', reason: 'kept: legal hold' },
    { id: 'gone', from: 'cold', to: 'deleted', reason: 'past retention' },
    { id: 'ticket', from: 'warm', to: 'cold', reason: 'kept: linked to T-1' },
  ]);
  assert.deepEqual(sweep([sess('held', 500, { tier: 'warm', legalHold: true })], plan, NOW), [{ id: 'held', from: 'warm', to: 'cold', reason: 'kept: legal hold' }]);
  assert.deepEqual(sweep([sess('x', 100, { tier: 'hot' })], plan, NOW), [{ id: 'x', from: 'hot', to: 'deleted', reason: 'past retention' }]);
});

test('the storage projection has no negative or fractional bytes', () => {
  const p = projectStorage({ sessionsPerDay: 3, sampleRate: 0.333, meanBytes: 1001, plan: { hotDays: 1, warmDays: 2, coldDays: 4 } });
  const perDay = 3 * 0.333 * 1001;
  assert.deepEqual(p, { hotBytes: Math.round(perDay), warmBytes: Math.round(perDay), coldBytes: Math.round(perDay * 2), totalBytes: Math.round(perDay * 4) });
  assert.ok(Object.values(p).every(Number.isInteger));
});

// ---------------------------------------------------------------------------------------------------------------
// Hostile pages: masking that must not be bypassed, scripts that must not replay, input that must not hang
// ---------------------------------------------------------------------------------------------------------------

test('scrubbing long or crafted text takes bounded time and still finds the data', () => {
  for (const [name, text] of [['letters', 'a'.repeat(200_000)], ['digits', '1'.repeat(200_000)], ['dots', 'a.'.repeat(100_000)], ['at signs', 'a@'.repeat(100_000)], ['domain labels', 'a@' + 'b.'.repeat(60_000)], ['spaced digits', '1 '.repeat(100_000) + 'x'], ['dotted digits', '1.'.repeat(100_000) + 'x'], ['long labels', 'x@' + `${'a'.repeat(60)}.`.repeat(3000)]] as const) {
    const ms = timed(() => scrubText(text));
    assert.ok(ms < 1500, `${name} took ${ms} ms`);
  }
  assert.equal(scrubText(`${'a'.repeat(5000)} mail jane@example.com`), `${'a'.repeat(5000)} mail [email]`);
  assert.equal(scrubText('mail josé@exämple.com ok'), 'mail [email] ok', 'letters beyond ASCII do not hide an address');
  assert.equal(scrubText('x'.repeat(400) + '@example.com'), '[email]', 'a long name before @ is removed whole');
});

test('masking does not depend on the case an attribute is written in', () => {
  const out = snapNode(new Redactor({ maskSelectors: ['[data-secret]'] }).event(snap(el('form', {}, el('input', { TYPE: 'Password', VALUE: 'hunter22' }), el('input', { Type: 'text', AutoComplete: 'CC-Number', Value: '4111111111111111' }), el('div', { 'DATA-SECRET': '1' }, tx('Jane Doe'))))));
  assert.deepEqual(out.children!.slice(0, 2).map((c) => c.attrs!['value']), ['********', '****************']);
  assert.equal(out.children![2]!.children![0]!.text, '**** ***');
  const named = snapNode(new Redactor({ blockSelectors: ['#Banner'] }).event(snap(el('div', { ID: 'Banner' }, tx('x')))));
  assert.deepEqual(named.attrs, { 'data-replay-blocked': 'true' });
});

test('autofill hints for passwords, one-time codes, e-mail and phone mask a field whatever its type', () => {
  for (const hint of ['current-password', 'new-password', 'one-time-code', 'email', 'tel', 'tel-national', 'billing cc-number', 'section-a shipping email']) {
    const out = snapNode(new Redactor({}).event(snap(el('input', { type: 'text', autocomplete: hint, value: 'secret' }))));
    assert.equal(out.attrs!['value'], '******', hint);
  }
  assert.equal(snapNode(new Redactor({}).event(snap(el('input', { type: 'text', autocomplete: 'organization', value: 'Acme' })))).attrs!['value'], 'Acme');
});

test('the text inside a text area is what a person typed, so it is masked', () => {
  const area = el('textarea', {}, tx('Dear Dr Smith, my SSN is private'));
  const r = new Redactor({});
  const out = snapNode(r.event(snap(el('form', {}, area))));
  assert.equal(out.children![0]!.children![0]!.text, '**** ** ****** ** *** ** *******');
  const textId = area.children![0]!.id;
  assert.equal(mutation(r, { texts: [{ id: textId, value: 'more words' }] }).texts[0]!.value, '**** *****');
  const sel = snapNode(new Redactor({}).event(snap(el('select', {}, el('option', { value: 'a' }, tx('Choice A')))))).children![0]!;
  assert.equal(sel.children![0]!.text, 'Choice A', 'option labels are page content');
});

test('a field that becomes a password field, or gains a masked class, is masked from then on', () => {
  const f = el('input', { type: 'text', value: '' });
  const g = el('div', { class: 'plain' }, tx('visible'));
  const r = new Redactor({ maskSelectors: ['.private'] });
  r.event(snap(el('form', {}, f, g)));
  assert.equal((r.event({ type: 3, ts: 2, data: { source: 5, id: f.id, text: 'abc' } }) as Extract<ReplayEvent, { type: 3 }>).data.source, 5);
  const m1 = mutation(r, { attributes: [{ id: f.id, attributes: { type: 'password', value: 'pw' } }] });
  assert.deepEqual(m1.attributes[0]!.attributes, { type: 'password', value: '**' });
  assert.equal(((r.event({ type: 3, ts: 3, data: { source: 5, id: f.id, text: 'hunter22' } }) as Extract<ReplayEvent, { type: 3 }>).data as { text: string }).text, '********');
  mutation(r, { attributes: [{ id: g.id, attributes: { class: 'plain private' } }] });
  assert.equal(mutation(r, { texts: [{ id: g.children![0]!.id, value: 'Jane' }] }).texts[0]!.value, '****');
  const ign = el('input', { type: 'text' });
  const r2 = new Redactor({ ignoreSelectors: ['[data-ignore]'] });
  r2.event(snap(el('form', {}, ign)));
  mutation(r2, { attributes: [{ id: ign.id, attributes: { 'data-ignore': '' } }] });
  assert.equal(r2.event({ type: 3, ts: 3, data: { source: 5, id: ign.id, text: 'x' } }), undefined);
  const r3 = new Redactor({});
  r3.event(snap(el('form', {}, ign)));
  assert.deepEqual(mutation(r3, { attributes: [{ id: ign.id, attributes: { type: 'password', onfocus: 'x()', title: null } }] }).attributes[0]!.attributes, { type: 'password', title: null });
});

test('events about a node that was never seen are masked or dropped, never passed through', () => {
  const r = new Redactor({});
  r.event(snap(el('p', {}, tx('x'))));
  assert.equal(r.event({ type: 3, ts: 2, data: { source: 5, id: 9999, text: 'typed secret' } }), undefined, 'typed text for an unknown field is dropped');
  assert.equal(r.stats.dropped, 1);
  const m = mutation(r, { texts: [{ id: 9999, value: 'Jane Doe' }], attributes: [{ id: 9999, attributes: { value: 'a@b.co', placeholder: 'Name' } }] });
  assert.equal(m.texts[0]!.value, '**** ***');
  assert.deepEqual(m.attributes[0]!.attributes, { value: '******', placeholder: '****' });
});

test('mutated attributes are cleaned as strictly as the first snapshot', () => {
  const link = el('a', { href: '/x' });
  const img = el('img', { src: '/i.png' });
  const r = new Redactor({ maskSelectors: ['img'] });
  r.event(snap(el('body', {}, link, img)));
  const big = `data:image/png;base64,${'A'.repeat(3000)}`;
  const a = mutation(r, { attributes: [{ id: link.id, attributes: { href: 'https://x.example/?token=abc&p=1', poster: '/v?sig=zzz', action: '//h.example/p?code=1', onclick: 'x()', srcdoc: 'x' } }, { id: img.id, attributes: { src: big, alt: 'Jane Doe', title: 'Photo of Jane', 'aria-label': 'Jane', placeholder: 'Name' } }] }).attributes;
  assert.deepEqual(a[0]!.attributes, { href: 'https://x.example/?token=%5Bredacted%5D&p=1', poster: '/v?sig=%5Bredacted%5D', action: '/p?code=%5Bredacted%5D' });
  assert.deepEqual(a[1]!.attributes, { src: '', alt: '**** ***', title: '***** ** ****', 'aria-label': '****', placeholder: '****' });
});

test('replays cannot run recorded script: scheme tricks, frames, script sources and refresh tags are removed', () => {
  const root = el('body', {},
    el('a', { href: ' JavaScript:alert(1)' }), el('a', { href: 'java\tscript:alert(1)' }), el('a', { href: 'java\nscript:x' }), el('a', { href: 'vbscript:x' }),
    el('a', { href: 'data:text/html,<script>1</script>' }), el('iframe', { src: 'data:image/png;base64,AAAA' }), el('object', { data: 'javascript:1' }),
    el('button', { formaction: 'javascript:1' }), el('a', { 'xlink:href': 'javascript:1' }), el('script', { src: 'https://evil.example/x.js', 'data-k': 'v' }, tx('alert(document.cookie)')),
    el('meta', { 'http-equiv': 'refresh', content: '0;url=javascript:1' }), el('meta', { name: 'viewport', content: 'width=device-width' }), el('style', {}, tx('body{background:url(x)}')));
  const out = snapNode(new Redactor({}).event(snap(root))).children!;
  assert.deepEqual(out.map((n) => n.attrs), [{}, {}, {}, {}, {}, {}, {}, {}, {}, { 'data-k': 'v' }, { 'http-equiv': 'refresh' }, { name: 'viewport', content: 'width=device-width' }, {}]);
  assert.equal(out[9]!.children![0]!.text, '');
  assert.equal(out[12]!.children![0]!.text, '');
  const ok = snapNode(new Redactor({}).event(snap(el('a', { href: 'data:image/svg+xml;base64,PHN2Zz4=' }))));
  assert.equal(ok.attrs!['href'], 'data:image/svg+xml;base64,PHN2Zz4=');
});

test('custom events keep their tag but their text is scrubbed, and a paused page drops them', () => {
  const r = new Redactor({ scrubPatterns: true, pages: [{ match: '/pay', action: 'pause' }] });
  const c = r.event({ type: 5, ts: 1, data: { tag: 'signup', payload: { email: 'a@b.example', note: ['call +1 (937) 555-0100', 4, null], n: { n: { n: { n: { n: { n: { n: { n: { n: 'deep a@b.example' } } } } } } } } } } }) as Extract<ReplayEvent, { type: 5 }>;
  assert.equal(c.data.tag, 'signup');
  assert.deepEqual((c.data.payload as { email: string; note: unknown[] }).email, '[email]');
  assert.deepEqual((c.data.payload as { note: unknown[] }).note, ['call [phone]', 4, null]);
  assert.equal(JSON.stringify(c).includes('b.example'), false);
  assert.deepEqual(r.event({ type: 5, ts: 2, data: { tag: 'marker' } }), { type: 5, ts: 2, data: { tag: 'marker' } });
  r.event(meta('https://x.example/pay'));
  assert.equal(r.event({ type: 5, ts: 3, data: { tag: 'marker' } }), undefined);
});

test('a page nested a hundred thousand deep is cut off instead of overflowing the stack', () => {
  let node: SNode = el('i', {}, tx('leaf a@b.example'));
  for (let i = 0; i < 100_000; i++) node = { id: ++nid, type: 'element', tag: 'div', attrs: {}, children: [node] };
  const r = new Redactor({});
  const out = snapNode(r.event(snap(node)));
  let depth = 0;
  for (let n: SNode | undefined = out; n; n = n.children?.[0]) depth++;
  assert.ok(depth <= 300, `kept ${depth} levels`);
  const text = JSON.stringify(out);
  assert.equal(text.includes('a@b.example'), false);
});

test('mutations keep count of what they mask, scrub what they leave, and forget attributes that were removed', () => {
  const box = el('div', { 'data-x': '1' });
  const field = el('input', { type: 'text', value: '' });
  const r = new Redactor({ maskSelectors: ['[data-x] p'] });
  r.event(snap(el('body', {}, box, field, el('p', {}, tx('plain')))));
  const t = el('p', {}, tx('seen'));
  assert.equal(mutation(r, { adds: [{ parentId: box.id, node: t }] }).adds[0]!.node.children![0]!.text, '****');
  assert.equal(r.stats.masked, 1);
  const first = mutation(r, { texts: [{ id: t.children![0]!.id, value: 'a b' }], attributes: [{ id: box.id, attributes: { 'data-x': null } }] });
  assert.deepEqual(first.texts, [{ id: t.children![0]!.id, value: '* *' }]);
  assert.equal(r.stats.masked, 2);
  assert.equal(mutation(r, { adds: [{ parentId: box.id, node: el('p', {}, tx('later')) }] }).adds[0]!.node.children![0]!.text, 'later', 'the attribute is gone, so the selector no longer matches');
  const plain = mutation(r, { texts: [{ id: 99_999, value: 'x' }] });
  assert.equal(plain.texts[0]!.value, '*', 'unknown text is masked');
  assert.equal(r.stats.masked, 3);
  const kept = el('p', {}, tx('free'));
  r.event(snap(el('body', {}, kept)));
  assert.deepEqual(mutation(r, { texts: [{ id: kept.children![0]!.id, value: 'mail a@b.example' }] }).texts, [{ id: kept.children![0]!.id, value: 'mail [email]' }]);
  assert.equal(r.stats.scrubbed, 1);
  const f2 = el('input', { type: 'text' });
  r.event(snap(el('form', {}, f2)));
  const before = r.stats.masked;
  typed(r, 424242, 'x');
  assert.equal(typed(r, f2.id, 'plain words'), 'plain words');
  mutation(r, { attributes: [{ id: f2.id, attributes: { autocomplete: 'cc-number' } }] });
  assert.equal(typed(r, f2.id, 'plain words'), '***** *****');
  assert.equal(r.stats.masked, before + 1, 'one typed event masked');
  const a = el('img', { alt: 'x' });
  const b = mutation(new Redactor({}), { attributes: [{ id: a.id, attributes: { alt: 'mail a@b.example', placeholder: 'a@b.example', title: 'fine' } }] }).attributes[0]!.attributes;
  assert.deepEqual(b, { alt: '**** ***********', placeholder: '***********', title: '****' }, 'a node nobody has seen is treated as private');
  const seen = snapNode(new Redactor({}).event(snap(el('div', { alt: 'mail a@b.example', placeholder: 'a@b.example', title: 'fine', 'aria-label': 'x@y.example' }))));
  assert.deepEqual(seen.attrs, { alt: 'mail [email]', placeholder: '[email]', title: 'fine', 'aria-label': '[email]' });
});

test('removing a whole branch forgets everything under it, and a new snapshot forgets the old page', () => {
  const nodeAt = (id: number, tag: string, ...children: SNode[]): SNode => ({ id, type: 'element', tag, attrs: tag === 'input' ? { type: 'text' } : {}, children });
  const r = new Redactor({ blockSelectors: ['.b'] });
  const box = { id: 31, type: 'element', tag: 'div', attrs: { class: 'b' }, children: [nodeAt(32, 'p', { id: 33, type: 'text', text: 'inside' })] } satisfies SNode;
  const page = nodeAt(20, 'body', nodeAt(21, 'ul', nodeAt(22, 'li', nodeAt(23, 'input'))), box);
  r.event(snap(page));
  assert.equal(typed(r, 23, 'plain'), 'plain');
  mutation(r, { removes: [{ parentId: 20, id: 21 }] });
  assert.equal(typed(r, 23, 'plain'), undefined, 'the input under the removed list is forgotten');
  assert.equal(mutation(r, { texts: [{ id: 33, value: 'abc' }] }).texts[0]!.value, '');
  mutation(r, { removes: [{ parentId: 20, id: 31 }] });
  assert.equal(mutation(r, { texts: [{ id: 33, value: 'abc' }] }).texts[0]!.value, '***', 'the blocked branch is forgotten too');
  const again = new Redactor({});
  again.event(snap(nodeAt(20, 'body', nodeAt(21, 'div', nodeAt(22, 'input')))));
  again.event(snap(nodeAt(20, 'body', nodeAt(21, 'div'), nodeAt(22, 'input'))));
  mutation(again, { removes: [{ parentId: 20, id: 21 }] });
  assert.equal(typed(again, 22, 'plain'), 'plain', 'ids of the old page do not follow the new one');
});

test('typed text is dropped for a blocked field, masked inside a masked area, and a cyclic custom payload does not hang', () => {
  const blocked = el('input', { type: 'text', class: 'b' });
  const inMask = el('input', { type: 'text' });
  const r = new Redactor({ blockSelectors: ['input.b'], maskSelectors: ['.m'] });
  r.event(snap(el('form', {}, blocked, el('div', { class: 'm' }, inMask))));
  assert.equal(typed(r, blocked.id, 'x'), undefined);
  assert.equal(r.stats.dropped, 1);
  assert.equal(typed(r, inMask.id, 'abc d'), '*** *');
  assert.equal(r.stats.masked > 0, true);
  const loop: Record<string, unknown> = { a: 'x' };
  loop['self'] = loop;
  const out = r.event({ type: 5, ts: 9, data: { tag: 'cycle', payload: loop } }) as Extract<ReplayEvent, { type: 5 }>;
  assert.equal(out.data.tag, 'cycle');
});
