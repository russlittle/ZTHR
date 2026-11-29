import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Guide, XmltvError, episodeKey, episodeOf, fold, formatXmltvTime, globMatch, localParts, mapChannels, normaliseChannelName, parseXmltv, parseXmltvTime, pick, plan, ruleMatches, toXmltv } from './index.ts';
import type { Airing, Programme, RecordingRule } from './index.ts';

const H = 3_600_000;
const T0 = Date.UTC(2026, 0, 15, 20, 0, 0);

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE tv SYSTEM "xmltv.dtd">
<tv generator-info-name="test-grabber" source-info-name="Example &amp; Co">
<channel id="bbc1.uk"><display-name lang="en">BBC One HD</display-name><display-name>101</display-name><icon src="http://x.test/bbc1.png"/><url>http://bbc.test</url></channel>
<channel id="itv.uk"><display-name>ITV</display-name></channel>
<programme start="20260115200000 +0000" stop="20260115210000 +0000" channel="bbc1.uk">
 <title lang="en">News &amp; Weather</title><title lang="fr">Infos</title><sub-title>Evening edition</sub-title><desc lang="en">Today's headlines &nbsp;and more</desc>
 <credits><presenter>Ann Anchor</presenter><actor role="Self">Bob Guest</actor></credits><date>2026</date><category lang="en">News</category><length units="minutes">60</length>
 <episode-num system="xmltv_ns">2.4.0/2</episode-num><episode-num system="onscreen">S03E05</episode-num><episode-num system="dd_progid">EP012345670042</episode-num>
 <video><aspect>16:9</aspect><quality>HDTV</quality></video><audio><stereo>stereo</stereo></audio><new/><subtitles type="teletext"/><rating system="BBFC"><value>PG</value></rating><star-rating><value>4/5</value></star-rating>
</programme>
<programme start="20260115210000 +0000" channel="bbc1.uk"><title>Drama</title></programme>
<programme start="20260115220000 +0100" stop="20260115230000 +0100" channel="itv.uk"><title>Late Show</title><previously-shown/></programme>
<programme start="20260230100000" channel="itv.uk"><title>Impossible date</title></programme>
<programme start="20260115100000" channel="itv.uk"><desc>No title</desc></programme>
<programme start="20260115110000" stop="20260115100000" channel="itv.uk"><title>Stop before start</title></programme>
<programme start="20260115120000" channel="ghost.uk"><title>Orphan</title></programme>
</tv>`;

test('XMLTV times: forms, zones, calendar checks, round trip', () => {
  assert.equal(parseXmltvTime('20260115203000 +0100'), Date.UTC(2026, 0, 15, 19, 30, 0));
  assert.equal(parseXmltvTime('20260115203000'), Date.UTC(2026, 0, 15, 20, 30, 0));
  assert.equal(parseXmltvTime('202601152030 -0530'), Date.UTC(2026, 0, 16, 2, 0, 0));
  assert.equal(parseXmltvTime('20260115'), Date.UTC(2026, 0, 15));
  assert.equal(parseXmltvTime('2026'), Date.UTC(2026, 0, 1));
  assert.equal(parseXmltvTime('20260115203000 Z'), Date.UTC(2026, 0, 15, 20, 30, 0));
  assert.equal(parseXmltvTime('20260230000000'), undefined);
  assert.equal(parseXmltvTime('20260115250000'), undefined);
  assert.equal(parseXmltvTime('2026-01-15'), undefined);
  assert.equal(parseXmltvTime('20260115203000 +9900'), undefined);
  assert.equal(formatXmltvTime(T0), '20260115200000 +0000');
  assert.equal(formatXmltvTime(T0, 90), '20260115213000 +0130');
  assert.equal(formatXmltvTime(T0, -300), '20260115150000 -0500');
  assert.equal(parseXmltvTime(formatXmltvTime(T0, -300)), T0);
});

test('reading a guide: channels, programme fields, credits, flags, entities', () => {
  const x = parseXmltv(XML);
  assert.equal(x.generator, 'test-grabber');
  assert.equal(x.source, 'Example & Co');
  assert.deepEqual(x.channels.map((c) => c.id), ['bbc1.uk', 'itv.uk']);
  assert.deepEqual(x.channels[0]!.names, [{ lang: 'en', text: 'BBC One HD' }, { text: '101' }]);
  assert.deepEqual(x.channels[0]!.icons, ['http://x.test/bbc1.png']);
  const p = x.programmes[0]!;
  assert.equal(pick(p.title, ['fr']), 'Infos');
  assert.equal(pick(p.title, ['de']), 'News & Weather');
  assert.equal(pick(p.title), 'News & Weather');
  assert.match(p.desc[0]!.text, /Today's headlines &nbsp;and more/);
  assert.deepEqual(p.credits, { presenter: [{ name: 'Ann Anchor' }], actor: [{ name: 'Bob Guest', role: 'Self' }] });
  assert.equal(p.lengthMs, 3_600_000);
  assert.deepEqual([p.aspect, p.quality, p.stereo, p.isNew, p.previouslyShown], ['16:9', 'HDTV', 'stereo', true, false]);
  assert.deepEqual(p.ratings, [{ system: 'BBFC', value: 'PG' }]);
  assert.deepEqual(p.stars, [{ value: '4/5' }]);
  assert.equal(p.stop, T0 + H);
  assert.equal(x.programmes[1]!.stop, undefined);
  assert.equal(x.programmes[2]!.previouslyShown, true);
});

test('bad programmes are skipped and counted; the rest loads', () => {
  const x = parseXmltv(XML);
  assert.deepEqual(x.programmes.map((p) => pick(p.title)), ['News & Weather', 'Drama', 'Late Show', 'Stop before start', 'Orphan']);
  assert.equal(x.programmes[3]!.stop, undefined);
  assert.ok(x.skipped >= 4);
  assert.ok(x.problems.some((p) => /not declared/.test(p)));
  assert.ok(x.problems.some((p) => /no title/.test(p)));
  assert.ok(x.problems.some((p) => /no usable channel or start/.test(p)));
});

test('hostile or broken XML is refused; stray ampersands do not break a file', () => {
  assert.throws(() => parseXmltv('<!DOCTYPE tv [<!ENTITY x SYSTEM "file:///etc/passwd">]><tv/>'), XmltvError);
  assert.throws(() => parseXmltv('<rss/>'), /start with <tv>/);
  assert.throws(() => parseXmltv('<tv><programme'), XmltvError);
  assert.throws(() => parseXmltv(XML, { maxBytes: 100 }), XmltvError);
  assert.throws(() => parseXmltv(XML, { maxProgrammes: 2 }), /more than 2 programmes/);
  const x = parseXmltv('<tv><channel id="a"><display-name>AT&T & Co &eacute;</display-name></channel></tv>');
  assert.equal(x.channels[0]!.names[0]!.text, 'AT&T & Co &eacute;');
});

test('write then read back keeps everything', () => {
  const a = parseXmltv(XML);
  const b = parseXmltv(toXmltv(a, { generator: 'me', offsetMinutes: 60 }));
  assert.deepEqual(b.channels, a.channels);
  assert.deepEqual(b.programmes, a.programmes);
  assert.equal(b.generator, 'me');
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...a.programmes[0]!, credits: { 'bad kind': [{ name: 'x' }] } }] }), XmltvError);
});

test('episode numbers: xmltv_ns, on-screen, ids, and keys', () => {
  const p = parseXmltv(XML).programmes[0]!;
  assert.deepEqual(episodeOf(p), { season: 3, episode: 5, part: 1, parts: 2, ids: { dd_progid: 'EP012345670042' } });
  const e = episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: '0.4.0/2' }] });
  assert.deepEqual([e.season, e.episode, e.part, e.parts], [1, 5, 1, 2]);
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: '.12.' }] }), { episode: 13, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'onscreen', value: '2x07' }] }), { season: 2, episode: 7, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'onscreen', value: 'Ep 9' }] }), { episode: 9, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'thetvdb.com', value: 'series/1' }] }).ids, { 'thetvdb.com': 'series/1' });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: 'garbage' }] }), { ids: {} });
  const a = { ...p, channel: 'a', start: 1 };
  const b = { ...p, channel: 'b', start: 99 };
  assert.equal(episodeKey(a), episodeKey(b));
  const show = (extra: Partial<Programme>): Programme => ({ ...p, episodeNums: [], subTitle: [], ...extra });
  assert.equal(episodeKey(show({ subTitle: [{ text: 'The Pilot!' }] })), episodeKey(show({ subTitle: [{ text: 'the pilot' }], start: 5 })));
  assert.notEqual(episodeKey(show({ start: 1 })), episodeKey(show({ start: 2 })));
});

test('channel names: quality words, +1 shifts, folding', () => {
  assert.deepEqual(normaliseChannelName('BBC One HD'), { key: 'bbc one hd', loose: 'bbc one', shiftHours: 0 });
  assert.deepEqual(normaliseChannelName('Channel 4 +1'), { key: 'channel 4', loose: '4', shiftHours: 1 });
  assert.equal(normaliseChannelName('Télé-Québec').key, 'tele quebec');
  assert.equal(fold('Fish & Chips'), 'fish and chips');
});

test('channel map: by id, name, loose name, number, +1 shift, ambiguity and clashes', () => {
  const local = [{ id: 'L1', name: 'BBC One', number: '1' }, { id: 'L2', name: 'ITV' }, { id: 'L3', name: 'Dave', number: '19' }, { id: 'L4', name: 'Film4' }, { id: 'L5', name: 'Film 4' }, { id: 'ITV3', name: 'ITV3' }, { id: 'L6', name: 'Film4' }];
  const ch = (id: string, ...names: string[]) => ({ id, names: names.map((text) => ({ text })), icons: [], urls: [] });
  const m = mapChannels([ch('bbc1.uk', 'BBC One HD'), ch('itv.uk', 'ITV +1'), ch('x1', 'Whatever', '19'), ch('x2', 'Film4'), ch('ITV3', 'foo'), ch('x3', 'Nothing')], local);
  const by = Object.fromEntries(m.map((x) => [x.xmltv, x]));
  assert.deepEqual([by['bbc1.uk']!.local, by['bbc1.uk']!.how], ['L1', 'name-loose']);
  assert.deepEqual([by['itv.uk']!.local, by['itv.uk']!.shiftMs, by['itv.uk']!.how], ['L2', H, 'name']);
  assert.deepEqual([by.x1!.local, by.x1!.how], ['L3', 'number']);
  assert.deepEqual([by.x2!.local, by.x2!.ambiguous.length], [undefined, 2]);
  assert.deepEqual([by.ITV3!.local, by.ITV3!.how, by.ITV3!.confidence], ['ITV3', 'id', 1]);
  assert.equal(by.x3!.how, 'none');
  const clash = mapChannels([ch('a', 'Dave'), ch('b', 'Dave HD')], local);
  assert.deepEqual(clash.map((x) => x.local), ['L3', undefined]);
  assert.deepEqual(clash[1]!.ambiguous, ['L3']);
  assert.equal(mapChannels([ch('a', 'zzz')], local, { a: 'L2' })[0]!.local, 'L2');
  assert.equal(mapChannels([ch('a', 'zzz')], local, { a: 'nope' })[0]!.how, 'none');
});

const prog = (channel: string, startH: number, title: string, o: Partial<Programme> = {}): Programme => ({
  channel, start: T0 + startH * H, stop: T0 + (startH + 1) * H, title: [{ text: title }], subTitle: [], desc: [], credits: {}, categories: [], keywords: [], icons: [], urls: [], episodeNums: [], previouslyShown: false, premiere: false, lastChance: false, isNew: false, subtitles: [], ratings: [], stars: [], ...o,
});

test('guide: sorting, missing stops, overlaps clipped, now/next, between, gaps', () => {
  const g = new Guide({ defaultLengthMs: H });
  const noStop = (c: string, h: number, t: string) => { const { stop, ...rest } = prog(c, h, t); void stop; return rest as Programme; };
  g.add([prog('a', 2, 'Three'), noStop('a', 0, 'One'), prog('a', 1, 'Two', { stop: T0 + 5 * H })]);
  const all = g.between('a', T0 - H, T0 + 10 * H);
  assert.deepEqual(all.map((x) => x.title[0]!.text), ['One', 'Two', 'Three']);
  assert.deepEqual(all.map((x) => (x.end - T0) / H), [1, 2, 3]);
  assert.equal(g.now('a', T0 + 1.5 * H).current!.title[0]!.text, 'Two');
  assert.equal(g.now('a', T0 + 1.5 * H).next!.title[0]!.text, 'Three');
  assert.equal(g.now('a', T0 + 9 * H).current, undefined);
  assert.equal(g.now('nope', T0).current, undefined);
  assert.deepEqual(g.between('a', T0 + 1.5 * H, T0 + 1.6 * H).map((x) => x.title[0]!.text), ['Two']);
  g.add([prog('a', 6, 'Six')]);
  assert.deepEqual(g.gaps('a', T0, T0 + 8 * H), [{ from: T0 + 3 * H, to: T0 + 6 * H }, { from: T0 + 7 * H, to: T0 + 8 * H }]);
});

test('guide: sources by priority, shifts and renames, search', () => {
  const g = new Guide();
  g.add([prog('a', 0, 'Old title')], 1);
  g.add([prog('a', 0, 'Better title')], 5);
  g.add([prog('a', 0, 'Ignored')], 2);
  assert.equal(g.between('a', T0, T0 + 1)[0]!.title[0]!.text, 'Better title');
  g.add([prog('plus1', 0, 'Show')], 0, { shiftMs: () => H, rename: (c) => (c === 'plus1' ? 'a' : c) });
  assert.deepEqual(g.between('a', T0 + 1.5 * H, T0 + 1.6 * H).map((x) => x.title[0]!.text), ['Show']);
  g.add([prog('b', 3, 'Quiet Night', { desc: [{ text: 'A café opens late' }] })]);
  assert.deepEqual(g.search('CAFE open').map((x) => x.channel), ['b']);
  assert.deepEqual(g.search('show', { from: T0 + 5 * H }), []);
  assert.deepEqual(g.search('  '), []);
  assert.deepEqual(g.channels(), ['a', 'b']);
});

test('globs: * and ?, no regex, no blow-up', () => {
  assert.ok(globMatch('news*', 'News at Ten'));
  assert.ok(globMatch('*at ten', 'News at Ten'));
  assert.ok(globMatch('n?ws*ten', 'News at Ten'));
  assert.ok(!globMatch('news', 'News at Ten'));
  assert.ok(globMatch('*', ''));
  assert.ok(!globMatch('*a*a*a*a*a*a*a*a*b', 'a'.repeat(5000)));
  assert.ok(globMatch('(a+)+$', '(a+)+$'));
});

test('rule matching: title forms, channels, categories, people, words, length, new only', () => {
  const p = prog('bbc', 0, 'Great British Bake Off', { categories: [{ text: 'Reality' }], credits: { presenter: [{ name: 'Noel Fielding' }] }, desc: [{ text: 'Baking in a tent' }] });
  const m = (r: Omit<RecordingRule, 'id'>, q: Programme = p) => ruleMatches({ id: 'r', ...r }, q);
  assert.ok(m({ title: { is: 'great british bake off' } }));
  assert.ok(!m({ title: { is: 'bake off' } }));
  assert.ok(m({ title: { contains: 'bake' } }));
  assert.ok(m({ title: { startsWith: 'GREAT' } }));
  assert.ok(m({ title: { glob: '*bake*' } }));
  assert.ok(m({ channels: ['bbc'] }) && !m({ channels: ['itv'] }));
  assert.ok(m({ categories: ['reality', 'news'] }) && !m({ categories: ['news'] }));
  assert.ok(m({ people: ['noel fielding'] }) && !m({ people: ['nobody'] }));
  assert.ok(m({ words: ['tent', 'baking'] }) && !m({ words: ['tent', 'cricket'] }));
  assert.ok(m({ minMinutes: 60 }) && !m({ minMinutes: 61 }) && m({ maxMinutes: 60 }) && !m({ maxMinutes: 59 }));
  assert.ok(m({ newOnly: true }) && !m({ newOnly: true }, { ...p, previouslyShown: true }) && m({ newOnly: true }, { ...p, previouslyShown: true, isNew: true }));
  assert.ok(!m({ enabled: false }));
  assert.ok(m({}));
});

test('rule windows use the time zone: days, hours, wrapping past midnight', () => {
  assert.deepEqual(localParts(Date.UTC(2026, 0, 15, 3, 30), 'America/New_York'), { day: 3, minutes: 22 * 60 + 30 });
  assert.deepEqual(localParts(Date.UTC(2026, 6, 15, 12, 0), 'Europe/London'), { day: 3, minutes: 13 * 60 });
  assert.throws(() => localParts(0, 'Mars/Base'), XmltvError);
  const at = (h: number, m = 0) => prog('c', 0, 'x', { start: Date.UTC(2026, 0, 15, h, m), stop: Date.UTC(2026, 0, 15, h + 1, m) });
  const r = (window: NonNullable<RecordingRule['window']>) => (q: Programme) => ruleMatches({ id: 'r', window }, q);
  const evening = r({ timeZone: 'UTC', from: '19:00', to: '22:00' });
  assert.ok(evening(at(19)) && evening(at(21, 59)) && !evening(at(22)) && !evening(at(18, 59)));
  const night = r({ timeZone: 'UTC', from: '22:00', to: '04:00' });
  assert.ok(night(at(23)) && night(at(2)) && !night(at(12)));
  assert.ok(r({ timeZone: 'UTC', days: [4] })(at(12)) && !r({ timeZone: 'UTC', days: [0, 1] })(at(12)));
  assert.ok(r({ timeZone: 'America/New_York', from: '14:00', to: '15:00' })(at(19, 30)));
  assert.throws(() => r({ timeZone: 'UTC', from: '7pm' })(at(12)), XmltvError);
});

const built = () => {
  const g = new Guide();
  const ep = (n: number) => [{ system: 'onscreen', value: `S01E0${n}` }];
  g.add([
    prog('a', 0, 'Show', { episodeNums: ep(1) }), prog('b', 5, 'Show', { episodeNums: ep(1), previouslyShown: true }),
    prog('a', 1, 'Show', { episodeNums: ep(2) }), prog('a', 2, 'Other'), prog('b', 1, 'Rival'), prog('c', 1, 'Rival too'),
  ]);
  return g;
};

test('plan: one airing per episode, repeats skipped, padding, past and partial', () => {
  const rules: RecordingRule[] = [{ id: 'show', title: { is: 'Show' }, padBeforeMs: 60_000, padAfterMs: 120_000 }];
  const p = plan(rules, built(), { now: T0 - H, tuners: 2 });
  assert.deepEqual(p.scheduled.map((r) => [r.programme.channel, (r.programme.start - T0) / H]), [['a', 0], ['a', 1]]);
  assert.equal(p.scheduled[0]!.start, T0 - 60_000);
  assert.equal(p.scheduled[0]!.end, T0 + H + 120_000);
  assert.deepEqual(p.skipped.map((s) => s.reason), ['another-airing']);
  const late = plan(rules, built(), { now: T0 + 0.5 * H, tuners: 2 });
  assert.equal(late.scheduled[0]!.partial, true);
  assert.equal(late.scheduled[0]!.start, T0 + 0.5 * H);
  const rec = plan(rules, built(), { now: T0 - H, tuners: 2, recorded: new Set([late.scheduled[0]!.key]) });
  assert.deepEqual(rec.scheduled.map((r) => (r.programme.start - T0) / H), [1]);
  assert.ok(rec.skipped.some((s) => s.reason === 'already-recorded'));
  assert.deepEqual(plan(rules, built(), { now: T0 + 10 * H, tuners: 2 }).scheduled, []);
  assert.deepEqual(plan(rules, built(), { now: T0 - H, tuners: 2, until: T0 + 0.5 * H }).scheduled.map((r) => r.programme.channel), ['a']);
});

test('plan: tuners, priority, and moving to a later airing to avoid a clash', () => {
  const rules: RecordingRule[] = [{ id: 'low', title: { glob: 'rival*' }, priority: 1 }, { id: 'high', title: { is: 'Show' }, priority: 9, keep: 'all' }];
  const g = built();
  const one = plan(rules, g, { now: T0 - H, tuners: 1 });
  const at1 = one.scheduled.filter((r) => r.start === T0 + H);
  assert.equal(at1.length, 1);
  assert.equal(at1[0]!.rule, 'high');
  assert.ok(one.skipped.some((s) => s.reason === 'conflict' && s.rule === 'low'));
  const two = plan(rules, g, { now: T0 - H, tuners: 2 });
  assert.equal(two.scheduled.filter((r) => r.start === T0 + H).length, 2);
  const g2 = new Guide();
  const ep1 = [{ system: 'onscreen', value: 'S01E01' }];
  g2.add([prog('c', 0, 'Blocker'), prog('a', 0, 'Show', { episodeNums: ep1 }), prog('b', 5, 'Show', { episodeNums: ep1, previouslyShown: true })]);
  const moved = plan([{ id: 'blk', title: { is: 'Blocker' }, priority: 9 }, { id: 's', title: { is: 'Show' } }], g2, { now: T0 - H, tuners: 1 });
  assert.deepEqual(moved.scheduled.map((r) => [r.rule, r.programme.channel]), [['blk', 'c'], ['s', 'b']]);
  assert.deepEqual(moved.skipped.map((s) => s.reason), ['another-airing']);
  const none = plan([{ id: 'blk', title: { is: 'Blocker' }, priority: 9 }, { id: 's', title: { is: 'Show' } }], g2, { now: T0 - H, tuners: 1, until: T0 + H });
  assert.deepEqual(none.scheduled.map((r) => r.rule), ['blk']);
  assert.deepEqual(none.skipped.map((s) => s.reason), ['conflict']);
  assert.throws(() => plan(rules, g, { now: 0, tuners: 0 }), XmltvError);
});

test('plan: the same airing on one tuner is shared by two rules', () => {
  const g = new Guide();
  g.add([prog('a', 0, 'Football', { categories: [{ text: 'Sport' }] })]);
  const p = plan([{ id: 'x', title: { is: 'Football' }, keep: 'all' }, { id: 'y', categories: ['sport'], keep: 'all' }], g, { now: T0 - H, tuners: 1 });
  assert.equal(p.scheduled.length, 1);
  assert.equal(p.scheduled[0]!.rule, 'x');
});

test('plan: guide channel names can be mapped to local ones before channel rules apply', () => {
  const g = built();
  const p = plan([{ id: 'r', channels: ['L-A'], title: { is: 'Show' } }], g, { now: T0 - H, tuners: 2, channelOf: (c) => (c === 'a' ? 'L-A' : c) });
  assert.deepEqual(p.scheduled.map((r) => r.programme.channel), ['a', 'a']);
});

// ---------------------------------------------------------------- behaviour pinned down further

const CH = '<channel id="a"><display-name>A</display-name></channel>';
const one = (inner: string, attrs = 'start="20260101000000" channel="a"') => parseXmltv(`<tv>${CH}<programme ${attrs}><title>T</title>${inner}</programme></tv>`);

test('times: anchored, trimmed, every field checked at its edge', () => {
  assert.equal(parseXmltvTime('  20260115203000 +0100  '), Date.UTC(2026, 0, 15, 19, 30, 0));
  assert.equal(parseXmltvTime('20260115203000+0100'), Date.UTC(2026, 0, 15, 19, 30, 0));
  assert.equal(parseXmltvTime('20260115203000 UTC'), Date.UTC(2026, 0, 15, 20, 30, 0));
  assert.equal(parseXmltvTime('20260115203000 GMT'), Date.UTC(2026, 0, 15, 20, 30, 0));
  assert.equal(parseXmltvTime('x20260115'), undefined);
  assert.equal(parseXmltvTime('20260115x'), undefined);
  assert.equal(parseXmltvTime('2026011'), undefined);
  assert.equal(parseXmltvTime('00260115'), undefined, 'the year 26 is not 1926');
  assert.equal(parseXmltvTime('20261301'), undefined);
  assert.equal(parseXmltvTime('20260001'), undefined);
  assert.equal(parseXmltvTime('20260100'), undefined);
  assert.equal(parseXmltvTime('20260132'), undefined);
  assert.equal(parseXmltvTime('20260431'), undefined);
  assert.equal(parseXmltvTime('20240229'), Date.UTC(2024, 1, 29));
  assert.equal(parseXmltvTime('20250229'), undefined);
  assert.equal(parseXmltvTime('20260115235959'), Date.UTC(2026, 0, 15, 23, 59, 59));
  assert.equal(parseXmltvTime('20260115240000'), undefined);
  assert.equal(parseXmltvTime('20260115006000'), undefined);
  assert.equal(parseXmltvTime('20260115005900'), Date.UTC(2026, 0, 15, 0, 59, 0));
  assert.equal(parseXmltvTime('20260115000061'), undefined);
  assert.equal(parseXmltvTime('20260115200059'), Date.UTC(2026, 0, 15, 20, 0, 59));
  assert.equal(parseXmltvTime('20260115200060'), Date.UTC(2026, 0, 15, 20, 1, 0), 'a leap second is the start of the next minute');
  assert.equal(parseXmltvTime('20260115200000 +1400'), Date.UTC(2026, 0, 15, 6, 0, 0));
  assert.equal(parseXmltvTime('20260115200000 +1500'), undefined);
  assert.equal(parseXmltvTime('20260115200000 +0059'), Date.UTC(2026, 0, 15, 19, 1, 0));
  assert.equal(parseXmltvTime('20260115200000 +0060'), undefined);
  assert.equal(parseXmltvTime('20260115200000 -0059'), Date.UTC(2026, 0, 15, 20, 59, 0));
  assert.equal(parseXmltvTime('20260115200000 +01:00'), Date.UTC(2026, 0, 15, 19, 0, 0));
});

test('pick: preferred languages, region subtags, the untagged text, then the first', () => {
  assert.equal(pick([{ text: 'plain' }, { lang: 'fr', text: 'Salut' }], ['fr']), 'Salut', 'untagged text in front must not break the search');
  assert.equal(pick([{ lang: 'en', text: 'E' }, { text: 'plain' }]), 'plain');
  assert.equal(pick([{ lang: 'en', text: 'E' }, { lang: 'fr', text: 'F' }]), 'E');
  assert.equal(pick([{ lang: 'en-US', text: 'x' }], ['EN-gb']), 'x');
  assert.equal(pick([{ lang: 'en', text: 'E' }, { lang: 'de', text: 'D' }], ['xx', 'de']), 'D');
  assert.equal(pick([]), undefined);
  assert.equal(pick([], ['en']), undefined);
});

test('text is trimmed and squashed; control codes go; a BOM only at the very start; entities and references', () => {
  const t = (inner: string) => parseXmltv(`<tv><channel id="a"><display-name>${inner}</display-name></channel></tv>`).channels[0]!.names[0]!.text;
  assert.equal(t('  a \n\t  b   c  '), 'a b c');
  assert.equal(t('a\u0001b\u000bc\u000cd\u001fe\ufffef\uffffg\u0008h\u000ei'), 'abcdefghi');
  assert.equal(parseXmltv('<tv><channel id="x\ufeffy"/></tv>').channels[0]!.id, 'x\ufeffy');
  assert.equal(parseXmltv('\ufeff<tv/>').channels.length, 0);
  assert.equal(t('&lt;&gt;&quot;&apos;&amp;'), '<>"\'&');
  assert.equal(t('&#65;&#x42;&#x4a;&#x4A;&#128512;&#x1F600;'), 'ABJJ\u{1F600}\u{1F600}');
  assert.equal(t('a &#12345678; b'), 'a &#12345678; b', 'eight digits is no character reference');
  assert.equal(t('a &#x1234567; b'), 'a &#x1234567; b', 'seven hex digits is none either');
  assert.equal(t('&#X41; &#; &#x; &amp &lt &ampx;'), '&#X41; &#; &#x; &amp &lt &ampx;');
  assert.equal(t('AT&T'), 'AT&T');
  assert.equal(t('<![CDATA[a &amp; <c>]]>'), 'a &amp; <c>', 'a CDATA section is taken literally');
});

test('the plain doctype is accepted in its real spellings, and nothing with an internal subset is', () => {
  const body = '<tv><channel id="a"><display-name>A</display-name></channel></tv>';
  for (const dt of ['<!DOCTYPE tv SYSTEM "xmltv.dtd">', "<!DOCTYPE tv SYSTEM 'xmltv.dtd'>", '<!doctype  tv   SYSTEM   "xmltv.dtd" >', '<!DOCTYPE tv SYSTEM "a\'b.dtd">', '<!DOCTYPE tv SYSTEM \'a"b.dtd\'>', '<!DOCTYPE\ttv\nSYSTEM\t"x">'])
    assert.equal(parseXmltv(dt + body).channels.length, 1, dt);
  assert.throws(() => parseXmltv('<!DOCTYPE tv SYSTEM "x.dtd" [<!ENTITY a "b">]>' + body), /not XMLTV: /);
  assert.throws(() => parseXmltv('<!DOCTYPE tv [<!ENTITY a "b">]>' + body), XmltvError);
  assert.throws(() => parseXmltv('<!DOCTYPE tv PUBLIC "-//x" "x.dtd">' + body), XmltvError);
  assert.throws(() => parseXmltv('<!DOCTYPE other SYSTEM "x.dtd">' + body), XmltvError);
});

test('what was skipped is counted and explained, with long ids cut short', () => {
  const clean = parseXmltv(XML.replace(/<programme start="20260230[\s\S]*<\/tv>/, '</tv>'));
  assert.equal(clean.skipped, 0);
  assert.deepEqual(clean.problems, []);
  const long = 'c'.repeat(60);
  const cut = JSON.stringify('c'.repeat(40));
  const x = parseXmltv(`<tv>
<channel><display-name>no id</display-name></channel>
<channel id="a"/><channel id="a"/><channel id="${long}"/><channel id="${long}"/>
<programme channel="a"><title>no start</title></programme>
<programme start="${'9'.repeat(40)}" channel="a"><title>bad start</title></programme>
<programme start="20260101000000"><title>no channel</title></programme>
<programme start="20260101000000" stop="${'x'.repeat(40)}" channel="a"><title>bad stop</title></programme>
<programme start="20260101000000" channel="${long}"><desc>no title</desc></programme>
<programme start="20260101000000" stop="20260101000000" channel="a"><title>zero</title></programme>
<programme start="20260101000000" channel="${'g'.repeat(60)}"><title>ghost one</title></programme>
<programme start="20260101010000" channel="${'g'.repeat(60)}"><title>ghost two</title></programme>
<programme start="20260101020000" channel="a"><title>fine</title></programme>
</tv>`);
  assert.equal(x.skipped, 10);
  assert.deepEqual(x.problems, [
    'a channel has no id',
    'the channel "a" is declared twice',
    `the channel ${cut} is declared twice`,
    'a programme has no usable channel or start ("")',
    `a programme has no usable channel or start (${JSON.stringify('9'.repeat(30))})`,
    'a programme has no usable channel or start ("20260101000000")',
    `a programme has a stop time that is not valid (${JSON.stringify('x'.repeat(30))})`,
    `a programme on ${cut} has no title`,
    `a programme on "a" has a stop that is not after its start or is over two days later`,
    `programmes refer to the channel ${JSON.stringify('g'.repeat(40))}, which is not declared`,
  ]);
  assert.deepEqual(x.programmes.map((p) => pick(p.title)), ['zero', 'ghost one', 'ghost two', 'fine']);
  assert.equal(x.programmes[0]!.stop, undefined);
  assert.ok(!('stop' in x.programmes[0]!));
});

test('only the first twenty reasons are kept, but every skip is counted', () => {
  const bad = Array.from({ length: 25 }, () => '<programme channel="a"><title>x</title></programme>').join('');
  const x = parseXmltv(`<tv>${CH}${bad}</tv>`);
  assert.equal(x.skipped, 25);
  assert.equal(x.problems.length, 20);
});

test('a stop is kept only when it is after the start and within the limit', () => {
  const stopAt = (stop: string, o?: { maxStopAfterMs?: number }) => parseXmltv(`<tv>${CH}<programme start="20260101000000" stop="${stop}" channel="a"><title>T</title></programme></tv>`, o).programmes[0]!.stop;
  const t0 = Date.UTC(2026, 0, 1);
  assert.equal(stopAt('20260101000001'), t0 + 1000);
  assert.equal(stopAt('20260101000000'), undefined, 'a stop equal to the start is no stop');
  assert.equal(stopAt('20251231235959'), undefined);
  assert.equal(stopAt('20260103000000'), t0 + 48 * H, 'exactly two days is allowed');
  assert.equal(stopAt('20260103000001'), undefined);
  assert.equal(stopAt('20260101030000', { maxStopAfterMs: 2 * H }), undefined);
  assert.equal(stopAt('20260101020000', { maxStopAfterMs: 2 * H }), t0 + 2 * H);
  assert.equal(stopAt('20260110000000', { maxStopAfterMs: 10 * 24 * H }), t0 + 9 * 24 * H);
});

test('the programme limit counts good programmes and allows exactly that many', () => {
  const p = '<programme start="20260101000000" channel="a"><title>T</title></programme>';
  assert.equal(parseXmltv(`<tv>${CH}${p}${p}</tv>`, { maxProgrammes: 2 }).programmes.length, 2);
  assert.throws(() => parseXmltv(`<tv>${CH}${p}${p}${p}</tv>`, { maxProgrammes: 2 }), /more than 2 programmes/);
  assert.equal(parseXmltv(`<tv>${CH}<programme channel="a"><title>bad</title></programme>${p}${p}</tv>`, { maxProgrammes: 2 }).programmes.length, 2);
});

test('every field of a programme reads as written, and an absent one is absent', () => {
  const bare = one('');
  assert.deepEqual(Object.keys(bare.programmes[0]!).sort(), ['categories', 'channel', 'credits', 'desc', 'episodeNums', 'icons', 'isNew', 'keywords', 'lastChance', 'premiere', 'previouslyShown', 'ratings', 'stars', 'start', 'subTitle', 'subtitles', 'title', 'urls']);
  assert.deepEqual([bare.programmes[0]!.previouslyShown, bare.programmes[0]!.premiere, bare.programmes[0]!.lastChance, bare.programmes[0]!.isNew], [false, false, false, false]);
  assert.equal(bare.generator, undefined);
  assert.equal(bare.source, undefined);
  const x = one(`<sub-title lang="de">Sub</sub-title><sub-title>  </sub-title><desc>D</desc><date>1999</date><language>en</language>
    <category>Drama</category><category lang="fr">Film</category><keyword>k1</keyword><keyword> </keyword><length units="hours">1.5</length>
    <icon src="http://i/1.png"/><icon/><url>http://u/1</url><url> </url><episode-num>7</episode-num><episode-num system="x"> </episode-num>
    <video><aspect>4:3</aspect></video><audio><stereo>mono</stereo></audio><premiere/><last-chance/><new/><previously-shown/>
    <subtitles/><subtitles type="onscreen"/><rating><value>12</value></rating><rating system="MPAA"><value/></rating><star-rating system="IMDb"><value>7/10</value></star-rating>`);
  const p = x.programmes[0]!;
  assert.deepEqual(p.subTitle, [{ lang: 'de', text: 'Sub' }]);
  assert.deepEqual(p.desc, [{ text: 'D' }]);
  assert.equal(p.date, '1999');
  assert.equal(p.language, 'en');
  assert.deepEqual(p.categories, [{ text: 'Drama' }, { lang: 'fr', text: 'Film' }]);
  assert.deepEqual(p.keywords, ['k1']);
  assert.equal(p.lengthMs, 5_400_000);
  assert.deepEqual(p.icons, ['http://i/1.png']);
  assert.deepEqual(p.urls, ['http://u/1']);
  assert.deepEqual(p.episodeNums, [{ system: 'onscreen', value: '7' }]);
  assert.deepEqual([p.aspect, p.quality, p.stereo], ['4:3', undefined, 'mono']);
  assert.ok(!('quality' in p));
  assert.deepEqual([p.premiere, p.lastChance, p.isNew, p.previouslyShown], [true, true, true, true]);
  assert.deepEqual(p.subtitles, ['teletext', 'onscreen']);
  assert.deepEqual(p.ratings, [{ value: '12' }]);
  assert.deepEqual(p.stars, [{ system: 'IMDb', value: '7/10' }]);
});

test('lengths: seconds, minutes by default, hours; zero, negative and text mean none; empty date and language mean none', () => {
  const len = (u: string, v: string) => one(`<length${u}>${v}</length>`).programmes[0]!.lengthMs;
  assert.equal(len(' units="seconds"', '90'), 90_000);
  assert.equal(len('', '2'), 120_000);
  assert.equal(len(' units="minutes"', '2.5'), 150_000);
  assert.equal(len(' units="hours"', '2'), 7_200_000);
  assert.equal(len('', '0'), undefined);
  assert.equal(len('', '-5'), undefined);
  assert.equal(len('', 'long'), undefined);
  assert.equal(len('', ''), undefined);
  assert.equal(len('', 'Infinity'), undefined);
  const e = one('<date> </date><language></language><video><aspect> </aspect><quality>HD</quality></video><audio/>').programmes[0]!;
  assert.ok(!('date' in e) && !('language' in e) && !('aspect' in e) && !('stereo' in e));
  assert.equal(e.quality, 'HD');
});

test('credits: kinds, roles, and empty names left out', () => {
  const p = one('<credits><actor role="Hamlet">Ann</actor><actor/><director>Bob</director><actor>Cy</actor></credits>').programmes[0]!;
  assert.deepEqual(p.credits, { actor: [{ name: 'Ann', role: 'Hamlet' }, { name: 'Cy' }], director: [{ name: 'Bob' }] });
  assert.deepEqual(one('<credits><actor/></credits>').programmes[0]!.credits, {});
});

test('channels: names without text, icons without a source, empty urls', () => {
  const x = parseXmltv('<tv><channel id="a"><display-name> </display-name><display-name lang="en">One</display-name><icon src="i.png"/><icon/><url>u1</url><url/></channel></tv>');
  assert.deepEqual(x.channels[0], { id: 'a', names: [{ lang: 'en', text: 'One' }], icons: ['i.png'], urls: ['u1'] });
});

test('writing is exact: every field, escaped, in a fixed order', () => {
  const full: Programme = {
    channel: 'a&b', start: T0, stop: T0 + H, title: [{ lang: 'en', text: 'T <1> & "2"' }, { text: 'Zwei' }], subTitle: [{ text: 'Sub' }], desc: [{ lang: 'de', text: 'D' }],
    credits: { actor: [{ name: 'Ann', role: 'a"b' }, { name: 'Bob' }], director: [{ name: 'Cy' }] }, date: '2026', categories: [{ text: 'News' }], keywords: ['k<'], language: 'en', lengthMs: 90_000,
    icons: ['http://i/?a=1&b=2'], urls: ['http://u'], episodeNums: [{ system: 'xmltv_ns', value: '0.1.' }], aspect: '16:9', quality: 'HD', stereo: 'stereo',
    previouslyShown: true, premiere: true, lastChance: true, isNew: true, subtitles: ['teletext'], ratings: [{ system: 'BBFC', value: 'PG' }, { value: 'U' }], stars: [{ system: 'x', value: '4' }, { value: '3' }],
  };
  const bare = prog('c', 1, 'Bare');
  const { stop: _s, ...noStop } = bare;
  void _s;
  const xml = toXmltv({ channels: [{ id: 'a&b', names: [{ lang: 'en', text: 'A <b>' }, { text: 'Bee' }], icons: ['i"1'], urls: ['http://c'] }, { id: 'c', names: [], icons: [], urls: [] }], programmes: [full, noStop as Programme] }, { generator: 'g"<', offsetMinutes: 60 });
  assert.equal(xml, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<tv generator-info-name="g&quot;&lt;">',
    '<channel id="a&amp;b"><display-name lang="en">A &lt;b&gt;</display-name><display-name>Bee</display-name><icon src="i&quot;1"/><url>http://c</url></channel>',
    '<channel id="c"></channel>',
    '<programme start="20260115210000 +0100" stop="20260115220000 +0100" channel="a&amp;b">',
    '<title lang="en">T &lt;1&gt; &amp; "2"</title>', '<title>Zwei</title>', '<sub-title>Sub</sub-title>', '<desc lang="de">D</desc>',
    '<credits><actor role="a&quot;b">Ann</actor><actor>Bob</actor><director>Cy</director></credits>', '<date>2026</date>', '<category>News</category>',
    '<keyword>k&lt;</keyword>', '<language>en</language>', '<length units="seconds">90</length>', '<icon src="http://i/?a=1&amp;b=2"/>', '<url>http://u</url>',
    '<episode-num system="xmltv_ns">0.1.</episode-num>', '<video><aspect>16:9</aspect><quality>HD</quality></video>', '<audio><stereo>stereo</stereo></audio>',
    '<previously-shown/>', '<premiere/>', '<last-chance/>', '<new/>', '<subtitles type="teletext"/>',
    '<rating system="BBFC"><value>PG</value></rating>', '<rating><value>U</value></rating>', '<star-rating system="x"><value>4</value></star-rating>', '<star-rating><value>3</value></star-rating>', '</programme>',
    '<programme start="20260115220000 +0100" channel="c">', '<title>Bare</title>', '</programme>',
    '</tv>', '',
  ].join('\n'));
  assert.equal(toXmltv({ channels: [], programmes: [] }), '<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n</tv>\n');
  assert.equal(toXmltv({ channels: [], programmes: [{ ...bare, aspect: '4:3' }, { ...bare, quality: 'SD' }] }).match(/<video>.*<\/video>/g)!.join('|'), '<video><aspect>4:3</aspect></video>|<video><quality>SD</quality></video>');
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...bare, credits: { 'bad kind': [{ name: 'x' }] } }] }), /credit kind/);
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...bare, credits: { '1x': [{ name: 'x' }] } }] }), XmltvError);
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...bare, credits: { ['a' + 'b'.repeat(40)]: [{ name: 'x' }] } }] }), XmltvError);
  assert.doesNotThrow(() => toXmltv({ channels: [], programmes: [{ ...bare, credits: { 'guest-star': [{ name: 'x' }], ['a' + 'b'.repeat(30)]: [{ name: 'y' }] } }] }));
  assert.equal(formatXmltvTime(Date.UTC(2026, 0, 5, 3, 4, 5)), '20260105030405 +0000');
  assert.equal(formatXmltvTime(Date.UTC(2026, 0, 5), -30), '20260104233000 -0030');
});

test('episode numbers: xmltv_ns in every spacing, on-screen forms, ids, first source wins', () => {
  const ns = (v: string) => episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: v }] });
  const want = { season: 1, episode: 5, part: 2, parts: 2, ids: {} };
  assert.deepEqual(ns('0/3.4/10.1/2'), want);
  assert.deepEqual(ns(' 0 / 3 . 4 / 10 . 1 / 2 '), want);
  assert.deepEqual(ns('0  /  3  .  4  /  10  .  1  /  2'), want);
  assert.deepEqual(ns('0.4.1/2'), want);
  assert.deepEqual(ns('2..1'), { season: 3, part: 2, ids: {} }, 'a missing episode stays missing');
  assert.deepEqual(ns('2.'), { ids: {} });
  assert.deepEqual(ns('abc 0.4.0'), { ids: {} });
  assert.deepEqual(ns('0.4.0 abc'), { ids: {} });
  assert.deepEqual(ns('0.4.0.1'), { ids: {} });
  const on = (v: string) => episodeOf({ episodeNums: [{ system: 'onscreen', value: v }] });
  assert.deepEqual(on('S10E100'), { season: 10, episode: 100, ids: {} });
  assert.deepEqual(on('s1 e2'), { season: 1, episode: 2, ids: {} });
  assert.deepEqual(on('Season S1E2 x'), { season: 1, episode: 2, ids: {} });
  assert.deepEqual(on('12x07'), { season: 12, episode: 7, ids: {} });
  assert.deepEqual(on('S1xE2'), { ids: {} });
  assert.deepEqual(on('S1E22222'), { ids: {} });
  for (const v of ['E5', 'e5', 'Ep5', 'Ep 5', 'Ep. 5', 'Ep.5', 'Episode 5', 'episode.5', ' 5 ', '5', '0005']) assert.equal(on(v).episode, Number(v.replace(/\D/g, '')), v);
  for (const v of ['Season 5', 'x5', '5 ep', 'E', 'Ex5', '12345', 'abc 5', '5 abc', 'Eps 5', '']) assert.deepEqual(on(v), { ids: {} }, v);
  const first = episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: '0.4.' }, { system: 'onscreen', value: 'S09E09' }, { system: 'onscreen', value: 'Ep 9' }] });
  assert.deepEqual(first, { season: 1, episode: 5, ids: {} }, 'a season already known is kept, and so is an episode');
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'onscreen', value: 'S1E1' }, { system: 'onscreen', value: 'S2E2' }, { system: 'season-episode', value: '3.3' }] }), { season: 1, episode: 1, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'onscreen', value: '7' }, { system: 'onscreen', value: '8' }] }), { episode: 7, ids: {} });
  const se = (v: string) => episodeOf({ episodeNums: [{ system: 'season-episode', value: v }] });
  assert.deepEqual(se('2.5'), { season: 2, episode: 5, ids: {} });
  assert.deepEqual(se(' 12.345 '), { season: 12, episode: 345, ids: {} });
  for (const v of ['2.5x', 'x2.5', '2.', '.5', '2,5', 'a.b']) assert.deepEqual(se(v), { ids: {} }, v);
  const ids = episodeOf({ episodeNums: [{ system: 'dd_progid', value: ' EP1 ' }, { system: 'IMDB.com', value: ' tt1 ' }, { system: 'thetvdb.com', value: ' 22 ' }, { system: 'themoviedb.org', value: ' 333 ' }, { system: 'other', value: 'zzz' }] });
  assert.deepEqual(ids.ids, { dd_progid: 'EP1', 'imdb.com': 'tt1', 'thetvdb.com': '22', 'themoviedb.org': '333' });
});

test('episode keys: ids, then season and episode, then the sub-title, then the start', () => {
  const base = prog('a', 0, 'The Show!');
  const k = (extra: Partial<Programme>) => episodeKey({ ...base, ...extra });
  const id = (system: string, value: string) => ({ system, value });
  assert.equal(k({ episodeNums: [id('dd_progid', 'EP0123')] }), 'id:EP0123');
  assert.equal(k({ episodeNums: [id('dd_progid', 'EP0123'), id('xmltv_ns', '0.0.1/2')] }), 'id:EP0123:p2');
  assert.equal(k({ episodeNums: [id('imdb.com', 'I1'), id('thetvdb.com', 'T1')] }), 'id:T1');
  assert.equal(k({ episodeNums: [id('imdb.com', 'I1'), id('thetvdb.com', 'T1'), id('dd_progid', 'D1')] }), 'id:D1');
  assert.equal(k({ episodeNums: [id('imdb.com', 'I1')] }), 'id:I1');
  assert.equal(k({ episodeNums: [id('themoviedb.org', 'M1')], start: 7 }), 'the show|@7', 'a moviedb id alone does not make a key');
  assert.equal(k({ episodeNums: [id('dd_progid', 'SH0123'), id('onscreen', 'S2E3')] }), 'the show|s2e3');
  assert.equal(k({ episodeNums: [id('dd_progid', 'sh0123'), id('onscreen', 'S2E3')] }), 'the show|s2e3');
  assert.equal(k({ episodeNums: [id('dd_progid', 'EP0123450000'), id('onscreen', 'S2E3')] }), 'the show|s2e3');
  assert.equal(k({ episodeNums: [id('dd_progid', 'XSH0123'), id('onscreen', 'S2E3')] }), 'id:XSH0123');
  assert.equal(k({ episodeNums: [id('dd_progid', 'EP00001')] }), 'id:EP00001');
  assert.equal(k({ episodeNums: [id('onscreen', 'Ep 9')] }), 'the show|s0e9');
  assert.equal(k({ episodeNums: [id('xmltv_ns', '1.4.0/3')] }), 'the show|s2e5p1');
  assert.equal(k({ episodeNums: [id('xmltv_ns', '1.4.')] }), 'the show|s2e5');
  assert.equal(k({ episodeNums: [], subTitle: [{ text: 'A  Tale, Told' }] }), 'the show|a tale told');
  assert.equal(k({ episodeNums: [], start: 5 }), 'the show|@5');
  assert.equal(k({ episodeNums: [], title: [], start: 5 }), '|@5');
  assert.equal(k({ episodeNums: [id('dd_progid', 'EP9')], title: [] }), 'id:EP9');
});

test('channel names: every spelling of a shift, and the words that carry no meaning', () => {
  const n = normaliseChannelName;
  assert.deepEqual(n('ITV +1'), { key: 'itv', loose: 'itv', shiftHours: 1 });
  assert.deepEqual(n('ITV + 1'), { key: 'itv', loose: 'itv', shiftHours: 1 });
  assert.deepEqual(n('+1 ITV'), { key: 'itv', loose: 'itv', shiftHours: 1 });
  assert.deepEqual(n('ITV +12'), { key: 'itv', loose: 'itv', shiftHours: 12 });
  assert.deepEqual(n('ITV plus 1'), { key: 'itv', loose: 'itv', shiftHours: 1 });
  assert.deepEqual(n('ITV Plus1'), { key: 'itv', loose: 'itv', shiftHours: 1 });
  assert.deepEqual(n('ITV plus 24'), { key: 'itv', loose: 'itv', shiftHours: 24 });
  assert.deepEqual(n('ITV+1'), { key: 'itv', loose: 'itv', shiftHours: 0 }, 'a plus glued to the name is not a shift');
  assert.deepEqual(n('ITV +123'), { key: 'itv 123', loose: 'itv 123', shiftHours: 0 });
  assert.deepEqual(n('ITV plus'), { key: 'itv plus', loose: 'itv plus', shiftHours: 0 });
  assert.equal(n('Sky HD News').loose, 'sky news');
  assert.equal(n('Sky  hd  channel  ch  tv  sd  uhd  4k  fhd  hevc  h265  News').loose, 'sky news');
  assert.equal(n('Chart HDX').loose, 'chart hdx', 'quality words are whole words');
  assert.equal(n('Sky HD News').key, 'sky hd news');
});

test('channel map: whole results, ties, order, strength and shifts', () => {
  const ch = (id: string, ...names: string[]) => ({ id, names: names.map((text) => ({ text })), icons: [], urls: [] });
  const loc = (id: string, name: string, number?: string) => ({ id, name, ...(number !== undefined ? { number } : {}) });
  const none = (xmltv: string, ambiguous: string[] = []) => ({ xmltv, confidence: 0, how: 'none', shiftMs: 0, ambiguous });
  assert.deepEqual(mapChannels([ch('g', 'Foo')], [loc('L', 'Bar')]), [none('g')]);
  assert.deepEqual(mapChannels([ch('g', 'Foo')], [loc('L', 'Foo')]), [{ xmltv: 'g', local: 'L', confidence: 0.9, how: 'name', shiftMs: 0, ambiguous: [] }]);
  assert.deepEqual(mapChannels([ch('g', 'Foo HD')], [loc('L', 'Foo')]), [{ xmltv: 'g', local: 'L', confidence: 0.75, how: 'name-loose', shiftMs: 0, ambiguous: [] }]);
  assert.deepEqual(mapChannels([ch('L', 'x')], [loc('L', 'Foo')]), [{ xmltv: 'L', local: 'L', confidence: 1, how: 'id', shiftMs: 0, ambiguous: [] }]);
  assert.deepEqual(mapChannels([ch('g', 'x')], [loc('L', 'Foo')], { g: 'L' }), [{ xmltv: 'g', local: 'L', confidence: 1, how: 'id', shiftMs: 0, ambiguous: [] }]);
  assert.deepEqual(mapChannels([ch('g', 'x')], [loc('L', 'Foo')], { g: 'Q' }), [none('g')]);
  assert.deepEqual(mapChannels([ch('g', '')], [loc('L', '')]), [none('g')], 'a name with nothing in it names nothing');
  const shifted = mapChannels([ch('g', 'Foo +1')], [loc('L', 'Foo')])[0]!;
  assert.deepEqual([shifted.local, shifted.how, shifted.shiftMs, shifted.ambiguous], ['L', 'name', 3_600_000, []]);
  assert.ok(Math.abs(shifted.confidence - 0.8) < 1e-9);
  const looseShifted = mapChannels([ch('g', 'Foo HD plus 2')], [loc('L', 'Foo')])[0]!;
  assert.deepEqual([looseShifted.local, looseShifted.how, looseShifted.shiftMs], ['L', 'name-loose', 2 * 3_600_000]);
  assert.ok(Math.abs(looseShifted.confidence - 0.65) < 1e-9);
  assert.deepEqual(mapChannels([ch('g', 'Foo +1')], [loc('L', 'Foo +2')]), [none('g')], 'a +2 channel is not a +1 channel');
  assert.deepEqual(mapChannels([ch('g', 'Foo +1')], [loc('L', 'Foo +1'), loc('M', 'Foo')])[0]!.local, 'L', 'a +1 channel of its own wins');
  assert.deepEqual(mapChannels([ch('g', 'Foo')], [loc('L', 'Foo +1')]), [none('g')]);
  assert.deepEqual(mapChannels([ch('g', 'Foo +1')], [loc('L', 'Foo'), loc('M', 'Foo')]), [none('g')].map((x) => ({ ...x, ambiguous: [] })), 'two base channels to shift from: no answer');
  assert.deepEqual(mapChannels([ch('g', 'Film4')], [loc('Z', 'Film4'), loc('B', 'Film4'), loc('M', 'Film4')]), [none('g', ['B', 'M', 'Z'])], 'ambiguous ids are listed in order');
  assert.deepEqual(mapChannels([ch('g', 'Foo HD')], [loc('Z', 'Foo'), loc('B', 'Foo')]), [none('g', ['B', 'Z'])]);
  const num = (names: string[], locals: ReturnType<typeof loc>[]) => mapChannels([ch('g', ...names)], locals)[0]!;
  for (const [name, number] of [['101', '101'], [' 7.1 ', '7.1'], ['7.123', '7.123'], ['1', '1'], ['1234', '1234']] as const) assert.deepEqual([num(['Zed', name], [loc('L', 'Q', number)]).local, num(['Zed', name], [loc('L', 'Q', number)]).how], ['L', 'number'], name);
  for (const name of ['12345', '1.2345', 'ch 5', '5 x', '5x', 'x5', '5.', '.5']) assert.equal(num(['Zed', name], [loc('L', 'Q', name.trim())]).how, 'none', name);
  assert.deepEqual(num(['9'], [loc('L', 'Q', '9')]), { xmltv: 'g', local: 'L', confidence: 0.6, how: 'number', shiftMs: 0, ambiguous: [] });
  assert.deepEqual(num(['9'], [loc('M', 'Q', '9'), loc('K', 'R', '9'), loc('N', 'S')]), none('g', ['K', 'M']), 'two channels with that number');
  assert.deepEqual(num(['9'], [loc('N', 'S')]), none('g'));
  const tie = mapChannels([ch('a', 'Dave'), ch('b', 'Dave')], [loc('L', 'Dave')]);
  assert.deepEqual(tie.map((m) => m.local), ['L', undefined], 'equal strength: the first keeps it');
  const weakFirst = mapChannels([ch('a', 'Dave HD'), ch('b', 'Dave')], [loc('L', 'Dave')]);
  assert.deepEqual(weakFirst.map((m) => m.local), [undefined, 'L'], 'the stronger keeps it');
  assert.deepEqual(weakFirst[0], { xmltv: 'a', confidence: 0, how: 'none', shiftMs: 0, ambiguous: ['L'] });
});

const noStopProg = (c: string, h: number, t: string, o: Partial<Programme> = {}): Programme => {
  const { stop, ...rest } = prog(c, h, t, o);
  void stop;
  return rest as Programme;
};

test('guide: defaults for a missing stop, the limit on one airing, and what a stop of zero length becomes', () => {
  const g = new Guide();
  g.add([noStopProg('a', 0, 'Lone'), noStopProg('b', 0, 'Long', { lengthMs: 45 * 60_000 }), noStopProg('c', 0, 'Next'), noStopProg('c', 10, 'Later'), noStopProg('d', 0, 'Far'), noStopProg('d', 100, 'Very far')]);
  assert.equal(g.between('a', 0, Infinity)[0]!.end - T0, 30 * 60_000);
  assert.equal(g.between('b', 0, Infinity)[0]!.end - T0, 45 * 60_000);
  assert.equal(g.between('c', 0, Infinity)[0]!.end - T0, 10 * H, 'a missing stop is taken from the next start');
  assert.equal(g.between('d', 0, Infinity)[0]!.end - T0, 24 * H, 'but never longer than a day');
  const short = new Guide({ maxLengthMs: 2 * H, defaultLengthMs: 5 * H });
  short.add([noStopProg('a', 0, 'X'), prog('b', 0, 'Y', { stop: T0 + 9 * H })]);
  assert.equal(short.between('a', 0, Infinity)[0]!.end - T0, 2 * H);
  assert.equal(short.between('b', 0, Infinity)[0]!.end - T0, 2 * H);
  const zero = new Guide();
  zero.add([prog('a', 0, 'Z', { stop: T0 })]);
  assert.equal(zero.between('a', 0, Infinity)[0]!.end, T0 + 1);
  const early = new Guide();
  early.add([prog('a', 0, 'Backwards', { stop: T0 - H })]);
  assert.equal(early.between('a', 0, Infinity)[0]!.end, T0 + 1);
});

test('guide: one airing per channel and start; the better source wins; a known stop is kept', () => {
  const g = new Guide();
  g.add([prog('a', 0, 'One'), prog('a', 0, 'Same start'), prog('b', 0, 'Other channel')]);
  assert.deepEqual(g.between('a', 0, Infinity).map((x) => x.title[0]!.text), ['Same start']);
  assert.equal(g.between('b', 0, Infinity).length, 1);
  const eq = new Guide();
  eq.add([prog('a', 0, 'First')], 3);
  eq.add([prog('a', 0, 'Second')], 3);
  eq.add([prog('a', 0, 'Lower')], 2);
  assert.equal(eq.between('a', 0, Infinity)[0]!.title[0]!.text, 'Second');
  assert.equal(eq.between('a', 0, Infinity)[0]!.source, 3);
  const keep = new Guide();
  keep.add([prog('a', 0, 'Known', { stop: T0 + 2 * H })], 1);
  keep.add([noStopProg('a', 0, 'Better', { lengthMs: H })], 2);
  const k = keep.between('a', 0, Infinity)[0]!;
  assert.deepEqual([k.title[0]!.text, k.stop, k.end], ['Better', T0 + 2 * H, T0 + 2 * H]);
  const replace = new Guide();
  replace.add([noStopProg('a', 0, 'Old')], 1);
  replace.add([prog('a', 0, 'New', { stop: T0 + 3 * H })], 2);
  assert.equal(replace.between('a', 0, Infinity)[0]!.stop, T0 + 3 * H);
  const neither = new Guide();
  neither.add([noStopProg('a', 0, 'Old')], 1);
  neither.add([noStopProg('a', 0, 'New')], 2);
  assert.ok(!('stop' in neither.between('a', 0, Infinity)[0]!));
  const stopless = new Guide({ defaultLengthMs: H });
  stopless.add([noStopProg('a', 0, 'X')]);
  assert.ok(!('stop' in stopless.between('a', 0, Infinity)[0]!));
  assert.equal(stopless.between('a', 0, Infinity)[0]!.end, T0 + H);
});

test('guide: shifts move start, stop and end; a rename to nothing drops the programme', () => {
  const g = new Guide();
  g.add([prog('p', 0, 'Shown'), noStopProg('p', 5, 'Open', { lengthMs: H }), prog('drop', 0, 'Gone')], 0, { shiftMs: (c) => (c === 'p' ? 2 * H : 0), rename: (c) => (c === 'drop' ? undefined : c) });
  const [a, b] = g.between('p', 0, Infinity);
  assert.deepEqual([a!.start - T0, a!.stop! - T0, a!.end - T0], [2 * H, 3 * H, 3 * H]);
  assert.deepEqual([b!.start - T0, b!.end - T0, 'stop' in b!], [7 * H, 8 * H, false]);
  assert.deepEqual(g.channels(), ['p']);
  assert.deepEqual(g.between('drop', 0, Infinity), []);
});

test('guide: channels sorted, between and now and gaps at their exact edges', () => {
  const g = new Guide();
  g.add([prog('b', 0, 'B0'), prog('a', 0, 'A0'), prog('a', 1, 'A1'), prog('a', 3, 'A3')]);
  assert.deepEqual(g.channels(), ['a', 'b']);
  assert.deepEqual(g.all().map((x) => x.title[0]!.text), ['A0', 'A1', 'A3', 'B0']);
  const t = (x: Airing[]) => x.map((y) => y.title[0]!.text);
  assert.deepEqual(t(g.between('a', T0 + H, T0 + 2 * H)), ['A1'], 'an airing that ends at `from` or starts at `to` is outside');
  assert.deepEqual(t(g.between('a', T0 + H - 1, T0 + H + 1)), ['A0', 'A1']);
  assert.deepEqual(t(g.between('a', T0 + 2 * H, T0 + 3 * H)), []);
  const now = (at: number) => { const r = g.now('a', at); return [r.current?.title[0]!.text, r.next?.title[0]!.text]; };
  assert.deepEqual(now(T0 - 1), [undefined, 'A0']);
  assert.deepEqual(now(T0), ['A0', 'A1']);
  assert.deepEqual(now(T0 + H - 1), ['A0', 'A1']);
  assert.deepEqual(now(T0 + H), ['A1', 'A3']);
  assert.deepEqual(now(T0 + 2 * H), [undefined, 'A3']);
  assert.deepEqual(now(T0 + 3 * H), ['A3', undefined]);
  assert.deepEqual(g.now('a', T0 + 5 * H), {});
  const gaps = (min?: number) => g.gaps('a', T0, T0 + 5 * H, min);
  assert.deepEqual(gaps(), [{ from: T0 + 2 * H, to: T0 + 3 * H }, { from: T0 + 4 * H, to: T0 + 5 * H }]);
  assert.deepEqual(gaps(H), [{ from: T0 + 2 * H, to: T0 + 3 * H }, { from: T0 + 4 * H, to: T0 + 5 * H }], 'a gap of exactly the minimum counts');
  assert.deepEqual(gaps(H + 1), []);
  assert.deepEqual(g.gaps('a', T0, T0 + 4 * H + 30_000), [{ from: T0 + 2 * H, to: T0 + 3 * H }], 'a trailing gap under a minute is not one');
  assert.deepEqual(g.gaps('a', T0, T0 + 4 * H + 60_000).length, 2, 'and one of exactly a minute is');
  assert.deepEqual(g.gaps('a', T0 + 30_000, T0 + 3 * H), [{ from: T0 + 2 * H, to: T0 + 3 * H }], 'a leading gap under a minute is not one');
  assert.deepEqual(g.gaps('a', T0 - 60_000, T0 + 3 * H)[0], { from: T0 - 60_000, to: T0 });
  assert.deepEqual(g.gaps('nope', T0, T0 + H), [{ from: T0, to: T0 + H }]);
});

test('guide search: every word, across title, sub-title and description, within a window, in order, limited', () => {
  const g = new Guide();
  g.add([
    prog('b', 1, 'Quiet', { desc: [{ text: 'Night falls' }] }), prog('a', 1, 'Quiet Night'), prog('a', 0, 'Early', { subTitle: [{ text: 'quiet night' }] }),
    prog('a', 5, 'Zebra'), prog('a', 6, 'Quiet night owl'),
  ]);
  const found = (q: string, o?: { from?: number; to?: number; limit?: number }) => g.search(q, o).map((x) => `${x.channel}${(x.start - T0) / H}`);
  assert.deepEqual(found('quiet night'), ['a0', 'a1', 'b1', 'a6'], 'by start, then channel');
  assert.deepEqual(found('quiet zebra'), []);
  assert.deepEqual(found('Quiet NIGHT owl'), ['a6']);
  assert.deepEqual(found('ghu'), []);
  assert.deepEqual(found('tni'), [], 'words are not run together from different fields');
  assert.deepEqual(found('quiet night', { limit: 2 }), ['a0', 'a1']);
  assert.deepEqual(found('quiet night', { limit: 0 }), []);
  assert.deepEqual(found('quiet night', { from: T0 + H }), ['a1', 'b1', 'a6']);
  assert.deepEqual(found('quiet night', { from: T0 + 2 * H }), ['a6']);
  assert.deepEqual(found('quiet', { from: T0 + 2 * H }), ['a6']);
  assert.deepEqual(found('quiet', { from: T0 + H }), ['a1', 'b1', 'a6'], 'an airing ending at `from` is out; one running through it is in');
  assert.deepEqual(found('quiet', { to: T0 + H }), ['a0']);
  assert.deepEqual(found('quiet', { to: T0 + H + 1 }), ['a0', 'a1', 'b1']);
  assert.deepEqual(found('quiet', { from: T0 + H, to: T0 + 6 * H }), ['a1', 'b1']);
  assert.equal(new Guide().search('x').length, 0);
});

test('globs: accents, punctuation, digits and a mismatch with no star', () => {
  assert.ok(globMatch('café*', 'CAFE au lait'));
  assert.ok(globMatch('a - b', 'a--b'), 'a run of punctuation is one space');
  assert.ok(globMatch('s01*', 'S01E02'));
  assert.ok(!globMatch('s01*', 'S02E02'));
  assert.ok(globMatch('ab', 'AB'));
  assert.ok(!globMatch('ab', 'abab'));
  assert.ok(!globMatch('ab', 'xab'));
  assert.ok(!globMatch('abc', 'abd'));
  assert.ok(!globMatch('abc', 'ab'));
  assert.ok(!globMatch('a?c', 'ac'));
  assert.ok(globMatch('a?c', 'abc'));
  assert.ok(globMatch('a*b*c', 'a x b y c'));
  assert.ok(!globMatch('a*b*c', 'a x c y b'));
  assert.ok(globMatch('*a', 'bbba'));
  assert.ok(!globMatch('*a', 'bbbab'));
  assert.ok(globMatch('', ''));
  assert.ok(!globMatch('', 'x'));
  assert.ok(globMatch('abc***', 'abc'));
  assert.ok(!globMatch('abcd*', 'abc'));
  assert.ok(globMatch('x*y*z', 'xyz'));
});

test('time zone parts: every weekday, and a zone that does not exist', () => {
  const days = Array.from({ length: 7 }, (_, i) => localParts(Date.UTC(2026, 0, 11 + i, 12, 0), 'UTC').day);
  assert.deepEqual(days, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(localParts(Date.UTC(2026, 0, 11, 0, 5), 'UTC'), { day: 0, minutes: 5 });
  assert.deepEqual(localParts(Date.UTC(2026, 0, 11, 23, 59), 'UTC'), { day: 0, minutes: 23 * 60 + 59 });
  assert.throws(() => localParts(0, 'Mars/Base'), /"Mars\/Base" is not a time zone/);
});

test('rules: each part of a title rule must hold, and a title that is missing is empty', () => {
  const p = prog('bbc', 0, 'Great British Bake Off', { categories: [{ text: 'Reality' }, { text: 'Food' }], credits: { presenter: [{ name: 'Noel Fielding' }], actor: [{ name: 'Sandi Toksvig' }] }, subTitle: [{ text: 'Cake Week' }], desc: [{ text: 'Baking in a tent' }] });
  const m = (r: Omit<RecordingRule, 'id'>, q: Programme = p) => ruleMatches({ id: 'r', ...r }, q);
  assert.ok(!m({ title: { contains: 'cricket' } }));
  assert.ok(!m({ title: { startsWith: 'bake' } }));
  assert.ok(!m({ title: { glob: '*cricket*' } }));
  assert.ok(!m({ title: { is: 'great british bake off', contains: 'cricket' } }));
  assert.ok(!m({ title: { contains: 'bake', startsWith: 'bake' } }));
  assert.ok(!m({ title: { startsWith: 'great', glob: 'nope*' } }));
  assert.ok(m({ title: { is: 'Great British Bake Off', contains: 'british', startsWith: 'great', glob: 'great*off' } }));
  assert.ok(m({ title: { is: '' } }, { ...p, title: [] }));
  assert.ok(!m({ title: { is: 'x' } }, { ...p, title: [] }));
  assert.ok(m({ title: {} }));
  assert.ok(m({ people: ['nobody', 'sandi toksvig'] }) && !m({ people: ['nobody', 'somebody'] }) && m({ people: [] }));
  assert.ok(m({ categories: ['food'] }) && m({ categories: [] }));
  assert.ok(m({ words: ['cake', 'tent'] }) && !m({ words: ['cake', 'cricket'] }) && m({ words: [] }));
  assert.ok(!m({ words: ['offcake'] }), 'words are not run across fields');
  assert.ok(m({ channels: ['x', 'bbc'] }) && !m({ channels: [] }));
  assert.ok(ruleMatches({ id: 'r', channels: ['mine'] }, p, () => 'mine') && !ruleMatches({ id: 'r', channels: ['bbc'] }, p, () => 'mine'));
  assert.ok(m({ newOnly: true }, { ...p, previouslyShown: true, premiere: true }));
  assert.ok(!m({ newOnly: true }, { ...p, previouslyShown: true }));
  assert.ok(m({ newOnly: false }, { ...p, previouslyShown: true }));
});

test('rules: length comes from the stop, else from the length, else nothing', () => {
  const { stop, ...open } = prog('c', 0, 'x');
  void stop;
  const noStop = open as Programme;
  const m = (r: Omit<RecordingRule, 'id'>, q: Programme) => ruleMatches({ id: 'r', ...r }, q);
  assert.ok(m({ minMinutes: 45, maxMinutes: 45 }, { ...noStop, lengthMs: 45 * 60_000 }));
  assert.ok(!m({ minMinutes: 46 }, { ...noStop, lengthMs: 45 * 60_000 }));
  assert.ok(!m({ maxMinutes: 44 }, { ...noStop, lengthMs: 45 * 60_000 }));
  assert.ok(!m({ minMinutes: 1 }, noStop) && !m({ maxMinutes: 600 }, noStop), 'no length known, so a length rule cannot be met');
  assert.ok(m({}, noStop));
  assert.ok(m({ minMinutes: 30, maxMinutes: 30 }, prog('c', 0, 'x', { stop: T0 + 30 * 60_000, lengthMs: 5 * 60_000 })), 'a stop outranks a length');
  assert.ok(m({ minMinutes: 0 }, prog('c', 0, 'x', { stop: T0 })));
});

test('rule windows: one-sided, from equal to to, midnight, and the edges to the minute', () => {
  const at = (h: number, m = 0) => prog('c', 0, 'x', { start: Date.UTC(2026, 0, 15, h, m), stop: Date.UTC(2026, 0, 15, h + 1, m) });
  const w = (window: NonNullable<RecordingRule['window']>) => (q: Programme) => ruleMatches({ id: 'r', window }, q);
  const only = w({ timeZone: 'UTC', from: '19:00' });
  assert.ok(only(at(19)) && only(at(23, 59)) && !only(at(18, 59)) && !only(at(0)));
  const until = w({ timeZone: 'UTC', to: '06:30' });
  assert.ok(until(at(0)) && until(at(6, 29)) && !until(at(6, 30)) && !until(at(12)));
  const inside = w({ timeZone: 'UTC', from: '07:05', to: '07:06' });
  assert.ok(inside(at(7, 5)) && !inside(at(7, 6)) && !inside(at(7, 4)));
  const same = w({ timeZone: 'UTC', from: '10:00', to: '10:00' });
  assert.ok(!same(at(10)) && !same(at(11)) && !same(at(9, 59)), 'an empty window holds nothing');
  const wrap = w({ timeZone: 'UTC', from: '22:30', to: '01:15' });
  assert.ok(wrap(at(22, 30)) && wrap(at(23)) && wrap(at(0)) && wrap(at(1, 14)) && !wrap(at(1, 15)) && !wrap(at(22, 29)) && !wrap(at(12)));
  assert.ok(w({ timeZone: 'UTC', from: '0:00', to: '24:00' })(at(23, 59)));
  assert.ok(w({ timeZone: 'UTC', from: '23:00', to: '24:00' })(at(23, 30)) && !w({ timeZone: 'UTC', from: '23:00', to: '24:00' })(at(22, 59)));
  assert.ok(w({ timeZone: 'UTC', days: [4] })(at(12)) && !w({ timeZone: 'UTC', days: [] })(at(12)));
  assert.ok(w({ timeZone: 'UTC', days: [4], from: '12:00', to: '13:00' })(at(12)) && !w({ timeZone: 'UTC', days: [3], from: '12:00', to: '13:00' })(at(12)));
  for (const bad of ['7pm', '25:00', '12:60', '12:5', 'x12:00', '12:00x', '', '1200']) assert.throws(() => w({ timeZone: 'UTC', from: bad })(at(12)), /is not a time like 20:30/, bad);
  assert.throws(() => w({ timeZone: 'UTC', to: '99:00' })(at(12)), XmltvError);
  assert.ok(w({ timeZone: 'UTC', from: '24:00', to: '24:00' })(at(12)) === false);
  assert.ok(w({ timeZone: 'UTC', from: '12:59', to: '13:00' })(at(12, 59)) && !w({ timeZone: 'UTC', from: '12:58', to: '12:59' })(at(12, 59)));
  assert.ok(w({ timeZone: 'UTC', from: '01:00', to: '02:00' })(at(1, 30)) && !w({ timeZone: 'UTC', from: '01:00', to: '01:30' })(at(1, 30)));
});

const T = (id: string, startH: number, title: string, o: Partial<Programme> = {}) => prog(id, startH, title, o);

test('plan: priorities, ties by position, and the earlier airing first', () => {
  const g = new Guide();
  g.add([T('a', 0, 'Show')]);
  const who = (rules: RecordingRule[]) => plan(rules, g, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule);
  assert.deepEqual(who([{ id: 'x', title: { is: 'Show' } }, { id: 'y', title: { is: 'Show' } }]), ['x']);
  assert.deepEqual(who([{ id: 'x', title: { is: 'Show' } }, { id: 'y', title: { is: 'Show' }, priority: 1 }]), ['y']);
  assert.deepEqual(who([{ id: 'x', title: { is: 'Show' }, priority: -1 }, { id: 'y', title: { is: 'Show' } }]), ['y']);
  assert.deepEqual(who([{ id: 'x', title: { is: 'Show' }, priority: 5 }, { id: 'y', title: { is: 'Show' }, priority: 5 }, { id: 'z', title: { is: 'Show' }, priority: 6 }]), ['z']);
  const clash = new Guide();
  clash.add([T('b', 1, 'Late', { stop: T0 + 3 * H }), T('a', 0, 'Early', { stop: T0 + 2 * H }), T('z', 0, 'Same time', { stop: T0 + 2 * H })]);
  const r = plan([{ id: 'all', title: { glob: '*' }, keep: 'all' }], clash, { now: T0 - H, tuners: 1 });
  assert.deepEqual(r.scheduled.map((x) => x.programme.title[0]!.text), ['Early']);
  assert.deepEqual(r.skipped.map((x) => x.programme.title[0]!.text).sort(), ['Late', 'Same time']);
  const swap = new Guide();
  swap.add([T('a', 1, 'Second', { stop: T0 + 3 * H }), T('b', 0, 'First', { stop: T0 + 2 * H })]);
  assert.deepEqual(plan([{ id: 'all', title: { glob: '*' }, keep: 'all' }], swap, { now: T0 - H, tuners: 1 }).scheduled.map((x) => x.programme.title[0]!.text), ['First']);
  const three = new Guide();
  three.add([T('a', 2, 'C', { stop: T0 + 4 * H }), T('b', 0, 'A', { stop: T0 + 5 * H }), T('c', 1, 'B', { stop: T0 + 3 * H })]);
  assert.deepEqual(plan([{ id: 'all', title: { glob: '*' }, keep: 'all' }], three, { now: T0 - H, tuners: 1 }).scheduled.map((x) => x.programme.title[0]!.text), ['A']);
});

test('plan: airings that end at now or start at the limit are out; partial only when it began before now', () => {
  const g = new Guide();
  g.add([T('a', 0, 'Ends at now'), T('a', 1, 'Starts at now'), T('a', 3, 'At the limit')]);
  const rules: RecordingRule[] = [{ id: 'all', title: { glob: '*' }, keep: 'all' }];
  const p = plan(rules, g, { now: T0 + H, tuners: 3, until: T0 + 3 * H });
  assert.deepEqual(p.scheduled.map((r) => [r.programme.title[0]!.text, r.partial, r.start - T0, r.end - T0]), [['Starts at now', false, H, 2 * H]]);
  const padded = plan([{ id: 'p', title: { glob: '*' }, keep: 'all', padBeforeMs: 60_000 }], g, { now: T0 + H, tuners: 3, until: T0 + 3 * H }).scheduled[0]!;
  assert.deepEqual([padded.partial, padded.start - T0], [true, H]);
  const both = plan(rules, g, { now: T0 + H, tuners: 3 }).scheduled.map((r) => r.programme.title[0]!.text);
  assert.deepEqual(both, ['Starts at now', 'At the limit']);
  const inProgress = plan(rules, g, { now: T0 + H + 1, tuners: 3 }).scheduled[0]!;
  assert.deepEqual([inProgress.partial, inProgress.start], [true, T0 + H + 1]);
});

test('plan: keep all records every airing; keep episode one per episode and rule; recorded ones are skipped', () => {
  const ep = [{ system: 'onscreen', value: 'S01E01' }];
  const g = new Guide();
  g.add([T('a', 0, 'Show', { episodeNums: ep }), T('b', 3, 'Show', { episodeNums: ep }), T('a', 5, 'Show', { episodeNums: [{ system: 'onscreen', value: 'S01E02' }] })]);
  const run = (rules: RecordingRule[], o: Partial<Parameters<typeof plan>[2]> = {}) => plan(rules, g, { now: T0 - H, tuners: 3, ...o });
  assert.deepEqual(run([{ id: 'k', title: { is: 'Show' }, keep: 'all' }]).scheduled.map((r) => r.programme.channel + (r.programme.start - T0) / H), ['a0', 'b3', 'a5']);
  assert.deepEqual(run([{ id: 'k', title: { is: 'Show' } }]).scheduled.map((r) => r.programme.channel + (r.programme.start - T0) / H), ['a0', 'a5']);
  const key = run([{ id: 'k', title: { is: 'Show' } }]).scheduled[0]!.key;
  assert.deepEqual(run([{ id: 'k', title: { is: 'Show' } }], { recorded: new Set([key]) }).scheduled.map((r) => r.programme.start - T0), [5 * H]);
  assert.deepEqual(run([{ id: 'k', title: { is: 'Show' } }], { recorded: new Set([key]) }).skipped.map((s) => [s.reason, s.programme.channel]), [['already-recorded', 'a'], ['already-recorded', 'b']]);
  assert.equal(run([{ id: 'k', title: { is: 'Show' }, keep: 'all' }], { recorded: new Set([key]) }).scheduled.length, 3, 'keep all does not look at what is recorded');
  const two = run([{ id: 'r1', channels: ['a'], title: { is: 'Show' } }, { id: 'r2', channels: ['b'], title: { is: 'Show' } }]);
  assert.deepEqual(two.scheduled.map((r) => [r.rule, r.programme.channel]).sort(), [['r1', 'a'], ['r1', 'a'], ['r2', 'b']], 'each rule gets its own recording of an episode');
});

test('plan: tuners are counted at every moment, not only at the start', () => {
  const g = new Guide();
  g.add([T('a', 0, 'A', { stop: T0 + 10 * H }), T('b', 5, 'B', { stop: T0 + 15 * H }), T('c', 0, 'C', { stop: T0 + 20 * H }), T('d', 10, 'D', { stop: T0 + 11 * H }), T('e', 0, 'E', { stop: T0 + 3 * H }), T('f', 5, 'F', { stop: T0 + 8 * H })]);
  const rules: RecordingRule[] = [
    { id: 'a', channels: ['a'], priority: 9, keep: 'all' }, { id: 'b', channels: ['b'], priority: 8, keep: 'all' }, { id: 'c', channels: ['c'], priority: 7, keep: 'all' },
    { id: 'd', channels: ['d'], priority: 6, keep: 'all' }, { id: 'e', channels: ['e'], priority: 5, keep: 'all' }, { id: 'f', channels: ['f'], priority: 4, keep: 'all' },
  ];
  const p = plan(rules, g, { now: T0 - H, tuners: 2 });
  assert.deepEqual(p.scheduled.map((r) => r.rule), ['a', 'e', 'b', 'd'], 'c would need a third tuner from 5h; d starts when a has ended; e ends before b starts');
  assert.deepEqual(p.skipped.map((s) => [s.rule, s.reason]).sort(), [['c', 'conflict'], ['f', 'conflict']]);
  const back = new Guide();
  back.add([T('a', 0, 'One', { stop: T0 + H }), T('a', 1, 'Two', { stop: T0 + 2 * H }), T('b', 1, 'Three', { stop: T0 + 3 * H })]);
  assert.equal(plan([{ id: 'x', title: { glob: '*' }, keep: 'all' }], back, { now: T0 - H, tuners: 1 }).scheduled.length, 2, 'back to back is not overlapping');
  assert.equal(plan([{ id: 'x', title: { glob: '*' }, keep: 'all', padAfterMs: 1 }], back, { now: T0 - H, tuners: 1 }).scheduled.length, 1, 'but one millisecond of padding is');
  const early = new Guide();
  early.add([T('a', 0, 'Early start', { stop: T0 + 3 * H }), T('b', 1, 'Middle', { stop: T0 + 2 * H }), T('c', 1.5, 'Other', { stop: T0 + 4 * H })]);
  const mid = plan([{ id: 'x', title: { glob: '*' }, keep: 'all' }], early, { now: T0 - H, tuners: 2 });
  assert.deepEqual(mid.scheduled.map((r) => r.programme.title[0]!.text), ['Early start', 'Middle'], 'the third starts while two are running');
  assert.throws(() => plan([], new Guide(), { now: 0, tuners: 0 }), /whole number of at least one/);
  assert.throws(() => plan([], new Guide(), { now: 0, tuners: 1.5 }), XmltvError);
  assert.deepEqual(plan([], new Guide(), { now: 0, tuners: 1 }), { scheduled: [], skipped: [] });
});

test('plan: the schedule comes out in time order, whatever the priorities', () => {
  const g = new Guide();
  g.add([T('a', 5, 'Late but important', { stop: T0 + 6 * H }), T('b', 0, 'Early but minor', { stop: T0 + 1 * H }), T('c', 0, 'Early too', { stop: T0 + 1 * H })]);
  const p = plan([{ id: 'hi', title: { is: 'Late but important' }, priority: 9 }, { id: 'lo', title: { glob: 'early*' }, priority: 1, keep: 'all' }], g, { now: T0 - H, tuners: 2 });
  assert.deepEqual(p.scheduled.map((r) => r.programme.channel), ['b', 'c', 'a']);
  const q = plan([{ id: 'hi', channels: ['c'], priority: 9, keep: 'all' }, { id: 'lo', channels: ['b'], priority: 1, keep: 'all' }], g, { now: T0 - H, tuners: 2 });
  assert.deepEqual(q.scheduled.map((r) => r.programme.channel), ['b', 'c']);
});

test('defect: a leap second belongs to its minute on any date, and an offset is at most fourteen hours', () => {
  assert.equal(parseXmltvTime('20261231235960'), Date.UTC(2027, 0, 1), 'the leap second of the last day of the year');
  assert.equal(parseXmltvTime('20260630235960 +0200'), Date.UTC(2026, 6, 1) - 2 * H);
  assert.equal(parseXmltvTime('20260228235960'), Date.UTC(2026, 2, 1));
  assert.equal(parseXmltvTime('20261231235961'), undefined);
  assert.equal(parseXmltvTime('20261231240000'), undefined);
  assert.equal(parseXmltvTime('20260115200000 +1401'), undefined);
  assert.equal(parseXmltvTime('20260115200000 -1401'), undefined);
  assert.equal(parseXmltvTime('20260115200000 +1459'), undefined);
  assert.equal(parseXmltvTime('20260115200000 -1400'), Date.UTC(2026, 0, 16, 10, 0, 0));
  assert.equal(parseXmltvTime('20260115200000 +1359'), Date.UTC(2026, 0, 15, 6, 1, 0));
  assert.equal(parseXmltv(`<tv>${CH}<programme start="20261231235960" stop="20270101000500" channel="a"><title>T</title></programme></tv>`).programmes[0]!.start, Date.UTC(2027, 0, 1));
});

test('defect: a CDATA section is literal text, ampersands and all; outside it a stray ampersand is made safe', () => {
  const desc = (inner: string) => one(`<desc>${inner}</desc>`).programmes[0]!.desc[0]!.text;
  assert.equal(desc('<![CDATA[Tom & Jerry &amp; co &#65; &unknown;]]>'), 'Tom & Jerry &amp; co &#65; &unknown;');
  assert.equal(desc('a & <![CDATA[b & c]]> & d'), 'a & b & c & d');
  assert.equal(desc('<![CDATA[x & y]]><![CDATA[ & z]]> & w'), 'x & y & z & w');
  assert.equal(desc('<![CDATA[ <![CDATA[ & ]]> &amp; &x'), '<![CDATA[ & & &x');
  assert.equal(desc('&lt;![CDATA[ & ]]&gt; &'), '<![CDATA[ & ]]> &');
  assert.throws(() => parseXmltv('<tv><![CDATA[ & </tv>'), XmltvError);
  const big = '<tv>' + '<![CDATA['.repeat(20_000) + '</tv>';
  const t0 = Date.now();
  assert.throws(() => parseXmltv(big), XmltvError);
  assert.ok(Date.now() - t0 < 2000, 'unclosed sections are not a quadratic search');
});

test('defect: a time that cannot be read back is not written', () => {
  assert.throws(() => formatXmltvTime(NaN), XmltvError);
  assert.throws(() => formatXmltvTime(Infinity), XmltvError);
  assert.throws(() => formatXmltvTime(Date.UTC(10000, 0, 1)), XmltvError);
  const inYear = (y: number) => new Date(0).setUTCFullYear(y, 0, 1);
  assert.throws(() => formatXmltvTime(inYear(50)), XmltvError);
  assert.throws(() => formatXmltvTime(inYear(99)), XmltvError);
  assert.throws(() => formatXmltvTime(inYear(-1)), XmltvError);
  assert.throws(() => formatXmltvTime(0, 0.5), XmltvError);
  assert.throws(() => formatXmltvTime(0, NaN), XmltvError);
  assert.throws(() => formatXmltvTime(0, 14 * 60 + 1), XmltvError);
  assert.throws(() => formatXmltvTime(0, -14 * 60 - 1), XmltvError);
  assert.equal(formatXmltvTime(0, 14 * 60), '19700101140000 +1400');
  assert.equal(formatXmltvTime(0, -14 * 60), '19691231100000 -1400');
  assert.equal(formatXmltvTime(Date.UTC(9999, 11, 31, 23, 59, 59)), '99991231235959 +0000');
  assert.equal(formatXmltvTime(inYear(100)), '01000101000000 +0000');
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...prog('a', 0, 'x'), start: NaN }] }), XmltvError);
  assert.throws(() => toXmltv({ channels: [], programmes: [{ ...prog('a', 0, 'x'), stop: Infinity }] }), XmltvError);
  assert.throws(() => toXmltv({ channels: [], programmes: [prog('a', 0, 'x')] }, { offsetMinutes: 1e9 }), XmltvError);
  const noLen = toXmltv({ channels: [], programmes: [{ ...prog('a', 0, 'x'), lengthMs: Infinity }, { ...prog('a', 1, 'y'), lengthMs: NaN }, { ...prog('a', 2, 'z'), lengthMs: -5 }] });
  assert.ok(!noLen.includes('<length'));
});

test('defect: episode numbers too large to be exact are left out, not turned into Infinity', () => {
  const big = '9'.repeat(400);
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: `${big}.1.` }] }), { episode: 2, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: `0/${big}.9007199254740991.9007199254740990/${big}` }] }), { season: 1, part: 9007199254740991, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: `1.9007199254740990/9007199254740991.0/9007199254740991` }] }), { season: 2, episode: 9007199254740991, part: 1, parts: 9007199254740991, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'season-episode', value: `${big}.3` }, { system: 'season-episode', value: '2.5' }] }), { season: 2, episode: 5, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'season-episode', value: '9007199254740991.9007199254740991' }] }), { season: 9007199254740991, episode: 9007199254740991, ids: {} });
});

test('defect: a window cannot end after midnight', () => {
  const at = prog('c', 0, 'x');
  for (const bad of ['24:01', '24:30', '24:59']) assert.throws(() => ruleMatches({ id: 'r', window: { timeZone: 'UTC', to: bad } }, at), /is not a time like 20:30/, bad);
  assert.doesNotThrow(() => ruleMatches({ id: 'r', window: { timeZone: 'UTC', to: '24:00' } }, at));
});

test('more: long channel ids in every message, empty ratings, multi-digit totals, unknown systems', () => {
  const long = 'c'.repeat(60);
  const x = parseXmltv(`<tv><channel id="${long}"/><programme start="20260101000000" stop="20260101000000" channel="${long}"><title>T</title></programme></tv>`);
  assert.deepEqual(x.problems, [`a programme on ${JSON.stringify('c'.repeat(40))} has a stop that is not after its start or is over two days later`]);
  const p = one('<star-rating/><star-rating system="x"><value/></star-rating><star-rating system="y"><value>1/5</value></star-rating><rating/>').programmes[0]!;
  assert.deepEqual(p.stars, [{ system: 'y', value: '1/5' }]);
  assert.deepEqual(p.ratings, []);
  const ns = (v: string) => episodeOf({ episodeNums: [{ system: 'xmltv_ns', value: v }] });
  assert.deepEqual(ns('0/13.4.1'), { season: 1, episode: 5, part: 2, ids: {} });
  assert.deepEqual(ns('0.4.1/12'), { season: 1, episode: 5, part: 2, parts: 12, ids: {} });
  assert.deepEqual(ns('10/13.20/130.3/12'), { season: 11, episode: 21, part: 4, parts: 12, ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'other', value: '3.4' }, { system: 'x', value: 'S1E2' }, { system: 'Ep', value: '5' }] }), { ids: {} });
  assert.deepEqual(episodeOf({ episodeNums: [{ system: 'SEASON-EPISODE', value: '3.4' }] }), { season: 3, episode: 4, ids: {} });
});

test('more: channel names with letters that are not ASCII, and numbers that only look like channel numbers', () => {
  assert.equal(normaliseChannelName('Foo+1é').key, 'foo e');
  assert.equal(normaliseChannelName('я+1я').key, 'я я');
  assert.equal(normaliseChannelName('яplus1я').key, 'я я');
  assert.equal(normaliseChannelName('яhdя').loose, 'я я');
  const ch = (id: string, ...names: string[]) => ({ id, names: names.map((text) => ({ text })), icons: [], urls: [] });
  const local = ['5', '1234', '2345', '1.234', '1.2', '2'].map((number, i) => ({ id: `L${i}`, name: `Q${i}`, number }));
  for (const name of ['ch 5', '5 x', '5x', 'x5', '12345', '1.2345', '5.', '.5', '2345x', 'x2345', '1.234x']) assert.equal(mapChannels([ch('g', 'Zed', name)], local)[0]!.how, 'none', name);
  assert.equal(mapChannels([ch('g', 'Zed', '1.234')], local)[0]!.local, 'L3');
  assert.equal(mapChannels([ch('g', ' 1234 ')], local)[0]!.local, 'L1');
  assert.deepEqual(mapChannels([ch('g', 'Zed', '9'), ch('h', 'Zed', '9')], [{ id: 'A', name: 'x', number: '9' }]).map((m) => m.local), ['A', undefined]);
});

test('more: a replacement with its own stop, and what a plan makes of ties, adjacency and tuners', () => {
  const g = new Guide();
  g.add([prog('a', 0, 'Old', { stop: T0 + 2 * H })], 1);
  g.add([prog('a', 0, 'New', { stop: T0 + 3 * H })], 2);
  const a = g.between('a', 0, Infinity)[0]!;
  assert.deepEqual([a.title[0]!.text, a.stop, a.end], ['New', T0 + 3 * H, T0 + 3 * H]);
  const rules = (n: number): RecordingRule[] => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, title: { is: 'Show' } }));
  const one1 = new Guide();
  one1.add([T('a', 0, 'Show')]);
  for (const n of [3, 4, 5, 8]) assert.deepEqual(plan(rules(n), one1, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['r0'], String(n));
  const mixed = [...rules(5).slice(0, 3), { id: 'late', title: { is: 'Show' }, priority: 1 }, ...rules(5).slice(3).map((r) => ({ ...r, id: `${r.id}b` }))];
  assert.deepEqual(plan(mixed, one1, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['late']);
  const ep = [{ system: 'onscreen', value: 'S01E01' }];
  const far = new Guide();
  far.add([T('a', 5, 'Show', { episodeNums: ep }), T('b', 0, 'Show', { episodeNums: ep }), T('c', 9, 'Show', { episodeNums: ep })]);
  const first = plan([{ id: 's', title: { is: 'Show' } }], far, { now: T0 - H, tuners: 1 });
  assert.deepEqual(first.scheduled.map((r) => r.programme.channel), ['b']);
  assert.deepEqual(first.skipped.map((s) => s.programme.channel), ['a', 'c']);
  const adj = new Guide();
  adj.add([T('a', 0, 'Early', { stop: T0 + H }), T('b', 1, 'Late', { stop: T0 + 2 * H })]);
  const hi = (id: string, t: string, priority: number): RecordingRule => ({ id, title: { is: t }, priority });
  assert.deepEqual(plan([hi('e', 'Early', 1), hi('l', 'Late', 9)], adj, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['e', 'l'], 'later one taken first: the earlier ends as it starts');
  assert.deepEqual(plan([hi('e', 'Early', 9), hi('l', 'Late', 1)], adj, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['e', 'l']);
  const sparse = new Guide();
  sparse.add([T('a', 0, 'A', { stop: T0 + H }), T('b', 5, 'B', { stop: T0 + 6 * H }), T('c', 0, 'C', { stop: T0 + 10 * H })]);
  const hiA = (id: string, ch: string, priority: number): RecordingRule => ({ id, channels: [ch], priority, keep: 'all' });
  assert.deepEqual(plan([hiA('a', 'a', 9), hiA('b', 'b', 8), hiA('c', 'c', 1)], sparse, { now: T0 - H, tuners: 2 }).scheduled.map((r) => r.rule), ['a', 'c', 'b'], 'two tuners are enough: never more than two at once');
  const touching = new Guide();
  touching.add([T('a', 0, 'A', { stop: T0 + 5 * H }), T('b', 5, 'B', { stop: T0 + 10 * H }), T('c', 0, 'C', { stop: T0 + 10 * H })]);
  assert.deepEqual(plan([hiA('a', 'a', 9), hiA('b', 'b', 8), hiA('c', 'c', 1)], touching, { now: T0 - H, tuners: 2 }).scheduled.map((r) => r.rule), ['a', 'c', 'b'], 'one ends exactly as another starts');
});

test('more: glob edges: trimmed punctuation, a space is not nothing, the long s', () => {
  assert.ok(globMatch('abc!', 'abc'));
  assert.ok(globMatch('!abc', 'abc'));
  assert.ok(globMatch('abc', 'abc!'));
  assert.ok(globMatch('abc', '  abc  '));
  assert.ok(!globMatch('a b', 'ab'));
  assert.ok(!globMatch('ab', 'a b'));
  assert.ok(globMatch('stra?e', 'Straße'));
  assert.ok(globMatch('?', 'x'));
  assert.ok(!globMatch('?', ''));
});

test('more: several icons and urls in one channel are written side by side', () => {
  const xml = toXmltv({ channels: [{ id: 'a', names: [{ text: 'A' }, { text: 'B' }], icons: ['i1', 'i2'], urls: ['u1', 'u2'] }], programmes: [] });
  assert.ok(xml.includes('<channel id="a"><display-name>A</display-name><display-name>B</display-name><icon src="i1"/><icon src="i2"/><url>u1</url><url>u2</url></channel>'));
  assert.deepEqual(parseXmltv(xml).channels[0], { id: 'a', names: [{ text: 'A' }, { text: 'B' }], icons: ['i1', 'i2'], urls: ['u1', 'u2'] });
});

test('more: among many rules of one priority the first listed always wins', () => {
  const g = new Guide();
  g.add([T('a', 0, 'Show')]);
  for (const n of [70, 130, 300]) {
    const rules: RecordingRule[] = Array.from({ length: n }, (_, i) => ({ id: `r${i}`, title: { is: 'Show' }, priority: i % 2 }));
    assert.deepEqual(plan(rules, g, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['r1'], String(n));
    const flat: RecordingRule[] = rules.map((r) => ({ id: r.id, title: { is: 'Show' } }));
    assert.deepEqual(plan(flat, g, { now: T0 - H, tuners: 1 }).scheduled.map((r) => r.rule), ['r0'], String(n));
  }
});
