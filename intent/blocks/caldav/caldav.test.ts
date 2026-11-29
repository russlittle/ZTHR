import assert from 'node:assert/strict';
import { test } from 'node:test';
import { child, children, parseXml } from '../dav/index.ts';
import { CALDAV, CalDav, CS } from './index.ts';
import type { Reply } from './index.ts';

const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"';
const HOME = '/calendars/ana/';
const CAL = `${HOME}work/`;
const INBOX = `${HOME}inbox/`;

const ics = (uid: string, lines: string[] = [], o: { method?: string; kind?: string; version?: string } = {}) => ['BEGIN:VCALENDAR', `VERSION:${o.version ?? '2.0'}`, 'PRODID:-//test//EN', ...(o.method ? [`METHOD:${o.method}`] : []), `BEGIN:${o.kind ?? 'VEVENT'}`, `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, `END:${o.kind ?? 'VEVENT'}`, 'END:VCALENDAR', ''].join('\r\n');
const ev = (uid: string, start: string, end: string, more: string[] = []) => ics(uid, [`DTSTART:${start}`, `DTEND:${end}`, ...more]);

const setup = (o: ConstructorParameters<typeof CalDav>[0] = {}) => {
  const dav = new CalDav({ now: () => 1_800_000_000_000, ...o });
  dav.create(CAL, { displayName: 'Work' });
  const req = (method: string, path: string, body = '', headers: Record<string, string> = {}): Reply => dav.handle({ method, path, headers, body });
  const put = (name: string, text: string) => req('PUT', `${CAL}${name}`, text, { 'content-type': 'text/calendar; charset=utf-8' });
  return { dav, req, put };
};

const responses = (r: Reply) => children(parseXml(r.body), 'DAV:', 'response').map((x) => ({ href: child(x, 'DAV:', 'href')!.text, status: child(x, 'DAV:', 'status')?.text, el: x }));
const hrefs = (r: Reply) => responses(r).map((x) => x.href.replace(CAL, ''));
const query = (filter: string, prop = '<d:getetag/>') => `<c:calendar-query ${NS}><d:prop>${prop}</d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter></c:calendar-query>`;
const range = (a: string, b: string) => `<c:time-range start="${a}" end="${b}"/>`;

test('OPTIONS advertises calendar access and MKCALENDAR creates a calendar from its body', () => {
  const { req, dav } = setup();
  const o = req('OPTIONS', CAL);
  assert.match(o.headers.dav!, /calendar-access/);
  assert.match(o.headers.allow!, /MKCALENDAR/);
  const body = `<c:mkcalendar ${NS}><d:set><d:prop><d:displayname>Home</d:displayname><c:calendar-description>Family things</c:calendar-description><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`;
  assert.equal(req('MKCALENDAR', `${HOME}home/`, body).status, 201);
  const c = dav.collection(`${HOME}home/`);
  assert.deepEqual([c.displayName, c.description, c.components], ['Home', 'Family things', ['VEVENT']]);
  assert.equal(req('MKCALENDAR', `${HOME}home/`).status, 405, 'it exists already');
  assert.equal(req('MKCALENDAR', `${HOME}bad/`, `<c:mkcalendar ${NS}><d:set><d:prop><c:supported-calendar-component-set><c:comp name="VNOPE"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`).status, 403);
  assert.equal(req('MKCALENDAR', '/elsewhere/x/').status, 404);
  assert.equal(req('MKCALENDAR', '/calendars/../etc/').status, 404);
});

test('PROPFIND on a calendar lists its type, name, ctag, sync token and supported components', () => {
  const { req, put } = setup();
  const body = `<d:propfind ${NS}><d:prop><d:resourcetype/><d:displayname/><cs:getctag/><d:sync-token/><c:supported-calendar-component-set/><d:nonsense/></d:prop></d:propfind>`;
  const r = req('PROPFIND', CAL, body, { depth: '0' });
  assert.equal(r.status, 207);
  const x = responses(r)[0]!.el;
  const ok = children(x, 'DAV:', 'propstat')[0]!;
  const p = child(ok, 'DAV:', 'prop')!;
  assert.deepEqual(children(child(p, 'DAV:', 'resourcetype')!, CALDAV, 'calendar').length, 1);
  assert.equal(child(p, 'DAV:', 'displayname')!.text, 'Work');
  assert.equal(child(p, CS, 'getctag')!.text, `${CAL}@0`);
  assert.equal(child(p, 'DAV:', 'sync-token')!.text, 'urn:caldav-sync:0');
  assert.deepEqual(children(child(p, CALDAV, 'supported-calendar-component-set')!, CALDAV, 'comp').map((c) => c.attrs.name), ['VEVENT', 'VTODO']);
  assert.equal(child(children(x, 'DAV:', 'propstat')[1]!, 'DAV:', 'status')!.text, 'HTTP/1.1 404 Not Found');
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  const d1 = req('PROPFIND', CAL, `<d:propfind ${NS}><d:prop><d:getetag/><d:getcontenttype/></d:prop></d:propfind>`, { depth: '1' });
  assert.deepEqual(hrefs(d1), [CAL.replace(CAL, ''), 'a.ics']);
  assert.match(child(child(children(responses(d1)[1]!.el, 'DAV:', 'propstat')[0]!, 'DAV:', 'prop')!, 'DAV:', 'getcontenttype')!.text, /component=VEVENT/);
  assert.equal(req('PROPFIND', CAL, '', { depth: 'infinity' }).status, 403);
  assert.equal(req('PROPFIND', `${HOME}nowhere/`).status, 404);
});

test('PUT creates then replaces, honours If-None-Match and If-Match, and GET returns the same text', () => {
  const { req, put } = setup();
  const text = ev('u1', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:One']);
  const a = put('u1.ics', text);
  assert.equal(a.status, 201);
  assert.match(a.headers.etag!, /^"[0-9a-f]{16}"$/);
  const g = req('GET', `${CAL}u1.ics`);
  assert.deepEqual([g.status, g.body, g.headers.etag], [200, text, a.headers.etag]);
  assert.equal(req('HEAD', `${CAL}u1.ics`).body, '');
  assert.equal(req('PUT', `${CAL}u1.ics`, text, { 'content-type': 'text/calendar', 'if-none-match': '*' }).status, 412);
  assert.equal(req('PUT', `${CAL}u1.ics`, text, { 'content-type': 'text/calendar', 'if-match': '"stale"' }).status, 412);
  const text2 = ev('u1', '20260601T100000Z', '20260601T120000Z', ['SUMMARY:Two']);
  const b = req('PUT', `${CAL}u1.ics`, text2, { 'content-type': 'text/calendar', 'if-match': a.headers.etag! });
  assert.equal(b.status, 204);
  assert.notEqual(b.headers.etag, a.headers.etag);
  assert.equal(req('PUT', `${CAL}new.ics`, text, { 'content-type': 'text/calendar', 'if-match': '*' }).status, 412, 'If-Match on something that does not exist');
  assert.equal(req('PUT', `${CAL}x.ics`, text, { 'content-type': 'text/plain' }).status, 415);
});

const precondition = (r: Reply) => { const e = parseXml(r.body); return { status: r.status, name: e.children[0]!.name, href: child(e.children[0]!, 'DAV:', 'href')?.text }; };

test('writes are refused with the RFC 4791 precondition that failed', () => {
  const { put, dav } = setup({ maxResourceBytes: 600 });
  dav.create(`${HOME}events-only/`, { components: ['VEVENT'] });
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  assert.deepEqual(precondition(put('b.ics', ev('a', '20260602T100000Z', '20260602T110000Z'))), { status: 403, name: 'no-uid-conflict', href: `${CAL}a.ics` });
  assert.equal(precondition(put('c.ics', 'this is not a calendar')).name, 'supported-calendar-data');
  assert.equal(precondition(put('c.ics', ev('c', '20260601T100000Z', '20260601T110000Z').replace('VERSION:2.0', 'VERSION:1.0'))).name, 'supported-calendar-data');
  assert.equal(precondition(put('d.ics', ics('d', ['DTSTART:20260601T100000Z'], { method: 'REQUEST' }))).name, 'valid-calendar-object-resource');
  const mixed = ics('m', ['DTSTART:20260601T100000Z']).replace('END:VCALENDAR', 'BEGIN:VEVENT\r\nUID:other\r\nDTSTART:20260601T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR');
  assert.match(precondition(put('m.ics', mixed)).name, /valid-calendar-object-resource/);
  const noUid = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nDTSTART:20260601T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  assert.equal(precondition(put('n.ics', noUid)).name, 'valid-calendar-object-resource');
  assert.equal(precondition(put('big.ics', ev('big', '20260601T100000Z', '20260601T110000Z', [`DESCRIPTION:${'x'.repeat(700)}`]))).name, 'max-resource-size');
});

test('a todo is refused in an events-only calendar, and names that could escape or confuse are refused', () => {
  const { req, dav } = setup();
  dav.create(`${HOME}events-only/`, { components: ['VEVENT'] });
  const todo = ics('t', ['DUE:20260601T100000Z'], { kind: 'VTODO' });
  const r = req('PUT', `${HOME}events-only/t.ics`, todo, { 'content-type': 'text/calendar' });
  assert.equal(precondition(r).name, 'supported-calendar-component');
  for (const name of ['..%2f..%2fx.ics', 'a b.ics', 'noext', '.ics', 'x.ics.exe', `${'a'.repeat(250)}.ics`]) {
    const res = req('PUT', `${CAL}${name}`, ev('z', '20260601T100000Z', '20260601T110000Z'), { 'content-type': 'text/calendar' });
    assert.equal(res.status, 403, name);
  }
});

test('calendar-query time ranges find recurring events by their instances, not just their first date', () => {
  const { req, put } = setup();
  put('daily.ics', ev('daily', '20260601T100000Z', '20260601T110000Z', ['RRULE:FREQ=DAILY;COUNT=5', 'SUMMARY:Standup']));
  put('once.ics', ev('once', '20260610T090000Z', '20260610T100000Z', ['SUMMARY:Review']));
  const q = (a: string, b: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${range(a, b)}</c:comp-filter>`)));
  assert.deepEqual(q('20260603T000000Z', '20260604T000000Z'), ['daily.ics'], 'the third day of a daily series');
  assert.deepEqual(q('20260606T000000Z', '20260609T000000Z'), [], 'after the last occurrence');
  assert.deepEqual(q('20260601T000000Z', '20260611T000000Z'), ['daily.ics', 'once.ics']);
  assert.deepEqual(q('20260610T095900Z', '20260610T100100Z'), ['once.ics'], 'an event under way overlaps');
  assert.deepEqual(q('20260610T100000Z', '20260610T110000Z'), [], 'ends exactly at the start of the range');
  assert.equal(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT"><c:time-range start="2026-06-01" end="x"/></c:comp-filter>`)).status, 400);
  assert.equal(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${range('20260602T000000Z', '20260601T000000Z')}</c:comp-filter>`)).status, 400);
});

test('prop-filter text matches use the right collation, can be negated, and is-not-defined works', () => {
  const { req, put } = setup();
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:Quarterly Planning', 'LOCATION:Room 4', 'CATEGORIES:work,planning']));
  put('b.ics', ev('b', '20260602T100000Z', '20260602T110000Z', ['SUMMARY:Lunch']));
  const q = (inner: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${inner}</c:comp-filter>`)));
  assert.deepEqual(q('<c:prop-filter name="SUMMARY"><c:text-match>planning</c:text-match></c:prop-filter>'), ['a.ics'], 'case-insensitive by default');
  assert.deepEqual(q('<c:prop-filter name="SUMMARY"><c:text-match collation="i;octet">planning</c:text-match></c:prop-filter>'), []);
  assert.deepEqual(q('<c:prop-filter name="SUMMARY"><c:text-match collation="i;octet">Planning</c:text-match></c:prop-filter>'), ['a.ics']);
  assert.deepEqual(q('<c:prop-filter name="SUMMARY"><c:text-match negate-condition="yes">planning</c:text-match></c:prop-filter>'), ['b.ics']);
  assert.deepEqual(q('<c:prop-filter name="LOCATION"><c:is-not-defined/></c:prop-filter>'), ['b.ics']);
  assert.deepEqual(q('<c:prop-filter name="LOCATION"/>'), ['a.ics']);
  assert.deepEqual(q('<c:prop-filter name="CATEGORIES"><c:text-match>PLAN</c:text-match></c:prop-filter><c:prop-filter name="SUMMARY"><c:text-match>quarter</c:text-match></c:prop-filter>'), ['a.ics'], 'every filter must hold');
  const bad = req('REPORT', CAL, query('<c:comp-filter name="VEVENT"><c:prop-filter name="SUMMARY"><c:text-match collation="i;unicode-casemap">x</c:text-match></c:prop-filter></c:comp-filter>'));
  assert.deepEqual(precondition(bad), { status: 403, name: 'supported-collation', href: undefined });
  assert.equal(req('REPORT', CAL, `<c:calendar-query ${NS}><d:prop><d:getetag/></d:prop></c:calendar-query>`).status, 400);
  assert.equal(req('REPORT', CAL, `<c:calendar-query ${NS}><c:filter><c:comp-filter name="VEVENT"/></c:filter></c:calendar-query>`).status, 400);
});

test('param-filter and alarm time ranges', () => {
  const { req, put } = setup();
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z', ['ATTENDEE;PARTSTAT=ACCEPTED:mailto:bo@example.com', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:x', 'END:VALARM']));
  put('b.ics', ev('b', '20260601T100000Z', '20260601T110000Z', ['ATTENDEE;PARTSTAT=DECLINED:mailto:bo@example.com']));
  const q = (inner: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${inner}</c:comp-filter>`)));
  assert.deepEqual(q('<c:prop-filter name="ATTENDEE"><c:param-filter name="PARTSTAT"><c:text-match>declined</c:text-match></c:param-filter></c:prop-filter>'), ['b.ics']);
  assert.deepEqual(q('<c:prop-filter name="ATTENDEE"><c:param-filter name="ROLE"><c:is-not-defined/></c:param-filter></c:prop-filter>'), ['a.ics', 'b.ics']);
  assert.deepEqual(q(`<c:comp-filter name="VALARM">${range('20260601T094000Z', '20260601T095000Z')}</c:comp-filter>`), ['a.ics'], 'the alarm fires at 09:45');
  assert.deepEqual(q(`<c:comp-filter name="VALARM">${range('20260601T100000Z', '20260601T110000Z')}</c:comp-filter>`), []);
  assert.deepEqual(q('<c:comp-filter name="VALARM"><c:is-not-defined/></c:comp-filter>'), ['b.ics']);
});

test('todos are matched by their due date', () => {
  const { req, put } = setup();
  put('t.ics', ics('t', ['DUE:20260605T170000Z', 'SUMMARY:File'], { kind: 'VTODO' }));
  const q = (a: string, b: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VTODO">${range(a, b)}</c:comp-filter>`)));
  assert.deepEqual(q('20260605T000000Z', '20260606T000000Z'), ['t.ics']);
  assert.deepEqual(q('20260606T000000Z', '20260607T000000Z'), []);
});

test('calendar-multiget returns the data asked for and a 404 for a missing resource', () => {
  const { req, put } = setup();
  const text = ev('a', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:Hello']);
  put('a.ics', text);
  const body = `<c:calendar-multiget ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop><d:href>${CAL}a.ics</d:href><d:href>${CAL}gone.ics</d:href><d:href>${CAL}../a.ics</d:href></c:calendar-multiget>`;
  const r = responses(req('REPORT', CAL, body));
  assert.equal(r.length, 3);
  const data = child(child(children(r[0]!.el, 'DAV:', 'propstat')[0]!, 'DAV:', 'prop')!, CALDAV, 'calendar-data')!.text;
  assert.equal(data, text);
  assert.deepEqual([r[1]!.status, r[2]!.status], ['HTTP/1.1 404 Not Found', 'HTTP/1.1 404 Not Found']);
});

test('calendar-data can expand a recurring event into single instances within a range', () => {
  const { req, put } = setup();
  put('w.ics', ev('w', '20260601T100000Z', '20260601T110000Z', ['RRULE:FREQ=WEEKLY;COUNT=6', 'SUMMARY:Weekly']));
  const body = `<c:calendar-multiget ${NS}><d:prop><c:calendar-data><c:expand start="20260608T000000Z" end="20260623T000000Z"/></c:calendar-data></d:prop><d:href>${CAL}w.ics</d:href></c:calendar-multiget>`;
  const text = child(child(children(responses(req('REPORT', CAL, body))[0]!.el, 'DAV:', 'propstat')[0]!, 'DAV:', 'prop')!, CALDAV, 'calendar-data')!.text;
  assert.deepEqual([...text.matchAll(/RECURRENCE-ID:(\S+)/g)].map((m) => m[1]), ['20260608T100000Z', '20260615T100000Z', '20260622T100000Z']);
  assert.deepEqual([...text.matchAll(/DTSTART:(\S+)/g)].map((m) => m[1]), ['20260608T100000Z', '20260615T100000Z', '20260622T100000Z']);
  assert.doesNotMatch(text, /RRULE/);
});

test('free-busy merges overlapping events, keeps tentative apart, and ignores transparent and cancelled ones', () => {
  const { req, put } = setup();
  put('1.ics', ev('1', '20260601T090000Z', '20260601T103000Z'));
  put('2.ics', ev('2', '20260601T100000Z', '20260601T113000Z'));
  put('3.ics', ev('3', '20260601T140000Z', '20260601T150000Z', ['STATUS:TENTATIVE']));
  put('4.ics', ev('4', '20260601T120000Z', '20260601T130000Z', ['TRANSP:TRANSPARENT']));
  put('5.ics', ev('5', '20260601T160000Z', '20260601T170000Z', ['STATUS:CANCELLED']));
  put('6.ics', ev('6', '20260601T073000Z', '20260601T093000Z'));
  put('7.ics', ev('7', '20260602T090000Z', '20260602T100000Z', ['RRULE:FREQ=DAILY;COUNT=2']));
  const r = req('REPORT', CAL, `<c:free-busy-query ${NS}>${range('20260601T080000Z', '20260601T180000Z')}</c:free-busy-query>`);
  assert.equal(r.status, 200);
  assert.match(r.body, /FREEBUSY;FBTYPE=BUSY:20260601T080000Z\/20260601T113000Z\r\n/, 'clipped to the range start and merged');
  assert.match(r.body, /FREEBUSY;FBTYPE=BUSY-TENTATIVE:20260601T140000Z\/20260601T150000Z\r\n/);
  assert.doesNotMatch(r.body, /T120000Z|T160000Z|20260602/);
  assert.match(r.body, /DTSTART:20260601T080000Z/);
  assert.equal(req('REPORT', CAL, `<c:free-busy-query ${NS}/>`).status, 400);
});

test('sync-collection lists everything first, then only what changed, with deletions as 404s', () => {
  const { req, put } = setup();
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  put('b.ics', ev('b', '20260602T100000Z', '20260602T110000Z'));
  const sync = (token: string) => req('REPORT', CAL, `<d:sync-collection ${NS}><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`);
  const first = sync('');
  assert.deepEqual(hrefs(first), ['a.ics', 'b.ics']);
  const token = child(parseXml(first.body), 'DAV:', 'sync-token')!.text;
  assert.equal(token, 'urn:caldav-sync:2');
  assert.deepEqual(hrefs(sync(token)), [], 'nothing changed');
  put('b.ics', ev('b', '20260602T100000Z', '20260602T120000Z'));
  put('c.ics', ev('c', '20260603T100000Z', '20260603T110000Z'));
  req('DELETE', `${CAL}a.ics`);
  const next = sync(token);
  assert.deepEqual(responses(next).map((r) => [r.href.replace(CAL, ''), r.status ?? 'present']), [['a.ics', 'HTTP/1.1 404 Not Found'], ['b.ics', 'present'], ['c.ics', 'present']]);
  assert.equal(child(parseXml(next.body), 'DAV:', 'sync-token')!.text, 'urn:caldav-sync:5');
  assert.deepEqual(precondition(sync('urn:caldav-sync:99')), { status: 403, name: 'valid-sync-token', href: undefined });
  assert.equal(precondition(sync('http://evil.example/token')).name, 'valid-sync-token');
  const lim = req('REPORT', CAL, `<d:sync-collection ${NS}><d:sync-token/><d:limit><d:nresults>1</d:nresults></d:limit><d:prop><d:getetag/></d:prop></d:sync-collection>`);
  assert.equal(lim.status, 507);
});

test('a sync token older than the change log is refused, and the ctag moves with every change', () => {
  const { req, put, dav } = setup({ logSize: 2 });
  const c = dav.collection(CAL);
  const t0 = dav.ctag(c);
  for (const n of ['a', 'b', 'c', 'd']) put(`${n}.ics`, ev(n, '20260601T100000Z', '20260601T110000Z'));
  assert.notEqual(dav.ctag(c), t0);
  const body = (t: string) => `<d:sync-collection ${NS}><d:sync-token>${t}</d:sync-token><d:prop><d:getetag/></d:prop></d:sync-collection>`;
  assert.equal(req('REPORT', CAL, body('urn:caldav-sync:1')).status, 403, 'position 1 has been forgotten');
  assert.equal(req('REPORT', CAL, body('urn:caldav-sync:2')).status, 207, 'position 2 is the oldest still known');
  assert.equal(req('REPORT', CAL, body('urn:caldav-sync:3')).status, 207);
});

const request = (uid: string, seq: number, extra: string[] = []) => ics(uid, ['DTSTART:20260701T100000Z', 'DTEND:20260701T110000Z', 'SUMMARY:Planning', `SEQUENCE:${seq}`, 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ana@example.com', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bo@example.com', ...extra], { method: 'REQUEST' });

test('the scheduling inbox takes requests for its owner, refuses repeats and strangers, and applies them to the calendar', () => {
  const { dav, req } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  const post = (text: string, who = 'ana@example.com') => req('POST', INBOX, text, { 'x-schedule-recipient': who, 'content-type': 'text/calendar' });
  assert.equal(post(request('m1', 0)).status, 201);
  assert.equal(precondition(post(request('m1', 0))).name, 'valid-scheduling-message', 'delivered twice');
  assert.equal(precondition(post(request('m1', 0), 'cy@example.com')).name, 'valid-scheduling-message', 'cy is not an attendee');
  assert.equal(precondition(post(ics('p', ['DTSTART:20260701T100000Z'], { method: 'PUBLISH' }))).name, 'valid-scheduling-message');
  assert.equal(req('POST', INBOX, request('m2', 0)).status, 400, 'the recipient must be named');
  assert.equal(req('POST', CAL, request('m3', 0), { 'x-schedule-recipient': 'ana@example.com' }).status, 403, 'only an inbox takes messages');
  assert.equal(req('PUT', `${CAL}../x.ics`, 'x', { 'content-type': 'text/calendar' }).status, 404);
  assert.deepEqual(dav.processInbox(INBOX, CAL).map((d) => d.did), ['created']);
  assert.equal(dav.collection(CAL).resources.size, 1);
});

test('processing the inbox creates, updates, cancels and records replies, and ignores out-of-date requests', () => {
  const { dav } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  const run = (text: string, who: string) => { dav.deliver(INBOX, who, text); return dav.processInbox(INBOX, CAL).map((d) => d.did); };
  assert.deepEqual(run(request('m1', 1), 'ana@example.com'), ['created']);
  const stored = () => dav.get(`${CAL}m1.ics`).ics;
  assert.doesNotMatch(stored(), /METHOD/, 'a stored object has no METHOD');
  assert.match(stored(), /SUMMARY:Planning/);
  assert.deepEqual(run(request('m1', 2).replace('SUMMARY:Planning', 'SUMMARY:Planning (moved)'), 'ana@example.com'), ['updated']);
  assert.match(stored(), /SUMMARY:Planning \(moved\)/);
  assert.equal(dav.collection(INBOX).resources.size, 0, 'processed messages leave the inbox');
  const old = request('m1', 1).replace('SUMMARY:Planning', 'SUMMARY:Old');
  assert.throws(() => dav.deliver(INBOX, 'ana@example.com', old), /equal or newer/, 'an older sequence than one delivered is refused');
  assert.throws(() => dav.deliver(INBOX, 'ana@example.com', request('m1', 2)), /equal or newer/, 'the same sequence again is a repeat');
  const other = dav.create(`${HOME}inbox2/`, { kind: 'inbox', components: ['VEVENT'] });
  dav.deliver(other.path, 'ana@example.com', old);
  assert.deepEqual(dav.processInbox(other.path, CAL).map((d) => d.did), ['ignored: sequence 1 is not newer than 2'], 'a stale request that reaches another inbox is not applied');
  assert.match(stored(), /SUMMARY:Planning \(moved\)/);
  const cancel = ics('m1', ['DTSTART:20260701T100000Z', 'SEQUENCE:5', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'CANCEL' });
  assert.deepEqual(run(cancel, 'ana@example.com'), ['cancelled']);
  assert.match(stored(), /STATUS:CANCELLED/);
  assert.match(stored(), /SEQUENCE:5/);
});

test('a reply sets the attendee\'s answer on the organiser\'s copy, and only for a real attendee', () => {
  const { dav } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  dav.put(`${CAL}m9.ics`, request('m9', 0).replace('METHOD:REQUEST\r\n', ''));
  const reply = (who: string, st: string) => ics('m9', ['DTSTART:20260701T100000Z', 'SEQUENCE:0', 'ORGANIZER:mailto:boss@example.com', `ATTENDEE;PARTSTAT=${st}:mailto:${who}`], { method: 'REPLY' });
  dav.deliver(INBOX, 'boss@example.com', reply('bo@example.com', 'ACCEPTED'));
  assert.deepEqual(dav.processInbox(INBOX, CAL).map((d) => d.did), ['bo@example.com is now ACCEPTED']);
  const text = dav.get(`${CAL}m9.ics`).ics;
  assert.match(text, /ATTENDEE;PARTSTAT=ACCEPTED:mailto:bo@example\.com/);
  assert.match(text, /ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ana@example\.com/, 'others are untouched');
  dav.deliver(INBOX, 'boss@example.com', reply('stranger@example.com', 'ACCEPTED'));
  assert.deepEqual(dav.processInbox(INBOX, CAL).map((d) => d.did), ['ignored: not an attendee']);
  assert.throws(() => dav.deliver(INBOX, 'ana@example.com', reply('bo@example.com', 'DECLINED')), /not addressed to ana/, 'a reply goes to the organiser only');
});

test('PROPPATCH changes only the name and description; DELETE needs a matching ETag when one is given', () => {
  const { req, put, dav } = setup();
  const patch = (inner: string) => req('PROPPATCH', CAL, `<d:propertyupdate ${NS}>${inner}</d:propertyupdate>`);
  assert.equal(patch('<d:set><d:prop><d:displayname>Renamed</d:displayname><c:calendar-description>Words</c:calendar-description></d:prop></d:set>').status, 207);
  assert.deepEqual([dav.collection(CAL).displayName, dav.collection(CAL).description], ['Renamed', 'Words']);
  assert.equal(patch('<d:remove><d:prop><c:calendar-description/></d:prop></d:remove>').status, 207);
  assert.equal(dav.collection(CAL).description, undefined);
  assert.equal(precondition(patch('<d:set><d:prop><d:getetag>x</d:getetag></d:prop></d:set>')).name, 'cannot-modify-protected-property');
  const a = put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  assert.equal(req('DELETE', `${CAL}a.ics`, '', { 'if-match': '"nope"' }).status, 412);
  assert.equal(req('DELETE', `${CAL}a.ics`, '', { 'if-match': a.headers.etag! }).status, 204);
  assert.equal(req('DELETE', `${CAL}a.ics`).status, 404);
});

test('hostile XML and unknown methods and reports get clean refusals', () => {
  const { req } = setup();
  assert.equal(req('REPORT', CAL, '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><c:calendar-query xmlns:c="urn:ietf:params:xml:ns:caldav"/>').status, 400);
  assert.equal(req('REPORT', CAL, `<c:principal-match ${NS}/>`).status, 403);
  assert.equal(req('REPORT', CAL, 'not xml').status, 400);
  assert.equal(req('BREW', CAL).status, 405);
  assert.equal(req('GET', `${CAL}missing.ics`).status, 404);
  assert.equal(req('GET', '/etc/passwd').status, 404);
});

test('a calendar object whose recurrence, zone or length cannot be worked out is refused when written, so it cannot break reports later', () => {
  const { req, put } = setup();
  const bad: [string, string[]][] = [
    ['hourly', ['DTSTART:20260601T100000Z', 'RRULE:FREQ=HOURLY']],
    ['both-count-until', ['DTSTART:20260601T100000Z', 'RRULE:FREQ=DAILY;COUNT=2;UNTIL=20270101T000000Z']],
    ['yearly-monthday', ['DTSTART:20260601T100000Z', 'RRULE:FREQ=YEARLY;BYMONTHDAY=31']],
    ['huge-interval', ['DTSTART:20260601T100000Z', 'RRULE:FREQ=DAILY;INTERVAL=999999999999']],
    ['no-zone', ['DTSTART;TZID=Nowhere/Land:20260601T100000', 'RRULE:FREQ=DAILY']],
    ['backwards', ['DTSTART:20260601T100000Z', 'DTEND:20260601T090000Z']],
  ];
  for (const [n, lines] of bad) assert.equal(precondition(put(`${n}.ics`, ics(n, lines))).name, 'valid-calendar-object-resource', n);
  assert.equal(put('ok.ics', ics('ok', ['DTSTART:20260601T100000Z', 'DTEND:20260601T110000Z', 'RRULE:FREQ=DAILY;COUNT=3'])).status, 201);
  assert.equal(put('todo.ics', ics('todo', ['SUMMARY:No dates at all'], { kind: 'VTODO' })).status, 201, 'an item with no start is not expanded');
  const r = req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${range('20260601T000000Z', '20260701T000000Z')}</c:comp-filter>`));
  assert.deepEqual([r.status, hrefs(r)], [207, ['ok.ics']]);
});

test('a time range with only one end is open on that side, and bounds that do not exist are refused', () => {
  const { req, put } = setup();
  put('daily.ics', ev('daily', '20260601T100000Z', '20260601T110000Z', ['RRULE:FREQ=DAILY']));
  put('once.ics', ev('once', '20260610T090000Z', '20260610T100000Z'));
  const q = (tr: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT">${tr}</c:comp-filter>`)));
  assert.deepEqual(q('<c:time-range start="20260701T000000Z"/>'), ['daily.ics'], 'the series has no end');
  assert.deepEqual(q('<c:time-range end="20260605T000000Z"/>'), ['daily.ics'], 'only the series started that early');
  assert.deepEqual(q('<c:time-range end="20260101T000000Z"/>'), []);
  assert.deepEqual(q('<c:time-range/>'), ['daily.ics', 'once.ics']);
  for (const bad of ['20261301T000000Z', '20260632T000000Z', '20260601T250000Z', '20260601T006100Z', '20260230T000000Z']) {
    assert.equal(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT"><c:time-range start="${bad}"/></c:comp-filter>`)).status, 400, bad);
  }
  assert.equal(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT"><c:time-range start="20260601T000000Z" end="20260601T000000Z"/></c:comp-filter>`)).status, 400, 'empty range');
});

test('free-busy and calendar-data expansion need both ends of their range, so their answers are finite and well formed', () => {
  const { req, put } = setup();
  put('d.ics', ev('d', '20260601T100000Z', '20260601T110000Z', ['RRULE:FREQ=DAILY']));
  for (const tr of ['<c:time-range start="20260601T000000Z"/>', '<c:time-range end="20260601T000000Z"/>', '<c:time-range/>']) {
    assert.equal(req('REPORT', CAL, `<c:free-busy-query ${NS}>${tr}</c:free-busy-query>`).status, 400, tr);
    const expand = req('REPORT', CAL, `<c:calendar-multiget ${NS}><d:prop><c:calendar-data><c:expand ${tr.slice(14, -2)}/></c:calendar-data></d:prop><d:href>${CAL}d.ics</d:href></c:calendar-multiget>`);
    assert.equal(expand.status, 400, `expand ${tr}`);
  }
  const ok = req('REPORT', CAL, `<c:free-busy-query ${NS}>${range('20260601T000000Z', '20260603T000000Z')}</c:free-busy-query>`);
  assert.equal(ok.status, 200);
  assert.match(ok.body, /DTSTART:20260601T000000Z\r\nDTEND:20260603T000000Z\r\n/);
  assert.ok(ok.body.split('\r\n').every((l) => Buffer.byteLength(l) <= 75), 'lines are folded at 75 octets');
  assert.match(ok.body.replace(/\r\n /g, ''), /FREEBUSY;FBTYPE=BUSY:20260601T100000Z\/20260601T110000Z,20260602T100000Z\/20260602T110000Z\r\n/, 'a folded line reads back whole');
});

const propText = (x: ReturnType<typeof responses>[number], status = 0, name = '', ns = 'DAV:') => { const ps = children(x.el, 'DAV:', 'propstat')[status]!; return child(child(ps, 'DAV:', 'prop')!, ns, name); };

test('todos match a range by the RFC 4791 9.9 rules for start, due and completed, edges included or not as the table says', () => {
  const { req, put, dav } = setup();
  const todo = (u: string, lines: string[]) => put(`${u}.ics`, ics(u, lines, { kind: 'VTODO' }));
  todo('both', ['DTSTART:20260602T100000Z', 'DUE:20260602T120000Z']);
  todo('start', ['DTSTART:20260605T100000Z']);
  todo('due', ['DUE:20260608T100000Z']);
  todo('done', ['COMPLETED:20260610T100000Z']);
  todo('none', ['SUMMARY:No dates']);
  const q = (a: string, b: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VTODO">${range(a, b)}</c:comp-filter>`)));
  assert.deepEqual(q('20260602T110000Z', '20260602T113000Z'), ['both.ics', 'none.ics'], 'inside start..due');
  assert.deepEqual(q('20260602T120000Z', '20260603T000000Z'), ['none.ics'], 'a range that begins at the due time is after it');
  assert.deepEqual(q('20260602T113000Z', '20260602T120000Z'), ['both.ics', 'none.ics'], 'a range that ends at the due time still holds it');
  assert.deepEqual(q('20260601T000000Z', '20260602T100000Z'), ['none.ics'], 'a range that ends at the start is before it');
  assert.deepEqual(q('20260602T100000Z', '20260602T100001Z'), ['both.ics', 'none.ics'], 'a range that begins at the start holds it');
  assert.deepEqual(q('20260605T100000Z', '20260605T100001Z'), ['none.ics', 'start.ics']);
  assert.deepEqual(q('20260605T100001Z', '20260606T000000Z'), ['none.ics'], 'start only: after the start is out');
  assert.deepEqual(q('20260604T000000Z', '20260605T100000Z'), ['none.ics'], 'start only: the end of the range is exclusive');
  assert.deepEqual(q('20260607T000000Z', '20260608T100000Z'), ['due.ics', 'none.ics'], 'due only: the range may end at the due time');
  assert.deepEqual(q('20260608T100000Z', '20260609T000000Z'), ['none.ics'], 'due only: the range may not begin at it');
  assert.deepEqual(q('20260609T000000Z', '20260610T100000Z'), ['done.ics', 'none.ics'], 'completed: both ends are inclusive');
  assert.deepEqual(q('20260610T100000Z', '20260611T000000Z'), ['done.ics', 'none.ics']);
  assert.deepEqual(q('20260610T100001Z', '20260611T000000Z'), ['none.ics']);
  assert.equal(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT"><c:comp-filter name="VALARM">${range('20260601T000000Z', '20260602T000000Z')}</c:comp-filter></c:comp-filter>`)).status, 207);
  dav.create(`${HOME}notes/`, { components: ['VJOURNAL'] });
  assert.equal(req('PUT', `${HOME}notes/j.ics`, ics('j', ['DTSTART:20260601T100000Z'], { kind: 'VJOURNAL' }), { 'content-type': 'text/calendar' }).status, 201);
  assert.equal(precondition(req('REPORT', `${HOME}notes/`, query(`<c:comp-filter name="VJOURNAL">${range('20260601T000000Z', '20260602T000000Z')}</c:comp-filter>`))).name, 'supported-filter', 'a range cannot be applied to a journal');
});

test('a prop-filter time range tests the property\'s own date, start inclusive and end exclusive, in its zone or as a date', () => {
  const { req, put } = setup();
  put('z.ics', ev('z', '20260601T100000Z', '20260601T110000Z').replace('DTSTART:20260601T100000Z', 'DTSTART;TZID=Europe/Paris:20260601T120000'));
  put('d.ics', ev('d', '20260602', '20260603').replace('DTSTART:20260602', 'DTSTART;VALUE=DATE:20260602').replace('DTEND:20260603', 'DTEND;VALUE=DATE:20260603'));
  put('s.ics', ev('s', '20260603T100000Z', '20260603T110000Z', ['SUMMARY:text']));
  const q = (name: string, a: string, b: string) => hrefs(req('REPORT', CAL, query(`<c:comp-filter name="VEVENT"><c:prop-filter name="${name}">${range(a, b)}</c:prop-filter></c:comp-filter>`)));
  assert.deepEqual(q('DTSTART', '20260601T100000Z', '20260601T100001Z'), ['z.ics'], 'noon in Paris is 10:00 UTC, and the start is inclusive');
  assert.deepEqual(q('DTSTART', '20260601T000000Z', '20260601T100000Z'), [], 'the end is exclusive');
  assert.deepEqual(q('DTSTART', '20260602T000000Z', '20260602T000001Z'), ['d.ics'], 'a date is midnight UTC');
  assert.deepEqual(q('DTSTART', '20260601T000000Z', '20260604T000000Z'), ['d.ics', 's.ics', 'z.ics']);
  assert.deepEqual(q('SUMMARY', '20260601T000000Z', '20260701T000000Z'), [], 'a property that is not a date never falls in a range');
});

test('PROPFIND on an object and on a collection with no body returns every standard property with the right values', () => {
  const { req, put, dav } = setup();
  const text = ev('a', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:Snowman ☃']);
  const etag = put('a.ics', text).headers.etag!;
  const o = responses(req('PROPFIND', `${CAL}a.ics`, '', { depth: '0' }));
  assert.equal(o.length, 1);
  assert.equal(o[0]!.href, `${CAL}a.ics`);
  assert.equal(o[0]!.status, undefined);
  assert.equal(propText(o[0]!, 0, 'getetag')!.text, etag);
  assert.equal(propText(o[0]!, 0, 'getcontenttype')!.text, 'text/calendar; charset=utf-8; component=VEVENT');
  assert.equal(propText(o[0]!, 0, 'getcontentlength')!.text, String(Buffer.byteLength(text)));
  assert.equal(propText(o[0]!, 0, 'getlastmodified')!.text, 'Fri, 15 Jan 2027 08:00:00 GMT');
  assert.equal(children(propText(o[0]!, 0, 'resourcetype')!, 'DAV:', 'collection').length, 0, 'an object is not a collection');
  assert.equal(children(o[0]!.el, 'DAV:', 'propstat').length, 1);
  assert.equal(propText(o[0]!, 0, 'calendar-data', CALDAV), undefined, 'calendar-data only when asked for');
  const asked = responses(req('PROPFIND', `${CAL}a.ics`, `<d:propfind ${NS}><d:prop><c:calendar-data/><d:getetag/><d:displayname/></d:prop></d:propfind>`));
  assert.equal(propText(asked[0]!, 0, 'calendar-data', CALDAV)!.text, text);
  assert.equal(child(children(asked[0]!.el, 'DAV:', 'propstat')[1]!, 'DAV:', 'status')!.text, 'HTTP/1.1 404 Not Found');
  assert.ok(child(child(children(asked[0]!.el, 'DAV:', 'propstat')[1]!, 'DAV:', 'prop')!, 'DAV:', 'displayname'));
  assert.equal(req('PROPFIND', `${CAL}missing.ics`).status, 404);
  dav.collection(CAL).description = 'Things';
  const c = responses(req('PROPFIND', CAL, ''));
  assert.equal(c.length, 1, 'depth defaults to 0');
  const p = child(children(c[0]!.el, 'DAV:', 'propstat')[0]!, 'DAV:', 'prop')!;
  assert.deepEqual(p.children.map((x) => x.name).sort(), ['calendar-description', 'displayname', 'getctag', 'max-resource-size', 'resourcetype', 'supported-calendar-component-set', 'supported-report-set', 'sync-token']);
  assert.equal(child(p, CALDAV, 'calendar-description')!.text, 'Things');
  assert.equal(child(p, CALDAV, 'max-resource-size')!.text, '1000000');
  const rs = child(p, 'DAV:', 'resourcetype')!;
  assert.deepEqual(rs.children.map((x) => x.name), ['collection', 'calendar']);
  const reports = children(child(p, 'DAV:', 'supported-report-set')!, 'DAV:', 'supported-report').map((r) => { const k = child(r, 'DAV:', 'report')!.children[0]!; return `${k.ns === CALDAV ? 'c' : 'd'}:${k.name}`; });
  assert.deepEqual(reports, ['c:calendar-query', 'c:calendar-multiget', 'c:free-busy-query', 'd:sync-collection']);
  dav.create(INBOX, { kind: 'inbox' });
  const ib = responses(req('PROPFIND', INBOX, `<d:propfind ${NS}><d:prop><d:resourcetype/><c:calendar-description/></d:prop></d:propfind>`))[0]!;
  assert.deepEqual(child(propText(ib, 0, 'resourcetype')!, CALDAV, 'schedule-inbox') !== undefined, true);
  assert.equal(children(propText(ib, 0, 'resourcetype')!, CALDAV, 'calendar').length, 0);
  assert.ok(child(child(children(ib.el, 'DAV:', 'propstat')[1]!, 'DAV:', 'prop')!, CALDAV, 'calendar-description'), 'no description set: reported missing');
  const d1 = req('PROPFIND', CAL, '', { depth: '1' });
  assert.deepEqual(hrefs(d1), ['', 'a.ics'].map((x) => x));
});

test('collection paths: only paths under the base, with no dot-dot, double slash, backslash or control character, are collections', () => {
  const dav = new CalDav({ base: '/cal' });
  assert.equal(dav.create('/cal/ana').path, '/cal/ana/', 'a base without its trailing slash gets one, and so does a path');
  assert.equal(dav.collection('/cal/ana/').displayName, 'ana', 'named for its last path part');
  assert.equal(dav.create('/cal/bo/', { displayName: 'Bo', description: 'D', components: ['VJOURNAL'] }).description, 'D');
  assert.deepEqual(dav.collection('/cal/bo/').components, ['VJOURNAL']);
  assert.deepEqual(dav.collection('/cal/ana/').components, ['VEVENT', 'VTODO']);
  assert.equal(dav.collection('/cal/ana/').kind, 'calendar');
  assert.equal(dav.collection('/cal/ana/').description, undefined);
  assert.throws(() => dav.create('/cal/ana/'), (e: unknown) => (e as { status: number }).status === 405);
  const bad = ['/other/x/', '/cal/../x/', '/cal/a..b/', '/cal//x/', '/cal/x\\y/', '/cal/x\u0000/', '/cal/x\u001f/', `/cal/${'a'.repeat(510)}/`, '/ca/', '/calx/y/'];
  for (const p of bad) assert.throws(() => dav.create(p), (e: unknown) => (e as { status: number }).status === 404, JSON.stringify(p));
  assert.doesNotThrow(() => dav.create(`/cal/${'a'.repeat(500)}/`));
  assert.doesNotThrow(() => dav.create('/cal/x y/'), 'a space is not a control character');
  assert.throws(() => dav.collection('/cal/zzz/'), /no calendar at/);
  const root = new CalDav();
  assert.doesNotThrow(() => root.create('/calendars/a/'));
  assert.throws(() => root.create('/calendar/a/'), (e: unknown) => (e as { status: number }).status === 404, 'the default base is /calendars/');
});

test('object names: letters, digits and . _ @ = + - are allowed up to 200 before .ics; nothing else, in any case of the extension', () => {
  const { put } = setup();
  const t = (u: string) => ev(u, '20260601T100000Z', '20260601T110000Z');
  for (const name of ['a.ics', 'A_b-c.d@e=f+g.ics', `${'a'.repeat(200)}.ics`, '0.ics']) assert.equal(put(name, t(`u-${name.length}-${name[0]}`)).status, 201, name);
  for (const name of ['a/b.ics', 'a b.ics', 'a%2e.ics', 'a.ICS', 'a.ics ', ' a.ics', 'a.ics/', 'a\\b.ics', 'é.ics', 'a:b.ics', 'a*.ics']) {
    const r = put(name, t('x'));
    assert.ok(r.status === 403 || r.status === 404, `${name} -> ${r.status}`);
  }
  assert.equal(put(`${'a'.repeat(201)}.ics`, t('long')).status, 403);
});

test('MKCALENDAR reads names and components from its body, and refuses bodies that are not mkcalendar or name unknown components', () => {
  const { req, dav } = setup();
  const mk = (path: string, inner: string) => req('MKCALENDAR', path, `<c:mkcalendar ${NS}>${inner}</c:mkcalendar>`);
  assert.deepEqual([mk(`${HOME}a/`, '<d:set><d:prop><d:displayname>  Spaced  </d:displayname></d:prop></d:set>').status, dav.collection(`${HOME}a/`).displayName], [201, 'Spaced']);
  assert.equal(req('MKCALENDAR', `${HOME}a2/`).headers.location, `${HOME}a2/`);
  assert.equal(dav.collection(`${HOME}a2/`).displayName, 'a2', 'no body: the name comes from the path');
  assert.deepEqual(dav.collection(`${HOME}a2/`).components, ['VEVENT', 'VTODO']);
  assert.equal(req('MKCALENDAR', `${HOME}a3`).headers.location, `${HOME}a3/`, 'a path without a slash is made a collection path');
  assert.equal(mk(`${HOME}b/`, '<d:set><d:prop><c:supported-calendar-component-set><c:comp name="vtodo"/><c:comp name="VJOURNAL"/></c:supported-calendar-component-set></d:prop></d:set>').status, 201);
  assert.deepEqual(dav.collection(`${HOME}b/`).components, ['VTODO', 'VJOURNAL'], 'names are upper-cased');
  assert.equal(mk(`${HOME}c/`, '<d:set><d:prop><c:supported-calendar-component-set/></d:prop></d:set>').status, 201);
  assert.deepEqual(dav.collection(`${HOME}c/`).components, ['VEVENT', 'VTODO'], 'an empty component set means the default');
  assert.equal(mk(`${HOME}d/`, '<d:set><d:prop><d:displayname/><c:calendar-description/></d:prop></d:set>').status, 201);
  assert.deepEqual([dav.collection(`${HOME}d/`).displayName, dav.collection(`${HOME}d/`).description], ['d', undefined], 'empty values are not kept');
  assert.equal(mk(`${HOME}e/`, '').status, 201, 'an empty mkcalendar element is allowed');
  assert.equal(req('MKCALENDAR', `${HOME}f/`, '   \n ').status, 201, 'a blank body is no body');
  assert.equal(req('MKCALENDAR', `${HOME}g/`, `<d:propfind ${NS}/>`).status, 400);
  assert.equal(req('MKCALENDAR', `${HOME}g/`, `<d:mkcalendar ${NS}/>`).status, 400, 'right name, wrong namespace');
  assert.equal(req('MKCALENDAR', `${HOME}g/`, `<c:mkcalendar ${NS}><d:set><d:prop><c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="x"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`).status, 403);
  assert.throws(() => dav.collection(`${HOME}g/`), /no calendar/, 'a refused request makes nothing');
});

test('GET, HEAD and DELETE answer with headers and statuses; a collection is deleted by its own path; unknown methods list what is allowed', () => {
  const { req, put, dav } = setup();
  const a = put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  const g = req('GET', `${CAL}a.ics`);
  assert.deepEqual([g.headers['content-type'], g.headers.etag], ['text/calendar; charset=utf-8', a.headers.etag]);
  const h = req('head', `${CAL}a.ics`);
  assert.deepEqual([h.status, h.body, h.headers.etag, h.headers['content-type']], [200, '', a.headers.etag, 'text/calendar; charset=utf-8']);
  assert.equal(req('GET', CAL).status, 404, 'a collection is not an object');
  assert.equal(req('GET', `${CAL}none.ics`).status, 404);
  const o = req('options', CAL);
  assert.equal(o.headers.dav, '1, 3, calendar-access, calendar-auto-schedule');
  assert.equal(o.headers.allow, 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, REPORT, MKCALENDAR, POST');
  const m = req('PATCH', CAL);
  assert.deepEqual([m.status, m.headers.allow], [405, o.headers.allow]);
  assert.equal(req('DELETE', `${CAL}a.ics`, '', { 'If-Match': '"nope"' }).status, 412, 'header names are matched as written too');
  assert.equal(req('DELETE', `${CAL}a.ics`, '', { 'if-match': '*' }).status, 204);
  assert.equal(req('DELETE', `${CAL}a.ics`).status, 404);
  assert.equal(req('PUT', `${CAL}b.ics`, ev('b', '20260601T100000Z', '20260601T110000Z'), { 'Content-Type': 'Text/Calendar; charset=utf-8' }).status, 201, 'media type case and parameters do not matter');
  assert.equal(req('PUT', `${CAL}c.ics`, ev('c', '20260601T100000Z', '20260601T110000Z'), {}).status, 415, 'no content type');
  assert.equal(req('PUT', `${CAL}b.ics`, ev('b', '20260601T100000Z', '20260601T120000Z'), { 'content-type': 'text/calendar', 'if-match': '' }).status, 204, 'an empty If-Match is not a condition');
  assert.equal(req('PUT', `${CAL}b.ics`, ev('b', '20260601T100000Z', '20260601T130000Z'), { 'content-type': 'text/calendar', 'if-none-match': '' }).status, 204, 'nor an empty If-None-Match');
  assert.equal(req('DELETE', CAL).status, 204);
  assert.throws(() => dav.collection(CAL), /no calendar/);
  assert.equal(req('DELETE', CAL).status, 404);
});

test('a collection log keeps only logSize changes, sync tokens name positions, and a limit larger than the changes lets all through', () => {
  const { req, put, dav } = setup({ logSize: 3 });
  const c = dav.collection(CAL);
  assert.equal(dav.syncToken(c), 'urn:caldav-sync:0');
  for (const n of ['a', 'b', 'c', 'd', 'e']) put(`${n}.ics`, ev(n, '20260601T100000Z', '20260601T110000Z'));
  assert.deepEqual([c.seq, c.log.length, c.logFloor], [5, 3, 2]);
  assert.equal(dav.ctag(c), `${CAL}@5`);
  assert.equal(dav.syncToken(c), 'urn:caldav-sync:5');
  const sync = (inner: string) => req('REPORT', CAL, `<d:sync-collection ${NS}>${inner}</d:sync-collection>`);
  assert.equal(sync('<d:sync-token>urn:caldav-sync:6</d:sync-token>').status, 403, 'a position in the future');
  assert.equal(sync('<d:sync-token>urn:caldav-sync:1</d:sync-token>').status, 403, 'before the floor');
  assert.equal(sync('<d:sync-token>urn:caldav-sync:2</d:sync-token>').status, 207, 'at the floor');
  assert.equal(sync('<d:sync-token>urn:caldav-sync:5</d:sync-token>').status, 207, 'at the end');
  assert.deepEqual(hrefs(sync('<d:sync-token>urn:caldav-sync:2</d:sync-token>')), ['c.ics', 'd.ics', 'e.ics']);
  assert.equal(sync('<d:sync-token>urn:caldav-sync:x</d:sync-token>').status, 403);
  assert.equal(sync('<d:sync-token>urn:caldav-sync:3 </d:sync-token>').status, 207, 'white space around a token is ignored');
  assert.equal(sync('<d:sync-token>xurn:caldav-sync:3</d:sync-token>').status, 403, 'a token is matched from its start');
  assert.equal(sync('<d:sync-token>urn:caldav-sync:3x</d:sync-token>').status, 403, 'and to its end');
  assert.equal(sync('<d:sync-token>urn:caldav-sync:0</d:sync-token>').status, 207, 'zero lists everything, whatever the floor');
  assert.equal(hrefs(sync('')).length, 5);
  assert.equal(sync('<d:limit><d:nresults>5</d:nresults></d:limit>').status, 207, 'exactly as many as the limit is allowed');
  assert.equal(sync('<d:limit><d:nresults>4</d:nresults></d:limit>').status, 507);
  assert.equal(precondition(sync('<d:limit><d:nresults>4</d:nresults></d:limit>')).name, 'number-of-matches-within-limits');
  const withData = sync('<d:prop><d:getetag/><c:calendar-data/><d:displayname/></d:prop><d:sync-token>urn:caldav-sync:4</d:sync-token>');
  const r = responses(withData);
  assert.deepEqual(r.map((x) => x.href.replace(CAL, '')), ['e.ics']);
  assert.match(propText(r[0]!, 0, 'calendar-data', CALDAV)!.text, /UID:e/);
  assert.equal(children(r[0]!.el, 'DAV:', 'propstat').length, 2, 'what is not known is listed as missing');
  put('a.ics', ev('a', '20260601T100000Z', '20260601T120000Z'));
  req('DELETE', `${CAL}a.ics`);
  put('a.ics', ev('a', '20260601T100000Z', '20260601T130000Z'));
  const again = responses(sync('<d:sync-token>urn:caldav-sync:5</d:sync-token>'));
  assert.deepEqual(again.map((x) => [x.href.replace(CAL, ''), x.status ?? 'present']), [['a.ics', 'present']], 'deleted then written again is present, the last word wins');
});

test('header names are case-insensitive: If-Match, If-None-Match, Depth and X-Schedule-Recipient work as written by any client', () => {
  const { req, put, dav } = setup();
  const text = ev('h', '20260601T100000Z', '20260601T110000Z');
  put('h.ics', text);
  const ct = { 'Content-Type': 'text/calendar' };
  assert.equal(req('PUT', `${CAL}h.ics`, text, { ...ct, 'If-None-Match': '*' }).status, 412);
  assert.equal(req('PUT', `${CAL}h.ics`, text, { ...ct, 'IF-MATCH': '"stale"' }).status, 412);
  assert.equal(req('DELETE', `${CAL}h.ics`, '', { 'If-Match': '"stale"' }).status, 412);
  assert.equal(responses(req('PROPFIND', CAL, '', { Depth: '1' })).length, 2);
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  assert.equal(req('POST', INBOX, request('m1', 0), { 'X-Schedule-Recipient': 'ana@example.com' }).status, 201);
});

test('delivering to an inbox: only requests, cancels and replies, each for the right person, once per sequence, with plain stored names', () => {
  const { dav } = setup();
  const inbox = dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  const status = (f: () => unknown) => { try { f(); return 0; } catch (e) { return (e as { status: number }).status; } };
  const precond = (f: () => unknown) => { try { f(); return ''; } catch (e) { return (e as { precondition?: { name: string } }).precondition?.name ?? (e as Error).message; } };
  assert.equal(status(() => dav.deliver(CAL, 'ana@example.com', request('x', 0))), 403, 'a calendar is not an inbox');
  assert.equal(status(() => dav.deliver(INBOX, 'ana@example.com', 'not a calendar')), 400);
  assert.equal(precond(() => dav.deliver(INBOX, 'ana@example.com', ev('x', '20260701T100000Z', '20260701T110000Z'))), 'valid-scheduling-message', 'no METHOD');
  assert.equal(precond(() => dav.deliver(INBOX, 'ana@example.com', ics('x', ['DTSTART:20260701T100000Z', 'ATTENDEE:mailto:ana@example.com'], { method: 'REFRESH' }))), 'valid-scheduling-message');
  assert.equal(precond(() => dav.deliver(INBOX, 'ana@example.com', ics('x', [], { method: 'REQUEST', kind: 'VTODO' }))), 'valid-scheduling-message', 'only events');
  const noUid = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'DTSTART:20260701T100000Z', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  assert.equal(precond(() => dav.deliver(INBOX, 'ana@example.com', noUid)), 'valid-scheduling-message', 'no UID');
  assert.equal(dav.collection(INBOX).resources.size, 0, 'nothing was kept from the refusals');
  const lower = request('m1', 0).replace('METHOD:REQUEST', 'METHOD:request');
  const { name } = dav.deliver(INBOX, 'ANA@Example.COM', lower);
  assert.match(name, /^request-[0-9a-f]{12}\.ics$/, 'the method in any case, the owner in any case');
  assert.equal(inbox.resources.get(name)!.uid, 'm1#REQUEST#0');
  assert.equal(dav.deliver(INBOX, 'bo@example.com', request('m1', 1)).name.startsWith('request-'), true, 'a newer sequence goes in');
  assert.throws(() => dav.deliver(INBOX, 'bo@example.com', request('m1', 1)), /equal or newer REQUEST for m1/);
  assert.equal(dav.deliver(INBOX, 'bo@example.com', request('m1', 3).replace('mailto:bo@', 'MAILTO:BO@')).name.startsWith('request-'), true, 'mailto and its case are not part of the address');
  assert.equal(inbox.seq, 3);
  assert.equal(inbox.log.at(-1)!.deleted, false);
  const cancel = (seq: number, who = 'ana@example.com') => ics('m1', ['DTSTART:20260701T100000Z', `SEQUENCE:${seq}`, 'ORGANIZER:mailto:boss@example.com', `ATTENDEE:mailto:${who}`], { method: 'CANCEL' });
  assert.match(dav.deliver(INBOX, 'ana@example.com', cancel(0)).name, /^cancel-/, 'a cancel is tracked apart from a request with the same UID');
  assert.throws(() => dav.deliver(INBOX, 'ana@example.com', cancel(0)), /equal or newer CANCEL/);
  assert.throws(() => dav.deliver(INBOX, 'cy@example.com', cancel(1, 'ana@example.com')), /not addressed to cy@example.com/);
  const reply = (who: string, seq: number) => ics('m1', ['DTSTART:20260701T100000Z', `SEQUENCE:${seq}`, 'ORGANIZER:mailto:boss@example.com', `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${who}`], { method: 'REPLY' });
  assert.match(dav.deliver(INBOX, 'Boss@example.com', reply('ana@example.com', 0)).name, /^reply-/);
  assert.match(dav.deliver(INBOX, 'boss@example.com', reply('bo@example.com', 0)).name, /^reply-/, 'another attendee\'s reply at the same sequence is not a repeat');
  assert.throws(() => dav.deliver(INBOX, 'boss@example.com', reply('bo@example.com', 0)), /equal or newer REPLY/);
  assert.match(dav.deliver(INBOX, 'boss@example.com', reply('bo@example.com', 1)).name, /^reply-/);
  const replyWithoutOrganizer = ics('m1', ['DTSTART:20260701T100000Z', 'ATTENDEE:mailto:bo@example.com'], { method: 'REPLY' });
  assert.throws(() => dav.deliver(INBOX, 'boss@example.com', replyWithoutOrganizer), /not addressed to/);
  assert.equal(status(() => dav.deliver(INBOX, 'ana@example.com', request('big', 0) + 'x'.repeat(2_000_000))), 400, 'larger than the limit');
});

test('processing the inbox: a cancel with nothing to cancel, replies for nobody, an update that keeps other parts, and names made safe', () => {
  const { dav } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  const run = (text: string, who: string) => { dav.deliver(INBOX, who, text); return dav.processInbox(INBOX, CAL).map((d) => d.did); };
  const cancel = ics('ghost', ['DTSTART:20260701T100000Z', 'SEQUENCE:2', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'CANCEL' });
  assert.deepEqual(run(cancel, 'ana@example.com'), ['ignored: no such event']);
  assert.equal(dav.collection(CAL).resources.size, 0);
  const reply = ics('ghost', ['DTSTART:20260701T100000Z', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE;PARTSTAT=DECLINED:mailto:bo@example.com'], { method: 'REPLY' });
  assert.deepEqual(run(reply, 'boss@example.com'), ['ignored: no such event']);
  const odd = request('we/ird uid:1', 0);
  assert.deepEqual(run(odd, 'ana@example.com'), ['created']);
  assert.deepEqual([...dav.collection(CAL).resources.keys()], ['we_ird_uid_1.ics'], 'a UID is made into a plain file name');
  assert.equal(dav.get(`${CAL}we_ird_uid_1.ics`).uid, 'we/ird uid:1', 'the UID itself is untouched');
  const long = request(`${'u'.repeat(300)}`, 0);
  assert.deepEqual(run(long, 'ana@example.com'), ['created']);
  assert.ok([...dav.collection(CAL).resources.keys()].every((k) => k.length <= 155));
  const blankish = ics('...', ['DTSTART:20260701T100000Z', 'SEQUENCE:0', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'REQUEST' });
  assert.deepEqual(run(blankish, 'ana@example.com'), ['created']);
  assert.ok(dav.collection(CAL).resources.has('....ics'));
  const withZone = request('z1', 0).replace('BEGIN:VEVENT', 'BEGIN:VTIMEZONE\r\nTZID:X\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0000\r\nTZOFFSETTO:+0000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT');
  assert.deepEqual(run(withZone, 'ana@example.com'), ['created']);
  assert.match(dav.get(`${CAL}z1.ics`).ics, /BEGIN:VTIMEZONE/, 'zone definitions travel with the event');
  const log = dav.collection(INBOX).log;
  assert.equal(log.at(-1)!.deleted, true, 'removing a processed message is a logged deletion');
  const upd = request('z1', 1).replace('SUMMARY:Planning', 'SUMMARY:Planning 2');
  assert.deepEqual(run(upd, 'ana@example.com'), ['updated']);
  assert.match(dav.get(`${CAL}z1.ics`).ics, /SUMMARY:Planning 2/);
  const rep = ics('z1', ['DTSTART:20260701T100000Z', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:bo@example.com'], { method: 'REPLY' });
  assert.deepEqual(run(rep, 'boss@example.com'), ['bo@example.com is now NEEDS-ACTION'], 'a reply with no PARTSTAT is NEEDS-ACTION');
  const multi = ics('z1', ['DTSTART:20260701T100000Z', 'SEQUENCE:1', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE;PARTSTAT=TENTATIVE:MAILTO:Bo@Example.com'], { method: 'REPLY' });
  assert.deepEqual(run(multi, 'boss@example.com'), ['Bo@Example.com is now TENTATIVE'], 'attendees are matched without regard to case');
  assert.match(dav.get(`${CAL}z1.ics`).ics, /PARTSTAT=TENTATIVE:mailto:bo@example\.com/);
});

test('a multiget names objects only in the collection it was sent to, however the address is written', () => {
  const { req, put, dav } = setup();
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:Ana']));
  dav.create('/calendars/bo/work/');
  req('PUT', '/calendars/bo/work/secret.ics', ev('s', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:Bo secret']), { 'content-type': 'text/calendar' });
  const get = (...hs: string[]) => req('REPORT', CAL, `<c:calendar-multiget ${NS}><d:prop><c:calendar-data/></d:prop>${hs.map((h) => `<d:href>${h}</d:href>`).join('')}</c:calendar-multiget>`);
  const r = get('/calendars/bo/work/secret.ics', `${CAL}../bo/work/secret.ics`, `${CAL}%2e%2e/bo/work/secret.ics`, `${CAL}..%2fbo%2fwork%2fsecret.ics`, `${CAL}sub/a.ics`, `${CAL}%2fa.ics`, 'a.ics', `${HOME}a.ics`, `${CAL}a.ics%00`);
  assert.equal(r.status, 207);
  assert.ok(!/Bo secret/.test(r.body));
  assert.deepEqual(responses(r).map((x) => x.status), Array(9).fill('HTTP/1.1 404 Not Found'));
  assert.equal(get('%zz').status, 400, 'an address that does not decode is a bad request');
  const ok = responses(get(` ${CAL}a.ics `, `${CAL}%61.ics`));
  assert.deepEqual(ok.map((x) => x.status), [undefined, undefined], 'white space is trimmed and escapes are decoded');
  assert.deepEqual(ok.map((x) => x.href), [`${CAL}a.ics`, `${CAL}a.ics`], 'the answer gives the address the object is kept at');
});

test('XML sent with a request cannot define entities or doctypes, in any spelling, and large or deep bodies are refused', () => {
  const { req } = setup();
  const lol = '<!DOCTYPE lolz [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><c:calendar-query xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:"><d:prop><d:displayname>&b;</d:displayname></d:prop></c:calendar-query>';
  for (const body of [lol, lol.replace('DOCTYPE', 'doctype'), `<?xml version="1.0"?>\n${lol}`, '<c:calendar-query xmlns:c="urn:ietf:params:xml:ns:caldav"><!ENTITY x "y"></c:calendar-query>']) {
    for (const [method, path] of [['REPORT', CAL], ['PROPFIND', CAL], ['PROPPATCH', CAL], ['MKCALENDAR', `${HOME}new/`]] as const) assert.equal(req(method, path, body).status, 400, `${method}: ${body.slice(0, 30)}`);
  }
  assert.equal(req('REPORT', CAL, `<c:calendar-query ${NS}>${'x'.repeat(1_100_000)}</c:calendar-query>`).status, 400, 'over a megabyte');
  assert.equal(req('REPORT', CAL, `<c:calendar-query ${NS}>${'<d:a>'.repeat(100)}${'</d:a>'.repeat(100)}</c:calendar-query>`).status, 400, 'nested too deeply');
  assert.equal(req('REPORT', CAL, `<c:calendar-query ${NS}>&amp;&lt;&#65;</c:calendar-query>`).status, 400, 'character references are fine but this is no query');
});

test('inbox messages are applied in the order they arrived, so a cancel that follows a request is not undone by it', () => {
  const { dav } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  dav.deliver(INBOX, 'ana@example.com', request('late', 0));
  dav.deliver(INBOX, 'ana@example.com', ics('late', ['DTSTART:20260701T100000Z', 'SEQUENCE:1', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'CANCEL' }));
  assert.deepEqual(dav.processInbox(INBOX, CAL).map((d) => d.did), ['created', 'cancelled']);
  assert.match(dav.get(`${CAL}late.ics`).ics, /STATUS:CANCELLED/);
  dav.deliver(INBOX, 'ana@example.com', request('two', 0));
  dav.deliver(INBOX, 'ana@example.com', request('two', 1).replace('SUMMARY:Planning', 'SUMMARY:Second'));
  dav.processInbox(INBOX, CAL);
  assert.match(dav.get(`${CAL}two.ics`).ics, /SUMMARY:Second/, 'the later request wins');
});

test('error answers say what was wrong, and every kind of answer carries its content type', () => {
  const { req, put, dav } = setup();
  const text = (r: Reply) => [r.status, r.headers['content-type'], r.body];
  const plain = 'text/plain; charset=utf-8';
  assert.deepEqual(text(req('GET', '/elsewhere/a.ics')), [404, plain, 'not a calendar path']);
  assert.deepEqual(text(req('GET', `${CAL}none.ics`)), [404, plain, 'no such object']);
  assert.deepEqual(text(req('DELETE', `${CAL}none.ics`)), [404, plain, 'no such object']);
  assert.deepEqual(text(req('GET', `${HOME}none/a.ics`)), [404, plain, `no calendar at ${HOME}none/`]);
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z'));
  assert.deepEqual(text(req('PUT', `${CAL}a.ics`, 'x', { 'content-type': 'text/calendar', 'if-none-match': '*' })), [412, plain, 'the resource exists']);
  assert.deepEqual(text(req('PUT', `${CAL}a.ics`, 'x', { 'content-type': 'text/calendar', 'if-match': '"no"' })), [412, plain, 'the resource has changed']);
  assert.deepEqual(text(req('PUT', `${CAL}b.ics`, 'x', { 'content-type': 'text/plain' })), [415, plain, 'the content type must be text/calendar']);
  assert.deepEqual(text(req('PUT', `${CAL}b b.ics`, 'x', { 'content-type': 'text/calendar' })), [403, plain, 'a calendar object must be a file ending .ics with a plain name']);
  const noProd = ev('np', '20260601T100000Z', '20260601T110000Z').replace('PRODID:-//test//EN\r\n', '');
  assert.equal(req('PUT', `${CAL}np.ics`, noProd, { 'content-type': 'text/calendar' }).body.includes('valid-calendar-object-resource'), true);
  assert.throws(() => dav.put(`${CAL}np.ics`, noProd), /PRODID is required/);
  const todo = ics('t', ['DUE:20260601T100000Z'], { kind: 'VTODO' });
  dav.create(`${HOME}ev/`, { components: ['VEVENT'], displayName: 'Only events' });
  assert.throws(() => dav.put(`${HOME}ev/t.ics`, todo), /VTODO is not allowed in Only events/);
  const onlyZone = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VTIMEZONE', 'TZID:X', 'BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:+0000', 'TZOFFSETTO:+0000', 'END:STANDARD', 'END:VTIMEZONE', 'END:VCALENDAR', ''].join('\r\n');
  assert.throws(() => dav.put(`${CAL}z.ics`, onlyZone), /there is no event, todo or journal in it/);
  const mixed = ics('m', ['DTSTART:20260601T100000Z']).replace('END:VCALENDAR', 'BEGIN:VTODO\r\nUID:m\r\nDUE:20260601T100000Z\r\nEND:VTODO\r\nEND:VCALENDAR');
  assert.throws(() => dav.put(`${CAL}m.ics`, mixed), /all components must be of the same kind/);
  assert.throws(() => dav.put(`${CAL}f.ics`, ics('f', ['DTSTART:20260601T100000Z'], { kind: 'VALARM' })), /VALARM cannot be stored/);
  assert.throws(() => dav.deliver(CAL, 'a@b.c', 'x'), /that is not a scheduling inbox/);
  dav.create(INBOX, { kind: 'inbox' });
  assert.throws(() => dav.deliver(INBOX, 'a@b.c', ics('x', [], { method: 'REQUEST' }).replace('UID:x\r\n', '')), /the message has no event with a UID/);
  const inf = req('PROPFIND', CAL, '', { depth: 'infinity' });
  assert.deepEqual([inf.status, inf.headers['content-type'], precondition(inf).name], [403, 'application/xml; charset=utf-8', 'propfind-finite-depth']);
  const unknownKind = req('MKCALENDAR', `${HOME}k/`, `<c:mkcalendar ${NS}><d:set><d:prop><c:supported-calendar-component-set><c:comp name="VX"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`);
  assert.deepEqual([unknownKind.status, precondition(unknownKind).name], [403, 'supported-calendar-component']);
  const bad = req('REPORT', CAL, 'not xml');
  assert.deepEqual([bad.status, bad.headers['content-type']], [400, plain], 'a body that cannot be read');
  assert.equal(req('PUT', `${CAL}bad.ics`, '', { 'content-type': 'text/calendar' }).headers['content-type'], 'application/xml; charset=utf-8');
  const ok = req('PROPFIND', CAL, '', { depth: '0' });
  assert.deepEqual([ok.status, ok.headers['content-type']], [207, 'application/xml; charset=utf-8']);
  assert.ok(ok.body.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"><d:response><d:href>'), 'DAV: is d:, caldav is c:, calendarserver is cs:');
  assert.match(ok.body, /<d:response>\s*<d:href>\/calendars\/ana\/work\/<\/d:href>/);
  assert.match(ok.body, /<cs:getctag>/);
  assert.match(ok.body, /<c:supported-calendar-component-set>/);
});

test('more of the report and write rules: empty calendars, mixed kinds, filters on parameters and alarms, ranges at their edges', () => {
  const { req, put, dav } = setup();
  const q = (inner: string, top = 'VCALENDAR') => hrefs(req('REPORT', CAL, `<c:calendar-query ${NS}><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="${top}">${inner}</c:comp-filter></c:filter></c:calendar-query>`));
  put('a.ics', ev('a', '20260601T100000Z', '20260601T110000Z', ['ATTENDEE;PARTSTAT=ACCEPTED:mailto:bo@example.com', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'DESCRIPTION:x', 'END:VALARM']));
  assert.deepEqual(q('<c:is-not-defined/>'), [], 'a calendar always has a VCALENDAR');
  assert.deepEqual(q('<c:comp-filter name="VEVENT"><c:prop-filter name="ATTENDEE"><c:param-filter name="PARTSTAT"><c:is-not-defined/></c:param-filter></c:prop-filter></c:comp-filter>'), [], 'the parameter is there');
  assert.deepEqual(q('<c:comp-filter name="VEVENT"><c:prop-filter name="ATTENDEE"><c:param-filter name="PARTSTAT"/></c:prop-filter></c:comp-filter>'), ['a.ics']);
  assert.deepEqual(q('<c:comp-filter name="VEVENT"><c:prop-filter name="ATTENDEE"><c:param-filter name="ROLE"/></c:prop-filter></c:comp-filter>'), [], 'asked for a parameter it does not have');
  assert.deepEqual(q('<c:comp-filter name="VEVENT"><c:prop-filter name="ATTENDEE"><c:param-filter name="PARTSTAT"><c:text-match negate-condition="yes">accepted</c:text-match></c:param-filter></c:prop-filter></c:comp-filter>'), []);
  assert.deepEqual(q(`<c:comp-filter name="VEVENT"><c:comp-filter name="VALARM">${range('20260601T094500Z', '20260601T094501Z')}</c:comp-filter></c:comp-filter>`), ['a.ics'], 'the alarm time itself is in the range');
  assert.deepEqual(q(`<c:comp-filter name="VEVENT"><c:comp-filter name="VALARM">${range('20260601T094459Z', '20260601T094500Z')}</c:comp-filter></c:comp-filter>`), [], 'but a range may not end on it');
  // A calendar-query with no prop asks for the etag; an unknown report in the DAV namespace is not a sync.
  const bare = responses(req('REPORT', CAL, `<c:calendar-multiget ${NS}><d:href>${CAL}a.ics</d:href></c:calendar-multiget>`));
  assert.ok(propText(bare[0]!, 0, 'getetag'), 'with no prop, the etag comes back');
  assert.equal(precondition(req('REPORT', CAL, `<d:principal-match ${NS}/>`)).name, 'supported-report');
  const syncBare = responses(req('REPORT', CAL, `<d:sync-collection ${NS}><d:sync-token/></d:sync-collection>`));
  assert.ok(propText(syncBare[0]!, 0, 'getetag'), 'a sync with no prop lists the etag too');
  assert.equal(req('REPORT', CAL, `<d:sync-collection ${NS}><d:sync-token/><d:limit/></d:sync-collection>`).status, 207, 'a limit with no number is no limit');
  // Writes
  assert.throws(() => dav.put(`${CAL}x.ics`, ics('x', ['DTSTART:20260601T100000Z']).replace('PRODID:-//test//EN\r\n', '')), /PRODID is required/);
  const todoInEvent = ics('m', ['DTSTART:20260601T100000Z']).replace('END:VCALENDAR', 'BEGIN:VTODO\r\nUID:m\r\nEND:VTODO\r\nEND:VCALENDAR');
  assert.throws(() => dav.put(`${CAL}m.ics`, todoInEvent), /all components must be of the same kind/);
  assert.equal(put('a2.ics', ev('a2', '20260601T100000Z', '20260601T110000Z', ['SUMMARY:' + 'x'.repeat(300)])).status, 201);
  assert.equal(req('REPORT', CAL, `<c:calendar-multiget ${NS}><d:prop><d:getcontentlength/></d:prop><d:href>${CAL}a2.ics</d:href></c:calendar-multiget>`).status, 207);
});

const ZONE = 'BEGIN:VTIMEZONE\r\nTZID:X\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0000\r\nTZOFFSETTO:+0000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n';

test('free-busy joins periods that touch, and names its product; expanded data is a whole calendar without a METHOD', () => {
  const { req, put, dav } = setup();
  put('1.ics', ev('1', '20260601T090000Z', '20260601T100000Z'));
  put('2.ics', ev('2', '20260601T100000Z', '20260601T110000Z'));
  put('3.ics', ev('3', '20260601T120000Z', '20260601T130000Z'));
  const fb = req('REPORT', CAL, `<c:free-busy-query ${NS}>${range('20260601T000000Z', '20260602T000000Z')}</c:free-busy-query>`).body;
  assert.match(fb, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/ZTHR\/\/caldav\/\/EN\r\nBEGIN:VFREEBUSY\r\n/);
  assert.match(fb.replace(/\r\n /g, ''), /FREEBUSY;FBTYPE=BUSY:20260601T090000Z\/20260601T110000Z,20260601T120000Z\/20260601T130000Z\r\n/, 'touching periods are one');
  assert.match(fb, /DTSTAMP:20270115T080000Z\r\nFREEBUSY/);
  assert.match(fb, /END:VFREEBUSY\r\nEND:VCALENDAR\r\n$/);
  const empty = req('REPORT', CAL, `<c:free-busy-query ${NS}>${range('20250101T000000Z', '20250102T000000Z')}</c:free-busy-query>`).body;
  assert.doesNotMatch(empty, /FREEBUSY;/, 'nothing busy, no FREEBUSY line');
  const inbox = dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  dav.deliver(INBOX, 'ana@example.com', request('r', 0).replace('RRULE', 'RRULE') + '');
  const expanded = responses(req('REPORT', INBOX, `<c:calendar-multiget ${NS}><d:prop><c:calendar-data><c:expand start="20260701T000000Z" end="20260702T000000Z"/></c:calendar-data></d:prop><d:href>${INBOX}${[...inbox.resources.keys()][0]}</d:href></c:calendar-multiget>`));
  const data = propText(expanded[0]!, 0, 'calendar-data', CALDAV)!.text;
  assert.match(data, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/test\/\/EN\r\nBEGIN:VEVENT/);
  assert.doesNotMatch(data, /METHOD/);
  assert.match(data, /END:VEVENT\r\nEND:VCALENDAR\r\n$/);
  assert.equal([...data.matchAll(/BEGIN:VEVENT/g)].length, 1);
});

test('PROPPATCH and the headers around PUT: names and descriptions are trimmed and capped, the body must be a propertyupdate', () => {
  const { req, put, dav } = setup();
  const patch = (inner: string) => req('PROPPATCH', CAL, `<d:propertyupdate ${NS}>${inner}</d:propertyupdate>`);
  patch(`<d:set><d:prop><d:displayname>  ${'n'.repeat(300)}  </d:displayname><c:calendar-description>${'d'.repeat(2500)}</c:calendar-description></d:prop></d:set>`);
  assert.deepEqual([dav.collection(CAL).displayName.length, dav.collection(CAL).description!.length], [200, 2000]);
  patch('<d:set><d:prop><d:displayname> Trim </d:displayname></d:prop></d:set>');
  assert.equal(dav.collection(CAL).displayName, 'Trim');
  const r = patch('<d:set><d:prop><d:displayname>Z</d:displayname></d:prop></d:set>');
  assert.match(r.body, /<d:multistatus xmlns:d="DAV:"[^>]*><d:response><d:href>\/calendars\/ana\/work\/<\/d:href><d:status>HTTP\/1\.1 200 OK<\/d:status><\/d:response><\/d:multistatus>/);
  patch('<d:remove><d:prop><d:displayname/></d:prop></d:remove>');
  assert.equal(dav.collection(CAL).displayName, 'Z', 'a name cannot be removed, only set');
  patch('<d:set/>');
  assert.equal(req('PROPPATCH', CAL, `<d:propfind ${NS}/>`).status, 400);
  assert.equal(req('PROPPATCH', CAL, `<c:propertyupdate ${NS}/>`).status, 400, 'right name, wrong namespace');
  assert.equal(req('PROPPATCH', CAL, `<d:other ${NS}/>`).status, 400);
  assert.equal(req('PROPPATCH', `${HOME}none/`, `<d:propertyupdate ${NS}/>`).status, 404);
  assert.equal(req('PUT', `${CAL}t.ics`, ev('t', '20260601T100000Z', '20260601T110000Z'), { 'content-type': '  text/calendar  ; charset=utf-8' }).status, 201, 'white space around the type is ignored');
  put('b.ics', ev('b', '20260602T100000Z', '20260602T110000Z'));
  put('a.ics', ev('a', '20260603T100000Z', '20260603T110000Z'));
  assert.deepEqual(hrefs(req('PROPFIND', CAL, '', { depth: '1' })), ['', 'a.ics', 'b.ics', 't.ics'], 'objects are listed by name');
  assert.deepEqual(hrefs(req('REPORT', CAL, query(''))), ['a.ics', 'b.ics', 't.ics']);
  const rt = responses(req('PROPFIND', `${CAL}a.ics`, `<d:propfind ${NS}><d:prop><c:resourcetype/><d:resourcetype/><c:getetag/><c:max-resource-size/></d:prop></d:propfind>`))[0]!;
  assert.deepEqual(children(child(children(rt.el, 'DAV:', 'propstat')[0]!, 'DAV:', 'prop')!, 'DAV:', 'resourcetype').length, 1);
  assert.deepEqual(child(children(rt.el, 'DAV:', 'propstat')[1]!, 'DAV:', 'prop')!.children.map((x) => `${x.ns === CALDAV ? 'c' : 'd'}:${x.name}`), ['c:resourcetype', 'c:getetag', 'c:max-resource-size'], 'a name in the wrong namespace is not that property');
  const mx = responses(req('PROPFIND', CAL, `<d:propfind ${NS}><d:prop><c:max-resource-size/></d:prop></d:propfind>`))[0]!;
  assert.equal(propText(mx, 0, 'max-resource-size', CALDAV)!.text, '1000000');
});

test('applying messages: one copy of the event, one status and sequence after a cancel, replies found past a time zone, equal sequences not applied', () => {
  const { dav } = setup();
  dav.create(INBOX, { kind: 'inbox', components: ['VEVENT'] });
  const withZone = (text: string) => text.replace('BEGIN:VEVENT', `${ZONE}BEGIN:VEVENT`);
  const run = (text: string, who: string) => { dav.deliver(INBOX, who, text); return dav.processInbox(INBOX, CAL).map((d) => d.did); };
  assert.deepEqual(run(withZone(request('e1', 2)), 'ana@example.com'), ['created']);
  assert.equal([...dav.get(`${CAL}e1.ics`).ics.matchAll(/BEGIN:VEVENT/g)].length, 1, 'the event is stored once, with the zone');
  assert.equal([...dav.get(`${CAL}e1.ics`).ics.matchAll(/BEGIN:VTIMEZONE/g)].length, 1);
  const other = dav.create(`${HOME}inbox2/`, { kind: 'inbox', components: ['VEVENT'] });
  dav.deliver(other.path, 'ana@example.com', request('e1', 2).replace('SUMMARY:Planning', 'SUMMARY:Same'));
  assert.deepEqual(dav.processInbox(other.path, CAL).map((d) => d.did), ['ignored: sequence 2 is not newer than 2'], 'an equal sequence is not newer');
  assert.match(dav.get(`${CAL}e1.ics`).ics, /SUMMARY:Planning/);
  const rep = ics('e1', ['DTSTART:20260701T100000Z', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE;PARTSTAT=DECLINED:mailto:bo@example.com'], { method: 'REPLY' });
  assert.deepEqual(run(rep, 'boss@example.com'), ['bo@example.com is now DECLINED'], 'the event is found after the zone');
  assert.match(dav.get(`${CAL}e1.ics`).ics, /PARTSTAT=DECLINED:mailto:bo@example\.com/);
  const cancel = ics('e1', ['DTSTART:20260701T100000Z', 'SEQUENCE:9', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'CANCEL' });
  assert.deepEqual(run(withZone(cancel), 'ana@example.com'), ['cancelled']);
  const text = dav.get(`${CAL}e1.ics`).ics;
  assert.equal([...text.matchAll(/^STATUS:/gm)].length, 1);
  assert.equal([...text.matchAll(/^SEQUENCE:/gm)].length, 1);
  assert.match(text, /SEQUENCE:9/);
  assert.equal([...text.matchAll(/BEGIN:VEVENT/g)].length, 1);
  assert.match(text, /SUMMARY:Planning/, 'the rest of the event is kept');
  const a = dav.deliver(INBOX, 'ana@example.com', request('d1', 0));
  const b = dav.deliver(INBOX, 'ana@example.com', request('d2', 0));
  assert.notEqual(a.name, b.name, 'two different messages never share a name');
  assert.equal(dav.collection(INBOX).resources.size, 2);
  const c = dav.deliver(INBOX, 'ana@example.com', ics('d1', ['DTSTART:20260701T100000Z', 'SEQUENCE:1', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:ana@example.com'], { method: 'CANCEL' }));
  assert.notEqual(c.name, a.name);
  const r1 = dav.deliver(INBOX, 'boss@example.com', ics('d1', ['DTSTART:20260701T100000Z', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:bo@example.com'], { method: 'REPLY' }));
  const r2 = dav.deliver(INBOX, 'boss@example.com', ics('d1', ['DTSTART:20260701T100000Z', 'ORGANIZER:mailto:boss@example.com', 'ATTENDEE:mailto:cy@example.com'], { method: 'REPLY' }));
  assert.notEqual(r1.name, r2.name, 'replies from different attendees are different messages');
});

test('a time range on a component that has no time is refused by report() with its reason', () => {
  const { dav } = setup();
  dav.create(`${HOME}notes/`, { components: ['VJOURNAL'] });
  dav.put(`${HOME}notes/j.ics`, ics('j', ['DTSTART:20260601T100000Z'], { kind: 'VJOURNAL' }));
  assert.throws(() => dav.report(`${HOME}notes/`, query(`<c:comp-filter name="VJOURNAL">${range('20260601T000000Z', '20260602T000000Z')}</c:comp-filter>`)), (e: { status: number; message: string }) => e.status === 403 && e.message === 'a time range cannot be applied to VJOURNAL');
});
