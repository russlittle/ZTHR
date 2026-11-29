import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DiscoveryError, MdnsCache, SsdpCache, announce, answerQuery, browse, checkLocation, decodeMessage, decodeTxt, encodeMessage, encodeTxt, goodbye,
  matchesSearch, msearch, notify, parseName, parseSsdp, resolve, searchResponse, serviceRecords, sameName, nameToString,
  type Message, type Service,
} from './index.ts';

const svc: Service = { instance: 'Front Printer', type: '_ipp._tcp', host: 'printer', port: 631, addresses: ['192.168.1.20', 'fe80::1'], txt: { rp: 'ipp/print', color: 'T', duplex: true } };

let t = 1_000_000;
const clock = () => t;
test.beforeEach(() => { t = 1_000_000; });

test('a query for _http._tcp.local has the bytes RFC 6762 gives (compression of the repeated name)', () => {
  const b = encodeMessage({ id: 0, response: false, questions: [{ name: ['_http', '_tcp', 'local'], type: 'PTR' }], answers: [] });
  assert.equal(b.toString('hex'), '000000000001000000000000' + '055f68747470045f746370056c6f63616c00' + '000c0001');
});

test('the unicast-response bit is the top bit of a question class', () => {
  const b = encodeMessage({ id: 0, response: false, questions: [{ name: ['a', 'local'], type: 'A', unicast: true }], answers: [] });
  assert.equal(b.readUInt16BE(b.length - 2), 0x8001);
  assert.equal(decodeMessage(b).questions[0]!.unicast, true);
});

test('a message round-trips: A, AAAA, PTR, SRV, TXT and NSEC', () => {
  const m: Message = {
    id: 7, response: true, authoritative: true, questions: [],
    answers: [
      { name: ['h', 'local'], ttl: 120, flush: true, data: { type: 'A', address: '10.0.0.5' } },
      { name: ['h', 'local'], ttl: 120, flush: true, data: { type: 'AAAA', address: '2001:db8::1' } },
      { name: ['_x', '_tcp', 'local'], ttl: 4500, data: { type: 'PTR', target: ['Me', '_x', '_tcp', 'local'] } },
      { name: ['Me', '_x', '_tcp', 'local'], ttl: 120, data: { type: 'SRV', priority: 1, weight: 2, port: 80, target: ['h', 'local'] } },
      { name: ['Me', '_x', '_tcp', 'local'], ttl: 4500, data: { type: 'TXT', strings: [Buffer.from('a=b')] } },
      { name: ['h', 'local'], ttl: 120, data: { type: 'NSEC', next: ['h', 'local'], types: [1, 28] } },
    ],
  };
  assert.deepEqual(decodeMessage(encodeMessage(m)), m);
});

test('names compress and decode back; labels with dots survive', () => {
  const m: Message = { id: 0, response: true, questions: [], answers: [1, 2, 3].map((i) => ({ name: ['A.B', 'x', 'local'], ttl: i, data: { type: 'A' as const, address: '1.1.1.1' } })) };
  const b = encodeMessage(m);
  assert.ok(b.length < 12 + 3 * (14 + 10 + 4) - 20);
  assert.deepEqual(decodeMessage(b).answers[2]!.name, ['A.B', 'x', 'local']);
  assert.equal(nameToString(['A.B', 'x']), 'A\\.B.x');
  assert.deepEqual(parseName('A\\.B.x'), ['A.B', 'x']);
  assert.ok(sameName(['ABC', 'Local'], ['abc', 'local']));
});

test('a compression pointer that loops or points forward is refused', () => {
  const head = Buffer.from('000000000001000000000000', 'hex');
  const loop = Buffer.concat([head, Buffer.from([0xc0, 12, 0, 12, 0, 1])]);
  assert.throws(() => decodeMessage(loop), DiscoveryError);
  const fwd = Buffer.concat([head, Buffer.from([0xc0, 40, 0, 12, 0, 1])]);
  assert.throws(() => decodeMessage(fwd), /forward or loops/);
});

test('truncated, oversized and over-counted messages are refused', () => {
  assert.throws(() => decodeMessage(Buffer.alloc(5)), /at least 12/);
  const good = browse('_ipp._tcp');
  assert.throws(() => decodeMessage(good.subarray(0, good.length - 3)), DiscoveryError);
  assert.throws(() => decodeMessage(Buffer.concat([good, Buffer.from([0])])), /after its last record/);
  assert.throws(() => decodeMessage(Buffer.from('0000000000ff00ff00ff00ff', 'hex')), /too many records/);
  assert.throws(() => decodeMessage(Buffer.alloc(9001)), /9000/);
});

test('bad names and TTLs are refused when writing', () => {
  assert.throws(() => encodeMessage({ id: 0, response: false, questions: [{ name: ['x'.repeat(64)], type: 'A' }], answers: [] }), /63 bytes/);
  assert.throws(() => encodeMessage({ id: 0, response: true, questions: [], answers: [{ name: ['a'], ttl: -1, data: { type: 'A', address: '1.1.1.1' } }] }), /TTL/);
  assert.throws(() => encodeMessage({ id: 0, response: true, questions: [], answers: [{ name: ['a'], ttl: 1, data: { type: 'A', address: '1.1.1' } }] }), /IPv4/);
});

test('TXT attributes: encode, decode, boolean keys, duplicates and prototype keys', () => {
  const strs = encodeTxt({ rp: 'ipp/print', duplex: true });
  assert.deepEqual(strs.map(String), ['rp=ipp/print', 'duplex']);
  const d = decodeTxt([Buffer.from('a=1'), Buffer.from('A=2'), Buffer.from('flag'), Buffer.from('__proto__=x'), Buffer.from('e=')]);
  assert.deepEqual({ ...d }, { a: '1', flag: true, e: '' });
  assert.throws(() => encodeTxt({ k: 'x'.repeat(300) }), /255/);
});

test('announce and goodbye carry the same records, goodbye with TTL 0', () => {
  const up = decodeMessage(announce(svc));
  const down = decodeMessage(goodbye(svc));
  assert.equal(up.answers.length, 5);
  assert.ok(up.answers.every((r) => r.ttl > 0));
  assert.ok(down.answers.every((r) => r.ttl === 0));
  assert.ok(up.answers.filter((r) => r.data.type !== 'PTR').every((r) => r.flush));
  assert.equal(up.authoritative, true);
});

test('a bad service type or port is refused', () => {
  assert.throws(() => browse('ipp.tcp'), /service type/);
  assert.throws(() => serviceRecords({ ...svc, port: 0 }), /port/);
});

test('answering a browse query gives the pointer plus the rest as additional records', () => {
  const q = decodeMessage(browse('_ipp._tcp', { unicast: true }));
  const r = answerQuery(q, [svc])!;
  assert.equal(r.unicast, true);
  const m = decodeMessage(r.message);
  assert.equal(m.answers.length, 1);
  assert.equal(m.answers[0]!.data.type, 'PTR');
  assert.deepEqual(m.additional!.map((x) => x.data.type).sort(), ['A', 'AAAA', 'SRV', 'TXT']);
});

test('known-answer suppression leaves out what the asker holds with half its life left', () => {
  const ptr = serviceRecords(svc)[0]!;
  const q = decodeMessage(browse('_ipp._tcp', { known: [{ ...ptr, ttl: 4000 }] }));
  assert.equal(answerQuery(q, [svc]), undefined);
  const stale = decodeMessage(browse('_ipp._tcp', { known: [{ ...ptr, ttl: 1000 }] }));
  assert.ok(answerQuery(stale, [svc]));
});

test('the service-type enumeration question lists types; unrelated and response messages get no answer', () => {
  const q = encodeMessage({ id: 0, response: false, questions: [{ name: ['_services', '_dns-sd', '_udp', 'local'], type: 'PTR' }], answers: [] });
  const m = decodeMessage(answerQuery(decodeMessage(q), [svc])!.message);
  assert.deepEqual((m.answers[0]!.data as unknown as { target: string[] }).target, ['_ipp', '_tcp', 'local']);
  assert.equal(answerQuery(decodeMessage(browse('_other._tcp')), [svc]), undefined);
  assert.equal(answerQuery(decodeMessage(announce(svc)), [svc]), undefined);
  const r = decodeMessage(resolve('Front Printer', '_ipp._tcp'));
  assert.equal(r.questions.length, 2);
  assert.equal(decodeMessage(answerQuery(r, [svc])!.message).answers.length, 2);
});

test('the cache assembles a service from an announcement and reports it once', () => {
  const c = new MdnsCache({ now: clock });
  const ev = c.ingest(decodeMessage(announce(svc)));
  assert.deepEqual(ev, [{ kind: 'added', instance: 'Front Printer', type: '_ipp._tcp' }]);
  const [s] = c.services('_ipp._tcp');
  assert.equal(s!.port, 631);
  assert.deepEqual(s!.addresses, ['192.168.1.20', 'fe80::1']);
  assert.deepEqual({ ...s!.txt }, { rp: 'ipp/print', color: 'T', duplex: true });
  assert.deepEqual(c.ingest(decodeMessage(announce(svc))), []);
  assert.equal(c.services('_http._tcp').length, 0);
});

test('records expire by TTL; the 120 second records go first and the service disappears', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(decodeMessage(announce(svc)));
  t += 119_000;
  assert.equal(c.services().length, 1);
  t += 2000;
  assert.equal(c.services().length, 0);
  const gone = c.expire();
  assert.equal(gone.length, 1);
  assert.equal(gone[0]?.kind, 'removed');
  assert.deepEqual(c.expire(), []);
});

test('a goodbye leaves the record for one second, then it is gone', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(decodeMessage(announce(svc)));
  t += 5000;
  c.ingest(decodeMessage(goodbye(svc)));
  assert.equal(c.services().length, 1);
  t += 1001;
  assert.equal(c.services().length, 0);
  const gone = c.expire();
  assert.equal(gone.length, 1);
  assert.equal(gone[0]?.kind, 'removed');
  assert.deepEqual(c.expire(), []);
});

test('a cache-flush record replaces older records of the same name and type', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(decodeMessage(announce(svc)));
  t += 5000;
  c.ingest(decodeMessage(announce({ ...svc, addresses: ['192.168.1.99'] })));
  t += 1500;
  assert.deepEqual(c.services()[0]!.addresses, ['192.168.1.99', 'fe80::1']);
});

test('refresh questions appear at 80 percent of a record life', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(decodeMessage(announce(svc)));
  assert.deepEqual(c.refreshDue(), []);
  t += 100_000;
  const due = c.refreshDue();
  assert.ok(due.length > 0);
  assert.ok(due.every((q) => q.type === 'A' || q.type === 'AAAA' || q.type === 'SRV'));
});

test('queries are not cached', () => {
  const c = new MdnsCache({ now: clock });
  assert.deepEqual(c.ingest(decodeMessage(browse('_ipp._tcp'))), []);
});

// ------------------------------------------------------------------ SSDP

const alive = { nts: 'ssdp:alive' as const, nt: 'urn:schemas-upnp-org:device:MediaServer:1', usn: 'uuid:abc::urn:schemas-upnp-org:device:MediaServer:1', location: 'http://192.168.1.5:8200/desc.xml', maxAge: 1800, server: 'Linux UPnP/1.1 X/1.0', bootId: 3 };

test('M-SEARCH has the documented shape and round-trips', () => {
  const b = msearch('ssdp:all', 3, 'zthr/1');
  assert.equal(b.toString(), 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 3\r\nST: ssdp:all\r\nUSER-AGENT: zthr/1\r\n\r\n');
  assert.deepEqual(parseSsdp(b), { kind: 'm-search', st: 'ssdp:all', mx: 3, userAgent: 'zthr/1' });
  assert.throws(() => msearch('x', 9), /MX/);
  assert.throws(() => msearch('x\r\nHOST: evil'), /line break/);
});

test('MX above 5 is capped when parsing', () => {
  const raw = 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 120\r\nST: ssdp:all\r\n\r\n';
  assert.equal((parseSsdp(Buffer.from(raw)) as { mx: number }).mx, 5);
});

test('NOTIFY alive and byebye round-trip', () => {
  assert.deepEqual(parseSsdp(notify(alive)), { kind: 'notify', ...alive });
  const bye = parseSsdp(notify({ nts: 'ssdp:byebye', nt: alive.nt, usn: alive.usn }));
  assert.equal(bye.kind === 'notify' && bye.nts, 'ssdp:byebye');
  assert.throws(() => notify({ nts: 'ssdp:alive', nt: 'x', usn: 'y' }), /LOCATION/);
});

test('search responses round-trip and need a max-age', () => {
  const r = { st: alive.nt, usn: alive.usn, location: alive.location, maxAge: 900, server: 'S' };
  assert.deepEqual(parseSsdp(searchResponse(r)), { kind: 'response', ...r });
  const bad = searchResponse(r).toString().replace('CACHE-CONTROL: max-age=900\r\n', '');
  assert.throws(() => parseSsdp(Buffer.from(bad)), /max-age/);
});

test('malformed SSDP is refused: duplicates, odd lines, wrong MAN, too many headers, too big', () => {
  const base = 'NOTIFY * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nNT: a\r\nNTS: ssdp:byebye\r\nUSN: u\r\n';
  assert.throws(() => parseSsdp(Buffer.from(base + 'NT: b\r\n\r\n')), /twice/);
  assert.throws(() => parseSsdp(Buffer.from(base + 'garbage\r\n\r\n')), /not valid/);
  assert.throws(() => parseSsdp(Buffer.from(base.replace('ssdp:byebye', 'ssdp:wat') + '\r\n')), /not known/);
  assert.throws(() => parseSsdp(Buffer.from('M-SEARCH * HTTP/1.1\r\nMAN: "x"\r\nMX: 1\r\nST: a\r\n\r\n')), /MAN/);
  assert.throws(() => parseSsdp(Buffer.from(base + Array.from({ length: 50 }, (_, i) => `X${i}: 1\r\n`).join('') + '\r\n')), /too many/);
  assert.throws(() => parseSsdp(Buffer.alloc(1501, 65)), /1500/);
  assert.throws(() => parseSsdp(Buffer.from('GET / HTTP/1.1\r\n\r\n')), DiscoveryError);
});

test('LOCATION must be http(s), without credentials, on the sender', () => {
  assert.equal(checkLocation('http://192.168.1.5:8200/d.xml', '192.168.1.5').port, '8200');
  assert.equal(checkLocation('http://[fe80::1]/d.xml', 'fe80::1').hostname, '[fe80::1]');
  assert.throws(() => checkLocation('http://10.9.9.9/d.xml', '192.168.1.5'), /different machine/);
  assert.throws(() => checkLocation('file:///etc/passwd', '192.168.1.5'), /http/);
  assert.throws(() => checkLocation('http://u:p@192.168.1.5/', '192.168.1.5'), /credentials/);
  assert.throws(() => checkLocation('nonsense', '1.1.1.1'), /not a URL/);
});

test('the SSDP cache adds, updates, expires by max-age and removes on byebye', () => {
  const c = new SsdpCache({ now: clock });
  assert.deepEqual(c.ingest(parseSsdp(notify(alive)), '192.168.1.5'), { kind: 'added', usn: alive.usn });
  assert.deepEqual(c.ingest(parseSsdp(notify(alive)), '192.168.1.5'), { kind: 'updated', usn: alive.usn });
  assert.equal(c.find().length, 1);
  assert.equal(c.find(alive.nt).length, 1);
  assert.equal(c.find('urn:other').length, 0);
  t += 1_799_000;
  assert.equal(c.find().length, 1);
  t += 2000;
  assert.equal(c.find().length, 0);
  assert.deepEqual(c.expire(), [alive.usn]);
  c.ingest(parseSsdp(notify(alive)), '192.168.1.5');
  assert.deepEqual(c.ingest(parseSsdp(notify({ nts: 'ssdp:byebye', nt: alive.nt, usn: alive.usn })), '192.168.1.5'), { kind: 'removed', usn: alive.usn });
  assert.equal(c.find().length, 0);
});

test('the SSDP cache refuses a notice whose LOCATION points elsewhere, and ignores searches', () => {
  const c = new SsdpCache({ now: clock });
  assert.throws(() => c.ingest(parseSsdp(notify(alive)), '192.168.1.77'), /different machine/);
  assert.equal(c.find().length, 0);
  assert.equal(c.ingest(parseSsdp(msearch('ssdp:all')), '1.1.1.1').kind, 'ignored');
});

test('search targets: ssdp:all, rootdevice, uuid and types', () => {
  const types = ['urn:schemas-upnp-org:device:MediaServer:1', 'urn:schemas-upnp-org:service:ContentDirectory:1'];
  assert.equal(matchesSearch('ssdp:all', 'abc', types).length, 4);
  assert.deepEqual(matchesSearch('upnp:rootdevice', 'abc', types), ['upnp:rootdevice']);
  assert.deepEqual(matchesSearch('uuid:abc', 'abc', types), ['uuid:abc']);
  assert.deepEqual(matchesSearch(types[1]!, 'abc', types), [types[1]]);
  assert.deepEqual(matchesSearch('urn:nope', 'abc', types), []);
});

// ------------------------------------------------------------------ defects found while killing mutants

const sender = '192.168.1.5';

test('with allowOtherHosts a LOCATION still may not carry credentials or be a non-URL, and a bad one is a DiscoveryError', () => {
  const c = new SsdpCache({ now: clock, allowOtherHosts: true });
  const n = (location: string) => parseSsdp(Buffer.from(`NOTIFY * HTTP/1.1\r\nNT: a\r\nNTS: ssdp:alive\r\nUSN: u\r\nLOCATION: ${location}\r\nCACHE-CONTROL: max-age=60\r\n\r\n`));
  assert.throws(() => c.ingest(n('http://user:secret@10.9.9.9/d.xml'), sender), /credentials/);
  assert.throws(() => c.ingest(n('nonsense'), sender), DiscoveryError);
  assert.throws(() => c.ingest(n('file:///etc/passwd'), sender), /http/);
  assert.equal(c.find().length, 0);
  assert.deepEqual(c.ingest(n('http://10.9.9.9/d.xml'), sender), { kind: 'added', usn: 'u' }, 'another host is what allowOtherHosts permits');
  assert.equal(c.find()[0]!.location, 'http://10.9.9.9/d.xml');
});

test('an IPv6 address with "::" must stand for at least one group of zeros', () => {
  const rec = (address: string) => encodeMessage({ id: 0, response: true, questions: [], answers: [{ name: ['h'], ttl: 1, data: { type: 'AAAA', address } }] });
  assert.throws(() => rec('1:2:3:4:5:6:7:8::'), /IPv6/);
  assert.throws(() => rec('::1:2:3:4:5:6:7:8'), /IPv6/);
  assert.throws(() => rec('1:2:3:4::5:6:7:8'), /IPv6/);
  assert.doesNotThrow(() => rec('1:2:3:4:5:6:7::'));
  assert.doesNotThrow(() => rec('::'));
});

test('an NSEC record whose next-name runs past the record is refused', () => {
  const m = encodeMessage({ id: 0, response: true, questions: [], answers: [{ name: ['a'], ttl: 1, data: { type: 'NSEC', next: ['b'], types: [1] } }, { name: ['c'], ttl: 1, data: { type: 'A', address: '1.1.1.1' } }] });
  const good = decodeMessage(m);
  assert.equal(good.answers.length, 2);
  const at = m.indexOf(Buffer.from([0x01, 0x62, 0x00]));
  assert.ok(at > 0);
  const bad = Buffer.from(m);
  bad[at + 2] = 0x05;
  assert.throws(() => decodeMessage(bad), DiscoveryError);
});

test('max-age and BOOTID must be whole non-negative seconds when writing notices and responses', () => {
  for (const maxAge of [Number.NaN, -5, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => notify({ ...alive, maxAge }), DiscoveryError);
    assert.throws(() => searchResponse({ st: 'a', usn: 'b', location: alive.location, maxAge }), /max-age/);
  }
  assert.throws(() => notify({ ...alive, bootId: -1 }), /BOOTID/);
  assert.throws(() => notify({ ...alive, bootId: Number.NaN }), /BOOTID/);
  assert.throws(() => notify({ nts: 'ssdp:byebye', nt: 'a', usn: 'b', maxAge: 1.5 }), /max-age/);
});

// ------------------------------------------------------------------ names, addresses and limits

const HEAD = (qd: number, an: number, flags = 0x8000) => Buffer.from([0, 0, flags >> 8, flags & 255, 0, qd, 0, an, 0, 0, 0, 0]);
const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
const u32 = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
/** A response with one answer whose name is `name` (raw bytes) and whose rdata is `data`. */
const raw = (code: number, data: Buffer, name = Buffer.from([1, 0x61, 0])) => Buffer.concat([HEAD(0, 1), name, u16(code), u16(1), u32(10), u16(data.length), data]);
const lab = (s: string) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]);
const a1 = (address: string) => ({ name: ['h'], ttl: 1, data: { type: 'AAAA' as const, address } });
const enc = (...answers: Message['answers'][number][]) => encodeMessage({ id: 0, response: true, questions: [], answers });
const dec1 = (b: Buffer) => decodeMessage(b).answers[0]!.data;

test('parseName and nameToString: escapes, empty input, empty labels, and case-insensitive comparison', () => {
  assert.deepEqual(parseName(''), []);
  assert.deepEqual(parseName('a\\'), ['a']);
  assert.deepEqual(parseName('a.b.'), ['a', 'b']);
  assert.deepEqual(parseName('a..b'), ['a', '', 'b']);
  assert.deepEqual(parseName('a\\\\b.c'), ['a\\b', 'c']);
  assert.equal(nameToString(['a\\b', 'c.d']), 'a\\\\b.c\\.d');
  assert.equal(sameName(['a', 'b'], ['a\0b']), false);
  assert.equal(sameName(['a'], ['a', 'a']), false);
  assert.equal(sameName([], []), true);
});

test('IPv4 text must be four decimal fields of 0 to 255', () => {
  for (const bad of ['1.2.3', '1.2.3.4.5', '256.1.1.1', '1.2.3.1000', 'a.b.c.d', '1.2.3.-1', '1.2.3.4 ', ' 1.2.3.4', '1..3.4', '1.2.3.'])
    assert.throws(() => enc({ name: ['h'], ttl: 1, data: { type: 'A', address: bad } }), /IPv4/, bad);
  assert.deepEqual(dec1(enc({ name: ['h'], ttl: 1, data: { type: 'A', address: '255.0.7.255' } })), { type: 'A', address: '255.0.7.255' });
});

test('IPv6 text: what is accepted, what is refused, and how addresses are shown back', () => {
  for (const bad of ['', '1', 'g::1', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', '1::2::3', '12345::1', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', '1:2:3:4:5:6:7:8:', '::1:2:3:4:5:6:7:8', '1.2.3.4', '::g', '1:::2'])
    assert.throws(() => enc(a1(bad)), /IPv6/, JSON.stringify(bad));
  const shown = (a: string) => (dec1(enc(a1(a))) as { address: string }).address;
  assert.equal(shown('::'), '::');
  assert.equal(shown('::1'), '::1');
  assert.equal(shown('1::'), '1::');
  assert.equal(shown('FE80::ABCD'), 'fe80::abcd');
  assert.equal(shown('2001:db8:0:0:1:0:0:1'), '2001:db8::1:0:0:1', 'the first of two equal runs is compressed');
  assert.equal(shown('1:0:0:2:0:0:0:3'), '1:0:0:2::3', 'the longer run is compressed');
  assert.equal(shown('1:0:2:0:3:0:4:0'), '1:0:2:0:3:0:4:0', 'single zero groups are not compressed');
  assert.equal(shown('0:0:0:0:0:0:0:1'), '::1');
  assert.equal(shown('1:2:3:4:5:6:7:8'), '1:2:3:4:5:6:7:8');
  assert.equal(shown('1:2:0:0:0:0:0:0'), '1:2::');
  assert.equal(shown('0:0:0:0:0:0:0:0'), '::');
  assert.equal(shown('1:2:3:4:5:6::8'), '1:2:3:4:5:6:0:8', 'one zero group is written out');
});

test('name and label limits are enforced when writing, in bytes, at the exact edge', () => {
  const q = (name: string[]) => encodeMessage({ id: 0, response: false, questions: [{ name, type: 'A' }], answers: [] });
  assert.doesNotThrow(() => q(['x'.repeat(63)]));
  assert.throws(() => q(['x'.repeat(64)]), /63 bytes/);
  assert.throws(() => q(['']), /63 bytes/);
  assert.doesNotThrow(() => q(['é'.repeat(31)]));
  assert.throws(() => q(['é'.repeat(32)]), /63 bytes/);
  assert.doesNotThrow(() => q(['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(61)]), 'a name of exactly 255 bytes on the wire');
  assert.throws(() => q(['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(62)]), /255 bytes/);
});

test('names compress against earlier names ignoring case, but never inside rdata of PTR or SRV; bytes are exact', () => {
  const b = encodeMessage({ id: 0, response: true, questions: [], answers: [
    { name: ['A', 'Local'], ttl: 1, data: { type: 'A', address: '1.2.3.4' } },
    { name: ['b', 'local'], ttl: 1, data: { type: 'A', address: '1.2.3.4' } },
    { name: ['a', 'local'], ttl: 1, data: { type: 'PTR', target: ['a', 'local'] } },
  ] });
  const hex = b.toString('hex');
  assert.equal(hex, '000080000000000300000000' + '0141054c6f63616c00' + '00010001' + '00000001' + '0004' + '01020304' + '0162c00e' + '00010001' + '00000001' + '0004' + '01020304' + 'c00c' + '000c0001' + '00000001' + '0009' + '016105 6c6f63616c00'.replace(' ', ''));
  assert.deepEqual(decodeMessage(b).answers.map((r) => r.name), [['A', 'Local'], ['b', 'Local'], ['A', 'Local']]);
});

test('TTL, SRV numbers and TXT strings are checked at their edges when writing', () => {
  const rec = (ttl: number, data: Message['answers'][number]['data']) => enc({ name: ['h'], ttl, data });
  assert.doesNotThrow(() => rec(0, { type: 'A', address: '1.1.1.1' }));
  assert.doesNotThrow(() => rec(0x7fffffff, { type: 'A', address: '1.1.1.1' }));
  for (const ttl of [0x80000000, -1, 1.5, Number.NaN]) assert.throws(() => rec(ttl, { type: 'A', address: '1.1.1.1' }), /TTL/);
  const srv = { type: 'SRV' as const, priority: 1, weight: 2, port: 3, target: ['t'] };
  assert.doesNotThrow(() => rec(1, { ...srv, priority: 65535, weight: 65535, port: 65535 }));
  for (const k of ['priority', 'weight', 'port'] as const) for (const v of [65536, -1, 1.5, Number.NaN]) assert.throws(() => rec(1, { ...srv, [k]: v }), /SRV numbers/);
  assert.deepEqual(dec1(rec(1, { ...srv, priority: 258, weight: 3, port: 772 })), { ...srv, priority: 258, weight: 3, port: 772 });
  assert.doesNotThrow(() => rec(1, { type: 'TXT', strings: [Buffer.alloc(255)] }));
  assert.throws(() => rec(1, { type: 'TXT', strings: [Buffer.alloc(256)] }), /255 bytes/);
  assert.deepEqual(dec1(rec(1, { type: 'TXT', strings: [] })), { type: 'TXT', strings: [Buffer.alloc(0)] }, 'no strings is one empty string');
});

test('RAW records keep their code and bytes; NSEC bitmaps have exact bytes and bounds', () => {
  assert.deepEqual(dec1(enc({ name: ['h'], ttl: 1, data: { type: 'RAW', code: 99, data: Buffer.from('xyz') } })), { type: 'RAW', code: 99, data: Buffer.from('xyz') });
  const nsec = (types: number[]) => enc({ name: ['h'], ttl: 1, data: { type: 'NSEC', next: ['n'], types } });
  assert.ok(nsec([1, 28]).toString('hex').endsWith('016e00' + '0004' + '40000008'), 'type 1 is bit 1 of byte 0, type 28 is bit 4 of byte 3');
  assert.ok(nsec([]).toString('hex').endsWith('0003016e00'), 'no types: no window at all');
  assert.deepEqual(dec1(nsec([])), { type: 'NSEC', next: ['n'], types: [] }, 'an empty bitmap still decodes');
  assert.deepEqual(dec1(nsec([1, 28, 255])), { type: 'NSEC', next: ['n'], types: [1, 28, 255] });
  assert.deepEqual(dec1(nsec([300])), { type: 'NSEC', next: ['n'], types: [] }, 'types above 255 are not written');
  const body = (parts: number[]) => raw(47, Buffer.from([0, ...parts]));
  assert.deepEqual(dec1(body([0, 1, 0x80])), { type: 'NSEC', next: [], types: [0] });
  assert.deepEqual(dec1(body([1, 1, 0x80])), { type: 'NSEC', next: [], types: [256] }, 'window 1 starts at type 256');
  assert.deepEqual(dec1(body([0, 32, ...Array(31).fill(0), 1])), { type: 'NSEC', next: [], types: [255] });
  assert.throws(() => decodeMessage(body([0, 0])), /NSEC/);
  assert.throws(() => decodeMessage(body([0, 33, ...Array(33).fill(0)])), /NSEC/);
  assert.throws(() => decodeMessage(body([0, 3, 1, 1])), /NSEC/);
  assert.throws(() => decodeMessage(raw(47, Buffer.from([0x01, 0x61, 0x00, 0, 1]))), /NSEC/, 'a window with no length byte left');
});

test('a message of exactly 9000 bytes is the largest that is written or read', () => {
  const big = (n: number) => encodeMessage({ id: 0, response: true, questions: [], answers: [{ name: ['a'], ttl: 1, data: { type: 'RAW', code: 99, data: Buffer.alloc(n) } }] });
  assert.equal(big(8975).length, 9000);
  assert.throws(() => big(8976), /9000/);
  assert.equal(decodeMessage(big(8975)).answers.length, 1);
  assert.throws(() => decodeMessage(Buffer.concat([big(8975), Buffer.alloc(1)])), /9000/);
});

// ------------------------------------------------------------------ the reader on hostile input

test('every cut-short copy of a rich message is refused with a DiscoveryError, and so is every one-byte corruption', () => {
  const m = encodeMessage({ id: 9, response: true, authoritative: true, truncated: true, questions: [{ name: ['_x', '_tcp', 'local'], type: 'PTR', unicast: true }], answers: [
    { name: ['_x', '_tcp', 'local'], ttl: 5, data: { type: 'PTR', target: ['Me', '_x', '_tcp', 'local'] } },
    { name: ['Me', '_x', '_tcp', 'local'], ttl: 5, flush: true, data: { type: 'SRV', priority: 1, weight: 1, port: 1, target: ['h', 'local'] } },
    { name: ['Me', '_x', '_tcp', 'local'], ttl: 5, data: { type: 'TXT', strings: [Buffer.from('a=b'), Buffer.from('c')] } },
  ], authority: [{ name: ['h', 'local'], ttl: 5, data: { type: 'NSEC', next: ['h', 'local'], types: [1, 28] } }], additional: [{ name: ['h', 'local'], ttl: 5, data: { type: 'A', address: '1.2.3.4' } }, { name: ['h', 'local'], ttl: 5, data: { type: 'AAAA', address: '::1' } }] });
  for (let i = 0; i < m.length; i++) assert.throws(() => decodeMessage(m.subarray(0, i)), DiscoveryError, `cut at ${i}`);
  for (let i = 0; i < m.length; i++) for (const v of [0x00, 0xff, 0xc0, 0x80, 0x40, 0x3f]) {
    const c = Buffer.from(m);
    c[i] = v;
    try {
      decodeMessage(c);
    } catch (e) {
      assert.ok(e instanceof DiscoveryError, `byte ${i}=${v}: ${String(e)}`);
    }
  }
});

test('name reading: the exact edges of pointers, hops, reserved forms, labels and total length', () => {
  const q = (name: Buffer) => decodeMessage(Buffer.concat([HEAD(1, 0, 0), name, u16(1), u16(1)])).questions[0]!.name;
  assert.deepEqual(q(Buffer.from([1, 0x61, 0])), ['a']);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([1, 0x61])])), /runs off/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([5, 0x61])])), /label runs off/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([0xc0])])), /cut off/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([0x40, 1, 0, 0, 1, 0, 1])])), /reserved/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([0x80, 1, 0, 0, 1, 0, 1])])), /reserved/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([0xc0, 12, 0, 1, 0, 1])])), /forward or loops/, 'a pointer to itself');
  assert.deepEqual(q(Buffer.concat([lab('a'.repeat(63)), lab('b'.repeat(63)), lab('c'.repeat(63)), lab('d'.repeat(61)), Buffer.from([0])])).join('').length, 63 * 3 + 61);
  assert.throws(() => q(Buffer.concat([lab('a'.repeat(63)), lab('b'.repeat(63)), lab('c'.repeat(63)), lab('d'.repeat(62)), Buffer.from([0])])), /longer than 255/);
  // the name ends exactly where the question's type and class begin
  const m = decodeMessage(Buffer.concat([HEAD(1, 0, 0), Buffer.from([1, 0x61, 0]), u16(28), u16(0x8001)]));
  assert.deepEqual(m.questions, [{ name: ['a'], type: 'AAAA', unicast: true }]);
});

test('a chain of pointers may be 20 hops long and no longer', () => {
  const chain = (k: number) => {
    // question "a" at 12..18; answer 1 holds k pointers in its rdata, each aimed at the one before; answer 2 is named by the last
    const q = Buffer.concat([Buffer.from([1, 0x61, 0]), u16(1), u16(1)]);
    const answer1At = 12 + q.length;
    const dataAt = answer1At + 1 + 2 + 2 + 4 + 2;
    const ptrs = Buffer.concat(Array.from({ length: k }, (_, j) => Buffer.from([0xc0, j === 0 ? 12 : dataAt + 2 * (j - 1)])));
    const a1 = Buffer.concat([Buffer.from([0]), u16(99), u16(1), u32(1), u16(ptrs.length + 0), ptrs]);
    const last = dataAt + 2 * (k - 1);
    const a2 = Buffer.concat([Buffer.from([0xc0, last]), u16(99), u16(1), u32(1), u16(0)]);
    return Buffer.concat([Buffer.from([0, 0, 0x80, 0, 0, 1, 0, 2, 0, 0, 0, 0]), q, a1, a2]);
  };
  assert.deepEqual(decodeMessage(chain(19)).answers[1]!.name, ['a']);
  assert.throws(() => decodeMessage(chain(20)), /forward or loops/);
});

test('fixed-size records must have exactly their size; PTR, SRV and TXT may not overrun or leave bytes', () => {
  assert.throws(() => decodeMessage(raw(1, Buffer.alloc(3))), /A record is 4/);
  assert.throws(() => decodeMessage(raw(1, Buffer.alloc(5))), /A record is 4/);
  assert.deepEqual(dec1(raw(1, Buffer.from([9, 8, 7, 6]))), { type: 'A', address: '9.8.7.6' });
  assert.throws(() => decodeMessage(raw(28, Buffer.alloc(15))), /AAAA record is 16/);
  assert.throws(() => decodeMessage(raw(28, Buffer.alloc(17))), /AAAA record is 16/);
  assert.deepEqual(dec1(raw(28, Buffer.alloc(16))), { type: 'AAAA', address: '::' });
  assert.deepEqual(dec1(raw(12, Buffer.from([1, 0x62, 0]))), { type: 'PTR', target: ['b'] });
  assert.throws(() => decodeMessage(raw(12, Buffer.from([1, 0x62, 0, 0]))), /left over/);
  assert.deepEqual(dec1(raw(33, Buffer.from([0, 1, 0, 2, 0, 3, 0]))), { type: 'SRV', priority: 1, weight: 2, port: 3, target: [] }, 'seven bytes is the smallest SRV');
  assert.throws(() => decodeMessage(raw(33, Buffer.from([0, 1, 0, 2, 0, 3]))), /at least 7/);
  assert.throws(() => decodeMessage(raw(33, Buffer.from([0, 1, 0, 2, 0, 3, 0, 0]))), /left over/);
  assert.deepEqual(dec1(raw(16, Buffer.from([2, 0x61, 0x62, 0]))), { type: 'TXT', strings: [Buffer.from('ab'), Buffer.alloc(0)] });
  assert.throws(() => decodeMessage(raw(16, Buffer.from([3, 0x61, 0x62]))), /TXT string runs/);
  assert.deepEqual(dec1(raw(99, Buffer.from([1, 2]))), { type: 'RAW', code: 99, data: Buffer.from([1, 2]) });
});

test('header checks: counts, opcode, response code, unknown and NSEC questions, flags', () => {
  const counts = (qd: number, an: number, ns: number, ar: number) => Buffer.from([0, 0, 0x80, 0, 0, qd, 0, an, 0, ns, 0, ar]);
  const wide = (qd: number, an: number, ns: number, ar: number) => Buffer.from([0, 0, 0x80, 0, qd >> 8, qd & 255, an >> 8, an & 255, ns >> 8, ns & 255, ar >> 8, ar & 255]);
  assert.throws(() => decodeMessage(wide(100, 100, 100, 201)), /too many/);
  assert.throws(() => decodeMessage(wide(100, 100, 100, 200)), /ends too soon|runs off/, '500 is allowed by the count check');
  assert.throws(() => decodeMessage(wide(501, 0, 0, 0)), /too many/);
  assert.throws(() => decodeMessage(wide(0, 0, 0, 501)), /too many/);
  assert.throws(() => decodeMessage(counts(0, 0, 0, 0).fill(0x08, 2, 3)), /standard queries/);
  assert.throws(() => decodeMessage(counts(0, 0, 0, 0).fill(0x01, 3, 4)), /response code/);
  assert.throws(() => decodeMessage(counts(0, 0, 0, 0).fill(0x78, 2, 3)), /standard queries/);
  const withTypes = (...codes: number[]) => Buffer.concat([counts(codes.length, 0, 0, 0).fill(0, 2, 4), ...codes.map((c) => Buffer.concat([Buffer.from([1, 0x61, 0]), u16(c), u16(1)]))]);
  assert.deepEqual(decodeMessage(withTypes(47, 99, 255, 1)).questions.map((x) => x.type), ['ANY', 'A']);
  const flags = (f: number) => decodeMessage(Buffer.from([0, 7, f >> 8, f & 255, 0, 0, 0, 0, 0, 0, 0, 0]));
  assert.deepEqual(flags(0), { id: 7, response: false, questions: [], answers: [] });
  assert.equal(flags(0x8000).response, true);
  assert.equal(flags(0x0400).authoritative, true);
  assert.equal(flags(0x0400).response, false);
  assert.equal(flags(0x0200).truncated, true);
  assert.equal('truncated' in flags(0), false);
  assert.equal('authoritative' in flags(0x0200), false);
  const m = decodeMessage(encodeMessage({ id: 1, response: true, questions: [], answers: [], authority: [{ name: ['a'], ttl: 1, data: { type: 'A', address: '1.1.1.1' } }] }));
  assert.equal(m.authority!.length, 1);
  assert.equal('additional' in m, false);
  const n = decodeMessage(encodeMessage({ id: 1, response: true, questions: [], answers: [], additional: [{ name: ['a'], ttl: 1, data: { type: 'A', address: '1.1.1.1' } }] }));
  assert.equal(n.additional!.length, 1);
  assert.equal('authority' in n, false);
  const enc2 = encodeMessage({ id: 5, response: true, authoritative: true, truncated: true, questions: [], answers: [] });
  assert.equal(enc2.readUInt16BE(2), 0x8600);
  assert.equal(encodeMessage({ id: 0x1234, response: false, questions: [], answers: [] }).readUInt16BE(0), 0x1234);
});

test('unicast and cache-flush bits are written only for mDNS', () => {
  const m: Message = { id: 0, response: true, questions: [{ name: ['a'], type: 'A', unicast: true }], answers: [{ name: ['a'], ttl: 1, flush: true, data: { type: 'A', address: '1.1.1.1' } }] };
  const plain = decodeMessage(encodeMessage(m, { mdns: false }));
  assert.equal(plain.questions[0]!.unicast, undefined);
  assert.equal(plain.answers[0]!.flush, undefined);
  const mdns = decodeMessage(encodeMessage(m, { mdns: true }));
  assert.equal(mdns.questions[0]!.unicast, true);
  assert.equal(mdns.answers[0]!.flush, true);
  assert.equal(decodeMessage(encodeMessage(m)).answers[0]!.flush, true, 'mDNS is the default');
  assert.equal(decodeMessage(encodeMessage({ ...m, answers: [{ ...m.answers[0]!, flush: false }] })).answers[0]!.flush, undefined);
});

// ------------------------------------------------------------------ DNS-SD: types, hosts, TXT, records

test('service types: the shape _name._tcp or _udp, name 1 to 15 characters of letters, digits and hyphen, anchored both ends', () => {
  for (const ok of ['_ipp._tcp', '_a-b9._udp', '_IPP._TCP', '_x._tcp', `_${'a'.repeat(15)}._tcp`]) assert.doesNotThrow(() => browse(ok), ok);
  for (const bad of ['_ipp._xyz', 'ipp._tcp', '_ipp.tcp', ` _ipp._tcp`, '_ipp._tcp ', '_ipp._tcp.', '_._tcp', `_${'a'.repeat(16)}._tcp`, '_a b._tcp', '_ipp._tcp\n', '_a_b._tcp', 'x_ipp._tcp']) assert.throws(() => browse(bad), /service type/, JSON.stringify(bad));
  assert.deepEqual(decodeMessage(browse('_ipp._tcp')).questions, [{ name: ['_ipp', '_tcp', 'local'], type: 'PTR' }]);
  assert.deepEqual(decodeMessage(browse('_ipp._tcp', { unicast: true })).questions, [{ name: ['_ipp', '_tcp', 'local'], type: 'PTR', unicast: true }]);
  assert.deepEqual(decodeMessage(browse('_ipp._tcp', { unicast: false })).questions[0]!.unicast, undefined);
  assert.equal(decodeMessage(browse('_ipp._tcp')).response, false);
});

test('host names get ".local" unless they already end in it; the record set of a service is exact', () => {
  const recs = (host: string) => serviceRecords({ instance: svc.instance, type: svc.type, host, port: svc.port, addresses: ['10.0.0.1'] });
  assert.deepEqual(recs('printer')[1]!.data, { type: 'SRV', priority: 0, weight: 0, port: 631, target: ['printer', 'local'] });
  assert.deepEqual(recs('printer.local')[1]!.data, { type: 'SRV', priority: 0, weight: 0, port: 631, target: ['printer', 'local'] });
  assert.deepEqual(recs('localhost')[1]!.data, { type: 'SRV', priority: 0, weight: 0, port: 631, target: ['localhost', 'local'] });
  assert.deepEqual(recs('a.b')[1]!.data, { type: 'SRV', priority: 0, weight: 0, port: 631, target: ['a', 'b', 'local'] });
  const r = serviceRecords(svc);
  assert.deepEqual(r.map((x) => [x.name, x.ttl, x.flush, x.data.type]), [
    [['_ipp', '_tcp', 'local'], 4500, undefined, 'PTR'],
    [['Front Printer', '_ipp', '_tcp', 'local'], 120, true, 'SRV'],
    [['Front Printer', '_ipp', '_tcp', 'local'], 4500, true, 'TXT'],
    [['printer', 'local'], 120, true, 'A'],
    [['printer', 'local'], 120, true, 'AAAA'],
  ]);
  assert.deepEqual(r[0]!.data, { type: 'PTR', target: ['Front Printer', '_ipp', '_tcp', 'local'] });
  assert.deepEqual(serviceRecords(svc, true).map((x) => x.ttl), [0, 0, 0, 0, 0]);
});

test('a service needs a port 1 to 65535 and an instance name of 1 to 63 bytes', () => {
  for (const port of [1, 65535]) assert.doesNotThrow(() => serviceRecords({ ...svc, port }));
  for (const port of [0, 65536, -1, Number.NaN]) assert.throws(() => serviceRecords({ ...svc, port }), /port is 1 to 65535/, String(port));
  assert.throws(() => announce({ ...svc, port: 80.5 }), /SRV numbers/);
  assert.throws(() => serviceRecords({ ...svc, port: Number.NaN }), /port is 1 to 65535/);
  assert.throws(() => serviceRecords({ ...svc, instance: '' }), /instance name is 1 to 63/);
  assert.throws(() => serviceRecords({ ...svc, instance: 'é'.repeat(32) }), /instance name is 1 to 63/);
  assert.doesNotThrow(() => serviceRecords({ ...svc, instance: 'é'.repeat(31) + 'x' }));
  assert.throws(() => serviceRecords({ ...svc, instance: 'x'.repeat(64) }), /instance name/);
});

test('TXT keys are printable ASCII without "="; an entry is at most 255 bytes; booleans are bare keys', () => {
  assert.deepEqual(encodeTxt(undefined), []);
  assert.deepEqual(encodeTxt({}), []);
  assert.deepEqual(encodeTxt({ a: '' }).map(String), ['a=']);
  assert.deepEqual(encodeTxt({ 'long-key-name-here': 'v' }).map(String), ['long-key-name-here=v']);
  assert.deepEqual(encodeTxt({ ' ~': 'v' }).map(String), [' ~=v']);
  for (const bad of ['', 'a=b', 'a\x1f', 'a\x7f', 'é']) assert.throws(() => encodeTxt({ [bad]: 'v' }), /not a TXT key/, JSON.stringify(bad));
  assert.equal(encodeTxt({ k: 'x'.repeat(253) })[0]!.length, 255);
  assert.throws(() => encodeTxt({ k: 'x'.repeat(254) }), /longer than 255/);
  assert.equal(encodeTxt({ k: 'é'.repeat(126) })[0]!.length, 254, 'bytes, not characters');
  assert.throws(() => encodeTxt({ k: 'é'.repeat(127) }), /255/);
  assert.equal(encodeTxt({ ['k'.repeat(255)]: true })[0]!.length, 255);
  assert.throws(() => encodeTxt({ ['k'.repeat(256)]: true }), /255/);
});

test('TXT decoding: first of equal keys (any case) wins, bad or empty keys are skipped, "=" inside a value stays, values are UTF-8', () => {
  const d = decodeTxt([Buffer.alloc(0), Buffer.from('=x'), Buffer.from('k=a=b'), Buffer.from('K=2'), Buffer.from('é=1'), Buffer.from('bad\x01=1'), Buffer.from('tab\t'), Buffer.from('del\x7f=1'), Buffer.from('u=é'), Buffer.from(' sp=1'), Buffer.from('~t'), Buffer.from('__proto__'), Buffer.from('flag')]);
  assert.deepEqual({ ...d }, { k: 'a=b', u: 'é', ' sp': '1', '~t': true, flag: true });
  assert.equal(Object.getPrototypeOf(d), null);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.deepEqual({ ...decodeTxt([Buffer.from('A=1'), Buffer.from('a=2')]) }, { A: '1' });
});

test('browse and resolve messages: known answers, instance names with dots, exact questions', () => {
  const ptr = serviceRecords(svc)[0]!;
  const q = decodeMessage(browse('_ipp._tcp', { known: [ptr] }));
  assert.equal(q.answers.length, 1);
  assert.equal(q.response, false);
  assert.equal(browse('_ipp._tcp').readUInt16BE(6), 0);
  const r = decodeMessage(resolve('My.Printer', '_ipp._tcp'));
  assert.deepEqual(r.questions, [{ name: ['My.Printer', '_ipp', '_tcp', 'local'], type: 'SRV' }, { name: ['My.Printer', '_ipp', '_tcp', 'local'], type: 'TXT' }]);
  assert.throws(() => resolve('x', 'bad'), /service type/);
});

// ------------------------------------------------------------------ answering queries

const other: Service = { instance: 'Back Printer', type: '_ipp._tcp', host: 'printer', port: 632, addresses: ['192.168.1.20'] };
const web: Service = { instance: 'Site', type: '_http._tcp', host: 'web', port: 80, addresses: ['10.0.0.2'] };
const ask = (name: string[], type: 'A' | 'AAAA' | 'PTR' | 'SRV' | 'TXT' | 'ANY', unicast = false, known: Message['answers'] = []) => decodeMessage(encodeMessage({ id: 0, response: false, questions: [{ name, type, ...(unicast ? { unicast } : {}) }], answers: known }));
const types = (m: Message) => m.answers.map((a) => a.data.type);

test('answers match the asked name and type, ANY gets everything, and the unicast bit is passed on only when something matched', () => {
  const inst = ['Front Printer', '_ipp', '_tcp', 'local'];
  let r = answerQuery(ask(inst, 'SRV'), [svc])!;
  assert.deepEqual(types(decodeMessage(r.message)), ['SRV']);
  assert.equal('additional' in decodeMessage(r.message), false, 'only a pointer question brings the other records along');
  assert.equal(r.unicast, false);
  r = answerQuery(ask(inst, 'ANY', true), [svc])!;
  assert.deepEqual(types(decodeMessage(r.message)), ['SRV', 'TXT']);
  assert.equal(r.unicast, true);
  r = answerQuery(ask(['printer', 'local'], 'A', true), [svc])!;
  assert.deepEqual(decodeMessage(r.message).answers.map((a) => a.data), [{ type: 'A', address: '192.168.1.20' }]);
  assert.equal(answerQuery(ask(['printer', 'local'], 'TXT'), [svc]), undefined);
  assert.equal(answerQuery(ask(['nothing', 'local'], 'ANY', true), [svc]), undefined);
  const m = decodeMessage(answerQuery(ask(inst, 'TXT'), [svc])!.message);
  assert.equal(m.response, true);
  assert.equal(m.authoritative, true);
  assert.equal(m.id, 0);
  assert.deepEqual(m.questions, []);
  assert.equal(answerQuery(ask(['PRINTER', 'LOCAL'], 'AAAA'), [svc])!.unicast, false);
});

test('a browse question for a type with two services answers both pointers once each, and with every other record as additional, without repeats', () => {
  const m = decodeMessage(answerQuery(ask(['_ipp', '_tcp', 'local'], 'PTR'), [svc, other])!.message);
  assert.deepEqual(m.answers.map((a) => (a.data as unknown as { target: string[] }).target[0]).sort(), ['Back Printer', 'Front Printer']);
  const kinds = m.additional!.map((a) => `${a.data.type}:${nameToString(a.name)}`).sort();
  assert.deepEqual(kinds, ['A:printer.local', 'AAAA:printer.local', 'SRV:Back Printer._ipp._tcp.local', 'SRV:Front Printer._ipp._tcp.local', 'TXT:Back Printer._ipp._tcp.local', 'TXT:Front Printer._ipp._tcp.local']);
});

test('two questions that ask for the same thing give one answer; a type enumeration lists each type once', () => {
  const twice = decodeMessage(encodeMessage({ id: 0, response: false, questions: [{ name: ['_ipp', '_tcp', 'local'], type: 'PTR' }, { name: ['_ipp', '_tcp', 'local'], type: 'PTR' }], answers: [] }));
  const m = decodeMessage(answerQuery(twice, [svc])!.message);
  assert.equal(m.answers.length, 1);
  assert.equal(m.additional!.length, 4);
  const meta = ['_services', '_dns-sd', '_udp', 'local'];
  const e = (...svcs: Service[]) => decodeMessage(answerQuery(ask(meta, 'PTR', true), svcs)!.message);
  assert.deepEqual(e(svc, other).answers.map((a) => (a.data as unknown as { target: string[] }).target.join('.')), ['_ipp._tcp.local']);
  assert.deepEqual(e(svc, web).answers.map((a) => (a.data as unknown as { target: string[] }).target.join('.')), ['_ipp._tcp.local', '_http._tcp.local']);
  assert.equal(answerQuery(ask(meta, 'PTR', true), [svc])!.unicast, true);
  assert.equal(answerQuery(ask(meta, 'PTR', false), [svc])!.unicast, false);
  assert.equal(answerQuery(ask(meta, 'ANY'), [svc])!.message.length > 0, true);
  assert.equal(answerQuery(ask(meta, 'A'), [svc]), undefined);
  assert.equal(answerQuery(ask(meta, 'PTR'), []), undefined);
  assert.equal(answerQuery(ask(['_ipp', '_tcp', 'local'], 'PTR'), []), undefined);
  assert.equal(e(svc).answers[0]!.ttl, 4500);
  assert.equal('additional' in e(svc), false);
});

test('known-answer suppression: same name, type and data, and at least half the life left; anything else is answered', () => {
  const ptr = serviceRecords(svc)[0]!;
  const known = (r: Message['answers'][number]) => ask(['_ipp', '_tcp', 'local'], 'PTR', false, [r]);
  assert.equal(answerQuery(known({ ...ptr, ttl: 2250 }), [svc]), undefined, 'exactly half');
  assert.ok(answerQuery(known({ ...ptr, ttl: 2249 }), [svc]));
  assert.ok(answerQuery(known({ ...ptr, name: ['_other', '_tcp', 'local'], ttl: 4500 }), [svc]), 'another name');
  assert.ok(answerQuery(known({ ...ptr, data: { type: 'PTR', target: ['Else', '_ipp', '_tcp', 'local'] }, ttl: 4500 }), [svc]), 'another target');
  assert.equal(answerQuery(known({ ...ptr, name: ['_IPP', '_TCP', 'LOCAL'], ttl: 4500 }), [svc]), undefined, 'names compare without case');
  const meta = (ttl: number) => ask(['_services', '_dns-sd', '_udp', 'local'], 'PTR', false, [{ name: ['_services', '_dns-sd', '_udp', 'local'], ttl, data: { type: 'PTR', target: ['_ipp', '_tcp', 'local'] } }]);
  assert.equal(answerQuery(meta(2250), [svc]), undefined);
  assert.ok(answerQuery(meta(2249), [svc]));
  const srv = ask(['Front Printer', '_ipp', '_tcp', 'local'], 'SRV', false, [{ ...serviceRecords(svc)[1]!, data: { type: 'SRV', priority: 0, weight: 0, port: 1, target: ['printer', 'local'] }, ttl: 120 }]);
  assert.ok(answerQuery(srv, [svc]), 'a held SRV with another port is not the same record');
});

// ------------------------------------------------------------------ the mDNS cache

const up = (s: Service) => decodeMessage(announce(s));
const named = (name: string[], data: Message['answers'][number]['data'], ttl: number, flush = false): Message['answers'][number] => ({ name, ttl, data, ...(flush ? { flush } : {}) });
const resp = (...answers: Message['answers']): Message => ({ id: 0, response: true, questions: [], answers });

test('a service is whole only with its pointer, SRV and the right names; strangers are left out; results are sorted and complete', () => {
  const c = new MdnsCache({ now: clock });
  const inst = ['Zed', '_ipp', '_tcp', 'local'];
  c.ingest(resp(named(['_ipp', '_tcp', 'local'], { type: 'PTR', target: inst }, 100)));
  assert.deepEqual(c.services(), [], 'a pointer alone is not a service');
  c.ingest(resp(named(inst, { type: 'SRV', priority: 0, weight: 0, port: 9, target: ['H', 'local'] }, 100)));
  assert.deepEqual(c.services(), [{ instance: 'Zed', type: '_ipp._tcp', host: 'H.local', port: 9, addresses: [] }], 'no TXT: no txt key; no address: an empty list');
  c.ingest(resp(named(['h', 'LOCAL'], { type: 'A', address: '9.9.9.9' }, 100), named(['h', 'local'], { type: 'AAAA', address: '::2' }, 100), named(['x', 'local'], { type: 'A', address: '1.1.1.1' }, 100)));
  assert.deepEqual(c.services()[0]!.addresses, ['9.9.9.9', '::2'].sort());
  c.ingest(resp(named(inst, { type: 'TXT', strings: [Buffer.from('a=1')] }, 100)));
  assert.deepEqual({ ...c.services()[0]!.txt }, { a: '1' });
  c.ingest(up({ ...svc, instance: 'Alpha' }));
  c.ingest(up({ ...svc, instance: 'Mid', type: '_ipp._tcp' }));
  assert.deepEqual(c.services().map((s) => s.instance), ['Alpha', 'Mid', 'Zed']);
  assert.deepEqual(c.services('_IPP._TCP').map((s) => s.instance), ['Alpha', 'Mid', 'Zed']);
  assert.deepEqual(c.services('_ipp._udp'), []);
  assert.equal(c.services('').length, 3, 'an empty filter is no filter');
});

test('pointers and names of the wrong shape never make a service', () => {
  const bad = (ptrName: string[], target: string[], srvName = target) => {
    const c = new MdnsCache({ now: clock });
    c.ingest(resp(named(ptrName, { type: 'PTR', target }, 100), named(srvName, { type: 'SRV', priority: 0, weight: 0, port: 1, target: ['h', 'local'] }, 100)));
    return c.services().length;
  };
  assert.equal(bad(['_ipp', '_tcp', 'local'], ['I', '_ipp', '_tcp', 'local']), 1);
  assert.equal(bad(['_ipp', '_tcp'], ['I', '_ipp', '_tcp']), 0, 'the type must end in local');
  assert.equal(bad(['_ipp', '_tcp', 'x'], ['I', '_ipp', '_tcp', 'x']), 0);
  assert.equal(bad(['a', '_ipp', '_tcp', 'local'], ['I', 'a', '_ipp', '_tcp', 'local']), 0, 'a type has two labels before local');
  assert.equal(bad(['_ipp', '_tcp', 'local'], ['_ipp', '_tcp', 'local']), 0, 'the instance needs its own label');
  assert.equal(bad(['_ipp', '_tcp', 'local'], ['A', 'B', '_ipp', '_tcp', 'local']), 0);
  assert.equal(bad(['_ipp', '_tcp', 'local'], ['I', '_ipp', '_udp', 'local']), 0, 'the instance must sit under the pointer type');
  assert.equal(bad(['_ipp', '_tcp', 'local'], ['I', '_ipp', '_tcp', 'local'], ['J', '_ipp', '_tcp', 'local']), 0, 'the SRV must be the instance');
});

test('record life: gone exactly at the TTL, a goodbye is one second, never longer than what was left', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(decodeMessage(announce(svc)));
  t += 119_999;
  assert.equal(c.services().length, 1);
  t += 1;
  assert.equal(c.services().length, 0, 'at exactly 120 s the SRV is gone');
  const d = new MdnsCache({ now: clock });
  t = 1_000_000;
  d.ingest(resp(named(['h', 'local'], { type: 'A', address: '1.1.1.1' }, 1), named(['_ipp', '_tcp', 'local'], { type: 'PTR', target: ['I', '_ipp', '_tcp', 'local'] }, 100), named(['I', '_ipp', '_tcp', 'local'], { type: 'SRV', priority: 0, weight: 0, port: 1, target: ['h', 'local'] }, 100)));
  t += 500;
  d.ingest(resp(named(['h', 'local'], { type: 'A', address: '1.1.1.1' }, 0)));
  t += 600;
  assert.deepEqual(d.services()[0]!.addresses, [], 'a goodbye cannot lengthen a life that was shorter than a second');
  const e = new MdnsCache({ now: clock });
  assert.deepEqual(e.ingest(resp(named(['h', 'local'], { type: 'A', address: '1.1.1.1' }, 0))), [], 'a goodbye for an unknown record changes nothing');
  assert.deepEqual(e.refreshDue(), []);
});

test('records the cache cannot use (RAW, NSEC) are ignored, and a response carries answers and additional records', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest({ ...up(svc), answers: [...up(svc).answers, named(['x', 'local'], { type: 'RAW', code: 99, data: Buffer.alloc(0) }, 10), named(['x', 'local'], { type: 'NSEC', next: ['x', 'local'], types: [1] }, 10)] });
  t += 11_000;
  assert.equal(c.services().length, 1);
  const d = new MdnsCache({ now: clock });
  const all = up(svc).answers;
  assert.deepEqual(d.ingest({ id: 0, response: true, questions: [], answers: all.slice(0, 2), additional: all.slice(2) }), [{ kind: 'added', instance: 'Front Printer', type: '_ipp._tcp' }]);
  assert.equal(d.services()[0]!.port, 631);
});

test('cache-flush: it retires older records of the same name and type only, after a second, not other types, names or pointers', () => {
  const h1 = ['h1', 'local'];
  const h2 = ['h2', 'local'];
  const a = (n: string[], ip: string, flush: boolean, ttl = 100) => named(n, { type: 'A', address: ip }, ttl, flush);
  const addrs = (c: MdnsCache, host: string[]) => c.refreshDue().length + (c as unknown as { live(): { rec: { name: string[]; data: { type: string } } }[] }).live().filter((e) => sameName(e.rec.name, host) && e.rec.data.type === 'A').length;
  const count = (c: MdnsCache, host: string[], type: string) => (c as unknown as { live(): { rec: { name: string[]; data: { type: string } } }[] }).live().filter((e) => sameName(e.rec.name, host) && e.rec.data.type === type).length;
  const c = new MdnsCache({ now: clock });
  c.ingest(resp(a(h1, '1.1.1.1', false), a(h2, '2.2.2.2', false), named(h1, { type: 'AAAA', address: '::1' }, 100)));
  t += 1001;
  c.ingest(resp(a(h1, '1.1.1.9', true)));
  t += 1001;
  assert.equal(count(c, h1, 'A'), 1, 'the old h1 A is retired');
  assert.equal(count(c, h2, 'A'), 1, 'another name is untouched');
  assert.equal(count(c, h1, 'AAAA'), 1, 'another type is untouched');
  void addrs;
  const young = new MdnsCache({ now: clock });
  young.ingest(resp(a(h1, '1.1.1.1', false)));
  t += 1000;
  young.ingest(resp(a(h1, '1.1.1.2', true)));
  t += 5000;
  assert.equal(count(young, h1, 'A'), 2, 'a record learned exactly one second ago is not retired');
  const older = new MdnsCache({ now: clock });
  older.ingest(resp(a(h1, '1.1.1.1', false)));
  t += 1001;
  older.ingest(resp(a(h1, '1.1.1.2', true)));
  t += 1001;
  assert.equal(count(older, h1, 'A'), 1);
  const ptrs = new MdnsCache({ now: clock });
  const type = ['_ipp', '_tcp', 'local'];
  ptrs.ingest(resp(named(type, { type: 'PTR', target: ['A', ...type] }, 100, true)));
  t += 2000;
  ptrs.ingest(resp(named(type, { type: 'PTR', target: ['B', ...type] }, 100, true)));
  t += 2000;
  assert.equal(count(ptrs, type, 'PTR'), 2, 'pointers are shared records and are never flushed');
  const same = new MdnsCache({ now: clock });
  same.ingest(resp(a(h1, '1.1.1.1', true)));
  t += 5000;
  same.ingest(resp(a(h1, '1.1.1.1', true)));
  t += 1500;
  assert.equal(count(same, h1, 'A'), 1, 're-announcing the same record keeps it alive');
});

test('a changed TXT shows only once the old record has been retired; changed data inside a record is a different record', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(up({ ...svc, txt: { a: '1' } }));
  t += 5000;
  assert.deepEqual(c.ingest(up({ ...svc, txt: { a: '2' } })), []);
  assert.equal(c.services()[0]!.txt!['a'], '1', 'for a second the old record is still current');
  t += 1500;
  assert.equal(c.services()[0]!.txt!['a'], '2');
});

test('events carry instance names that contain a bar', () => {
  const c = new MdnsCache({ now: clock });
  const ev = c.ingest(up({ ...svc, instance: 'Left|Right' }));
  assert.deepEqual(ev, [{ kind: 'added', instance: 'Left|Right', type: '_ipp._tcp' }]);
  const again = c.ingest(up({ ...svc, instance: 'Left|Right', addresses: ['10.1.1.1'] }));
  assert.deepEqual(again, [{ kind: 'updated', instance: 'Left|Right', type: '_ipp._tcp' }]);
});

test('names that differ only by a NUL byte are different names', () => {
  assert.equal(sameName(['a', 'b'], ['a\0b']), false);
  const c = new MdnsCache({ now: clock });
  c.ingest(resp(named(['x\0y', 'local'], { type: 'A', address: '1.1.1.1' }, 100, true)));
  t += 2000;
  c.ingest(resp(named(['x', 'y', 'local'], { type: 'A', address: '2.2.2.2' }, 100, true)));
  t += 2000;
  assert.equal((c as unknown as { live(): unknown[] }).live().length, 2);
});

test('refresh questions: one per name and type, from 80 percent of a record life, for every kind of record the cache holds', () => {
  const c = new MdnsCache({ now: clock });
  const n = ['x', 'local'];
  c.ingest(resp(
    named(n, { type: 'A', address: '1.1.1.1' }, 100), named(n, { type: 'A', address: '1.1.1.2' }, 100), named(n, { type: 'AAAA', address: '::1' }, 100),
    named(['_t', '_tcp', 'local'], { type: 'PTR', target: ['I', '_t', '_tcp', 'local'] }, 100), named(['I', '_t', '_tcp', 'local'], { type: 'SRV', priority: 0, weight: 0, port: 1, target: n }, 100),
    named(['I', '_t', '_tcp', 'local'], { type: 'TXT', strings: [] }, 100),
  ));
  t += 79_999;
  assert.deepEqual(c.refreshDue(), []);
  t += 1;
  const due = c.refreshDue().map((q) => `${nameToString(q.name)}|${q.type}`).sort();
  assert.deepEqual(due, ['I._t._tcp.local|SRV', 'I._t._tcp.local|TXT', '_t._tcp.local|PTR', 'x.local|A', 'x.local|AAAA']);
  t += 20_000;
  assert.deepEqual(c.refreshDue(), [], 'expired records are not asked about');
  const g = new MdnsCache({ now: clock });
  t = 1_000_000;
  g.ingest(resp(named(n, { type: 'A', address: '1.1.1.1' }, 100)));
  t += 80_000;
  g.ingest(resp(named(n, { type: 'A', address: '1.1.1.1' }, 0)));
  assert.equal(g.refreshDue().length, 1, 'a record on its way out is still asked about');
});

test('only responses are cached', () => {
  const c = new MdnsCache({ now: clock });
  assert.deepEqual(c.ingest({ ...up(svc), response: false }), []);
  assert.equal(c.services().length, 0);
});

// ------------------------------------------------------------------ SSDP

const raw1 = (...lines: string[]) => Buffer.from(lines.join('\r\n') + '\r\n\r\n');
const NOTE = ['NOTIFY * HTTP/1.1', 'HOST: 239.255.255.250:1900'];

test('M-SEARCH is written byte for byte and read back; MX is 1 to 5 when writing and capped to 5 when reading', () => {
  assert.equal(msearch('ssdp:all').toString(), 'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n');
  for (const mx of [1, 5]) assert.doesNotThrow(() => msearch('x', mx));
  for (const mx of [0, 6, 1.5, Number.NaN, -1]) assert.throws(() => msearch('x', mx), /MX is 1 to 5/);
  for (const bad of ['a\r', 'a\n', 'a\0']) {
    assert.throws(() => msearch(bad), /ST has a line break/);
    assert.throws(() => msearch('x', 2, bad), /USER-AGENT has a line break/);
  }
  const p = (mx: string) => parseSsdp(raw1('M-SEARCH * HTTP/1.1', 'MAN: "ssdp:discover"', `MX: ${mx}`, 'ST: a'));
  assert.deepEqual(p('1'), { kind: 'm-search', st: 'a', mx: 1 });
  assert.equal((p('5') as { mx: number }).mx, 5);
  assert.equal((p('6') as { mx: number }).mx, 5);
  for (const bad of ['0', '-1', '1.5', 'abc', '']) assert.throws(() => p(bad), /MX|missing/, bad);
  assert.throws(() => p('0'), /whole number of seconds/);
  assert.throws(() => parseSsdp(raw1('M-SEARCH * HTTP/1.1', 'MAN: "ssdp:discover"', 'ST: a')), /MX header is missing/);
  assert.throws(() => parseSsdp(raw1('M-SEARCH * HTTP/1.1', 'MAN: "ssdp:discover"', 'MX: 1')), /ST header is missing/);
  assert.throws(() => parseSsdp(raw1('M-SEARCH * HTTP/1.1', 'MX: 1', 'ST: a')), /MAN header is missing/);
  assert.equal('userAgent' in parseSsdp(raw1('m-search * http/1.1', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: a')), false, 'the start line is case-insensitive and USER-AGENT is optional');
  assert.equal((parseSsdp(raw1('M-SEARCH * HTTP/1.1', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: a', 'User-Agent: ua')) as { userAgent: string }).userAgent, 'ua');
});

test('NOTIFY and search responses are written byte for byte', () => {
  assert.equal(notify(alive).toString(), ['NOTIFY * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'CACHE-CONTROL: max-age=1800', `LOCATION: ${alive.location}`, `NT: ${alive.nt}`, 'NTS: ssdp:alive', `SERVER: ${alive.server}`, `USN: ${alive.usn}`, 'BOOTID.UPNP.ORG: 3', '', ''].join('\r\n'));
  assert.equal(notify({ nts: 'ssdp:byebye', nt: 'n', usn: 'u', bootId: 0 }).toString(), ['NOTIFY * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'NT: n', 'NTS: ssdp:byebye', 'USN: u', 'BOOTID.UPNP.ORG: 0', '', ''].join('\r\n'));
  assert.equal(searchResponse({ st: 's', usn: 'u', location: 'http://h/', maxAge: 60 }).toString(), ['HTTP/1.1 200 OK', 'CACHE-CONTROL: max-age=60', 'EXT:', 'LOCATION: http://h/', 'ST: s', 'USN: u', '', ''].join('\r\n'));
  assert.ok(searchResponse({ st: 's', usn: 'u', location: 'http://h/', maxAge: 60, server: 'X/1' }).toString().includes('SERVER: X/1\r\nST: s'));
  for (const bad of ['a\r', 'a\n', 'a\0']) {
    for (const k of ['nt', 'usn', 'location', 'server'] as const) assert.throws(() => notify({ ...alive, [k]: bad }), new RegExp(`${k === 'nt' ? 'NT' : k.toUpperCase()} has a line break`));
    assert.throws(() => searchResponse({ st: 's', usn: 'u', location: bad, maxAge: 1 }), /LOCATION has a line break/);
    assert.throws(() => searchResponse({ st: bad, usn: 'u', location: 'l', maxAge: 1 }), /ST has a line break/);
    assert.throws(() => searchResponse({ st: 's', usn: bad, location: 'l', maxAge: 1 }), /USN has a line break/);
    assert.throws(() => searchResponse({ st: 's', usn: 'u', location: 'l', maxAge: 1, server: bad }), /SERVER has a line break/);
  }
  assert.throws(() => notify({ ...alive, maxAge: 0 }), /LOCATION and a max-age/);
  assert.throws(() => notify({ nts: 'ssdp:update', nt: 'n', usn: 'u', maxAge: 5 }), /LOCATION and a max-age/);
  assert.doesNotThrow(() => notify({ nts: 'ssdp:update', nt: 'n', usn: 'u', maxAge: 5, location: 'http://h/' }));
});

test('max-age is found in a CACHE-CONTROL value only as a whole directive of at most nine digits', () => {
  const resp1 = (cc: string) => parseSsdp(raw1('HTTP/1.1 200 OK', `CACHE-CONTROL: ${cc}`, 'ST: s', 'USN: u', 'LOCATION: http://h/'));
  assert.equal((resp1('max-age=1800') as { maxAge: number }).maxAge, 1800);
  assert.equal((resp1('public, max-age = 60, must-revalidate') as { maxAge: number }).maxAge, 60);
  assert.equal((resp1('MAX-AGE=7') as { maxAge: number }).maxAge, 7);
  assert.equal((resp1('max-age=0') as { maxAge: number }).maxAge, 0);
  assert.equal((resp1('max-age=123456789') as { maxAge: number }).maxAge, 123456789);
  for (const bad of ['max-age=1234567890', 'max-age=abc', 'xmax-age=5', 's-maxage=5', 'max-age=5x', 'max-age=', 'no-cache']) assert.throws(() => resp1(bad), /max-age/, bad);
  assert.throws(() => parseSsdp(raw1('HTTP/1.1 200 OK', 'ST: s', 'USN: u', 'LOCATION: http://h/')), /needs CACHE-CONTROL max-age/);
});

test('NOTIFY reading: required headers, the three subtypes, BOOTID digits only, SERVER optional', () => {
  const n = (...extra: string[]) => parseSsdp(raw1(...NOTE, ...extra));
  const base = ['NT: a', 'USN: u'];
  assert.deepEqual(n(...base, 'NTS: ssdp:byebye'), { kind: 'notify', nts: 'ssdp:byebye', nt: 'a', usn: 'u' });
  assert.deepEqual(n(...base, 'NTS: ssdp:alive', 'CACHE-CONTROL: max-age=5', 'LOCATION: http://h/', 'SERVER: s', 'BOOTID.UPNP.ORG: 12'), { kind: 'notify', nts: 'ssdp:alive', nt: 'a', usn: 'u', location: 'http://h/', maxAge: 5, server: 's', bootId: 12 });
  assert.equal((n(...base, 'NTS: ssdp:update', 'CACHE-CONTROL: max-age=5', 'LOCATION: http://h/') as { nts: string }).nts, 'ssdp:update');
  for (const boot of ['x', '-1', '1.5', '']) assert.equal('bootId' in n(...base, 'NTS: ssdp:byebye', `BOOTID.UPNP.ORG: ${boot}`), false, boot);
  assert.equal((n(...base, 'NTS: ssdp:byebye', 'BOOTID.UPNP.ORG: 0') as { bootId: number }).bootId, 0);
  assert.throws(() => n(...base, 'NTS: ssdp:alive', 'LOCATION: http://h/'), /needs CACHE-CONTROL max-age and LOCATION/);
  assert.throws(() => n(...base, 'NTS: ssdp:alive', 'CACHE-CONTROL: max-age=5'), /needs CACHE-CONTROL max-age and LOCATION/);
  assert.throws(() => n('NT: a', 'NTS: ssdp:byebye'), /USN header is missing/);
  assert.throws(() => n('USN: u', 'NTS: ssdp:byebye'), /NT header is missing/);
  assert.throws(() => n(...base), /NTS header is missing/);
  assert.throws(() => n(...base, 'NTS: ssdp:wat'), /NTS ssdp:wat is not known/);
  assert.throws(() => n(...base, `NTS: ${'x'.repeat(50)}`), (e: unknown) => e instanceof DiscoveryError && e.message.includes('x'.repeat(20)) && !e.message.includes('x'.repeat(21)));
});

test('search responses: status line, required headers, optional SERVER', () => {
  const ok = ['CACHE-CONTROL: max-age=5', 'ST: s', 'USN: u', 'LOCATION: http://h/'];
  assert.deepEqual(parseSsdp(raw1('HTTP/1.1 200 OK', ...ok)), { kind: 'response', st: 's', usn: 'u', location: 'http://h/', maxAge: 5 });
  assert.equal((parseSsdp(raw1('http/1.1 200 ok', ...ok, 'SERVER: x')) as { server: string }).server, 'x');
  for (const i of [1, 2, 3]) assert.throws(() => parseSsdp(raw1('HTTP/1.1 200 OK', ...ok.filter((_, j) => j !== i))), /header is missing/);
  assert.throws(() => parseSsdp(raw1('HTTP/1.1 404 Not Found', ...ok)), /not an M-SEARCH, NOTIFY or search response/);
  assert.throws(() => parseSsdp(raw1('HTTP/1.1 200 OK extra', ...ok)), DiscoveryError);
  assert.throws(() => parseSsdp(raw1('XNOTIFY * HTTP/1.1', ...NOTE)), DiscoveryError);
  assert.throws(() => parseSsdp(raw1('NOTIFY * HTTP/1.1 ')), DiscoveryError);
  assert.throws(() => parseSsdp(Buffer.alloc(0)), DiscoveryError);
});

test('SSDP framing: exactly 1500 bytes, at most 40 headers, a blank line ends the headers, odd lines and duplicates are refused', () => {
  const head = ['NOTIFY * HTTP/1.1', 'NT: a', 'NTS: ssdp:byebye', 'USN: u'];
  const pad = (n: number) => Buffer.from([...head, `X: ${'y'.repeat(n)}`].join('\r\n') + '\r\n\r\n');
  const exact = pad(1500 - pad(0).length);
  assert.equal(exact.length, 1500);
  assert.equal(parseSsdp(exact).kind, 'notify');
  assert.throws(() => parseSsdp(pad(1500 - pad(0).length + 1)), /1500/);
  const many = (n: number) => raw1(...head, ...Array.from({ length: n - 3 }, (_, i) => `X${i}: 1`));
  assert.equal(parseSsdp(many(40)).kind, 'notify');
  assert.throws(() => parseSsdp(many(41)), /too many/);
  assert.equal(parseSsdp(Buffer.from([...head].join('\r\n') + '\r\n\r\nthis: is a body\r\nNT: again')).kind, 'notify', 'nothing after the blank line is a header');
  assert.equal(parseSsdp(Buffer.from(head.join('\r\n'))).kind, 'notify', 'a missing blank line is tolerated');
  assert.throws(() => parseSsdp(raw1(...head, ':novalue')), /not valid/);
  assert.throws(() => parseSsdp(raw1(...head, 'a\tb: c')), /not valid/);
  assert.throws(() => parseSsdp(raw1(...head, 'X: a\tb')), /not valid/);
  assert.throws(() => parseSsdp(raw1(...head, 'X: a\nHOST: evil')), /not valid/, 'a lone line feed hides a second header');
  assert.throws(() => parseSsdp(raw1(...head, 'X: a\0b')), /not valid/);
  assert.throws(() => parseSsdp(raw1(...head, 'x: 1', 'X: 2')), /header x appears twice/);
  assert.equal(parseSsdp(raw1(...head, ' X : 1')).kind, 'notify', 'keys are trimmed');
  assert.equal(parseSsdp(raw1('NOTIFY * HTTP/1.1', ' nt : a ', 'NTS: ssdp:byebye', 'USN: u')).kind, 'notify');
  assert.equal(parseSsdp(raw1('NOTIFY * HTTP/1.1', 'NT:a', 'NTS:ssdp:byebye', 'USN:u')).kind, 'notify');
  assert.throws(() => parseSsdp(raw1('NOTIFY * HTTP/1.1', 'NT: ', 'NTS: ssdp:byebye', 'USN: u')), /NT header is missing/);
});

test('a LOCATION is checked at its edges: scheme, credentials of either kind, host spelling, ports and IPv6', () => {
  assert.equal(checkLocation('https://192.168.1.5/x', '192.168.1.5').protocol, 'https:');
  assert.equal(checkLocation('HTTP://192.168.1.5:80/x', '192.168.1.5').hostname, '192.168.1.5');
  assert.equal(checkLocation('http://[FE80::1]:8080/', 'FE80::1').hostname, '[fe80::1]');
  assert.throws(() => checkLocation('ftp://192.168.1.5/', '192.168.1.5'), /must be http or https/);
  assert.throws(() => checkLocation('http://u@192.168.1.5/', '192.168.1.5'), /no credentials/);
  assert.throws(() => checkLocation('http://:p@192.168.1.5/', '192.168.1.5'), /no credentials/);
  assert.throws(() => checkLocation('http://192.168.1.5.evil.example/', '192.168.1.5'), /different machine/);
  assert.throws(() => checkLocation('http://192.168.1.5@evil.example/', '192.168.1.5'), /no credentials/);
  assert.throws(() => checkLocation('http://[fe80::2]/', 'fe80::1'), /different machine/);
  assert.throws(() => checkLocation('http://localhost/', '127.0.0.1'), /different machine/);
  assert.throws(() => checkLocation('', '1.1.1.1'), /not a URL/);
});

test('the SSDP cache: what it keeps for a notice and for a response, and when it ignores something', () => {
  const c = new SsdpCache({ now: clock });
  assert.deepEqual(c.ingest({ kind: 'notify', nts: 'ssdp:byebye', nt: 'n', usn: 'unknown' }, sender), { kind: 'ignored', usn: 'unknown' });
  assert.deepEqual(c.ingest({ kind: 'notify', nts: 'ssdp:update', nt: 'n', usn: 'u', maxAge: 5 }, sender), { kind: 'ignored' });
  assert.deepEqual(c.ingest({ kind: 'notify', nts: 'ssdp:update', nt: 'n', usn: 'u', location: 'http://192.168.1.5/' }, sender), { kind: 'ignored' });
  assert.deepEqual(c.ingest({ kind: 'notify', nts: 'ssdp:alive', nt: 'n', usn: 'u', location: '', maxAge: 5 }, sender), { kind: 'ignored' });
  assert.equal(c.find().length, 0);
  assert.deepEqual(c.ingest({ kind: 'response', st: 'upnp:rootdevice', usn: 'u1', location: 'http://192.168.1.5/d', maxAge: 60, server: 'S' }, sender), { kind: 'added', usn: 'u1' });
  assert.deepEqual(c.find(), [{ usn: 'u1', nt: 'upnp:rootdevice', location: 'http://192.168.1.5/d', server: 'S', seenAt: t, expiresAt: t + 60_000 }]);
  c.ingest({ kind: 'notify', nts: 'ssdp:alive', nt: 'n2', usn: 'u0', location: 'http://192.168.1.5/e', maxAge: 10, bootId: 0 }, sender);
  assert.deepEqual(c.find().map((d) => d.usn), ['u0', 'u1'], 'sorted by USN');
  assert.deepEqual(c.find().find((d) => d.usn === 'u0'), { usn: 'u0', nt: 'n2', location: 'http://192.168.1.5/e', seenAt: t, expiresAt: t + 10_000, bootId: 0 });
  assert.deepEqual(c.ingest({ kind: 'notify', nts: 'ssdp:alive', nt: 'n2', usn: 'u0', location: 'http://192.168.1.5/e', maxAge: 0 }, sender), { kind: 'updated', usn: 'u0' });
  assert.deepEqual(c.find().map((d) => d.usn), ['u1'], 'max-age 0 is gone at once');
  c.ingest({ kind: 'response', st: 's', usn: 'big', location: 'http://192.168.1.5/', maxAge: 10_000_000 }, sender);
  t += 86_399_000;
  assert.equal(c.find('s').length, 1);
  t += 1000;
  assert.equal(c.find('s').length, 0, 'a day is the longest a device is believed');
  assert.deepEqual(c.expire().sort(), ['big', 'u0', 'u1']);
});

test('the SSDP cache keeps entries until exactly their expiry, and find matches targets exactly', () => {
  const c = new SsdpCache({ now: clock });
  c.ingest({ kind: 'notify', nts: 'ssdp:alive', nt: 'upnp:rootdevice', usn: 'a', location: 'http://192.168.1.5/', maxAge: 10 }, sender);
  c.ingest({ kind: 'notify', nts: 'ssdp:alive', nt: 'urn:x', usn: 'b', location: 'http://192.168.1.5/', maxAge: 10 }, sender);
  assert.deepEqual(c.find('upnp:rootdevice').map((d) => d.usn), ['a']);
  assert.deepEqual(c.find('urn:x').map((d) => d.usn), ['b']);
  assert.deepEqual(c.find('ssdp:all').map((d) => d.usn), ['a', 'b']);
  assert.deepEqual(c.find('urn:y'), []);
  t += 9999;
  assert.equal(c.find().length, 2);
  assert.deepEqual(c.expire(), []);
  t += 1;
  assert.equal(c.find().length, 0, 'gone at exactly max-age');
  assert.deepEqual(c.expire(), ['a', 'b']);
  assert.deepEqual(c.expire(), []);
});

test('allowOtherHosts accepts another host but still wants an http(s) URL with an address on an IPv4 or IPv6 sender', () => {
  const c = new SsdpCache({ now: clock, allowOtherHosts: true });
  const r = (location: string, from: string) => c.ingest({ kind: 'response', st: 's', usn: location, location, maxAge: 5 }, from);
  assert.equal(r('http://10.9.9.9:8080/d.xml?x=1', '192.168.1.5').kind, 'added');
  assert.equal(r('https://example.test/d', 'fe80::9').kind, 'added');
  assert.equal(r('http://[2001:db8::1]/d', '192.168.1.5').kind, 'added');
  assert.throws(() => r('ftp://10.9.9.9/d', '192.168.1.5'), /http/);
  assert.throws(() => r('http://:pw@10.9.9.9/d', '192.168.1.5'), /credentials/);
});

test('which targets a device answers, and with what', () => {
  const types = ['urn:a', 'urn:b'];
  assert.deepEqual(matchesSearch('ssdp:all', 'abc', types), ['uuid:abc', 'upnp:rootdevice', 'urn:a', 'urn:b']);
  assert.deepEqual(matchesSearch('ssdp:all', 'abc', []), ['uuid:abc', 'upnp:rootdevice']);
  assert.deepEqual(matchesSearch('uuid:other', 'abc', types), []);
  assert.deepEqual(matchesSearch('uuid:abc', 'abc', ['uuid:abc']), ['uuid:abc']);
  assert.deepEqual(matchesSearch('urn:a', 'abc', types), ['urn:a']);
  assert.deepEqual(matchesSearch('urn:c', 'abc', types), []);
  assert.deepEqual(matchesSearch('abc', 'abc', types), []);
});

// ------------------------------------------------------------------ a few edges found by re-reading the survivors

test('the SSDP start line must be exactly one of the three forms', () => {
  const notifyHeaders = ['NT: a', 'NTS: ssdp:byebye', 'USN: u'];
  const searchHeaders = ['MAN: "ssdp:discover"', 'MX: 1', 'ST: a'];
  const respHeaders = ['CACHE-CONTROL: max-age=5', 'ST: s', 'USN: u', 'LOCATION: http://h/'];
  for (const [start, headers] of [['NOTIFY * HTTP/1.1', notifyHeaders], ['M-SEARCH * HTTP/1.1', searchHeaders], ['HTTP/1.1 200 OK', respHeaders]] as const) {
    assert.doesNotThrow(() => parseSsdp(raw1(start, ...headers)), start);
    for (const bad of [`X${start}`, `${start} `, `${start}X`, ` ${start}`]) assert.throws(() => parseSsdp(raw1(bad, ...headers)), /not an M-SEARCH, NOTIFY or search response/, JSON.stringify(bad));
  }
  assert.throws(() => parseSsdp(Buffer.from('\r\n\r\nNOTIFY * HTTP/1.1\r\nNT: a\r\nNTS: ssdp:byebye\r\nUSN: u\r\n\r\n')), /not an M-SEARCH, NOTIFY or search response/, 'a blank first line is not a start line');
});

test('notices without a boot id write and read none, and the cache stores none', () => {
  const noBoot = { nts: 'ssdp:alive' as const, nt: 'n', usn: 'u', location: 'http://192.168.1.5/', maxAge: 60 };
  assert.equal(notify(noBoot).toString(), ['NOTIFY * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'CACHE-CONTROL: max-age=60', 'LOCATION: http://192.168.1.5/', 'NT: n', 'NTS: ssdp:alive', 'USN: u', '', ''].join('\r\n'));
  const c = new SsdpCache({ now: clock });
  c.ingest(parseSsdp(notify(noBoot)), sender);
  assert.deepEqual(Object.keys(c.find()[0]!).sort(), ['expiresAt', 'location', 'nt', 'seenAt', 'usn']);
});

test('NSEC bitmaps: several windows are read window by window, and types above 255 are not written', () => {
  const body = (parts: number[]) => raw(47, Buffer.from([0, ...parts]));
  assert.deepEqual(dec1(body([0, 1, 0x40, 1, 1, 0x80])), { type: 'NSEC', next: [], types: [1, 256] });
  const nsec = (types: number[]) => enc({ name: ['h'], ttl: 1, data: { type: 'NSEC', next: ['n'], types } });
  assert.deepEqual(dec1(nsec([256])), { type: 'NSEC', next: ['n'], types: [] });
  assert.deepEqual(dec1(nsec([255, 256, 1])), { type: 'NSEC', next: ['n'], types: [1, 255] });
});

test('reading errors say what went wrong', () => {
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([1, 0x61])])), /a name runs off the end of the message/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([3, 0x61, 0x62])])), /a name label runs off the end of the message/);
  assert.throws(() => decodeMessage(Buffer.concat([HEAD(1, 0), Buffer.from([1, 0x61, 0, 0, 1])])), /the message ends too soon/);
  assert.throws(() => decodeMessage(raw(1, Buffer.from([1, 2, 3, 4])).subarray(0, -2)), /the message ends too soon/);
});

test('answers: a response is never answered, goodbyes are authoritative responses, one unmatched unicast question does not turn a multicast answer into a unicast one', () => {
  const asResponse = decodeMessage(encodeMessage({ id: 0, response: true, questions: [{ name: ['_ipp', '_tcp', 'local'], type: 'PTR' }], answers: [] }));
  assert.equal(answerQuery(asResponse, [svc]), undefined);
  const g = decodeMessage(goodbye(svc));
  assert.equal(g.response, true);
  assert.equal(g.authoritative, true);
  const two = decodeMessage(encodeMessage({ id: 0, response: false, questions: [{ name: ['nothing', 'local'], type: 'A', unicast: true }, { name: ['_ipp', '_tcp', 'local'], type: 'PTR' }], answers: [] }));
  assert.equal(answerQuery(two, [svc])!.unicast, false);
});

test('the cache: expiring keeps live records, unflagged records do not retire each other, and a TXT on a host name is not an address', () => {
  const c = new MdnsCache({ now: clock });
  c.ingest(up(svc));
  assert.deepEqual(c.expire(), []);
  assert.equal(c.services().length, 1, 'expire() keeps what is alive');
  t += 5000;
  const h = ['printer', 'local'];
  c.ingest(resp(named(h, { type: 'A', address: '10.0.0.7' }, 100), named(h, { type: 'TXT', strings: [Buffer.from('x')] }, 100)));
  t += 5000;
  c.ingest(resp(named(h, { type: 'A', address: '10.0.0.8' }, 100)));
  t += 5000;
  assert.deepEqual(c.services()[0]!.addresses, ['10.0.0.7', '10.0.0.8', '192.168.1.20', 'fe80::1'].sort(), 'records without the flush bit all stay, and the TXT is no address');
});

test('a LOCATION with only a user name is refused too, and an NSEC name may not run one byte into the next record', () => {
  const c = new SsdpCache({ now: clock, allowOtherHosts: true });
  const n = (location: string) => ({ kind: 'response' as const, st: 's', usn: 'u', location, maxAge: 5 });
  assert.throws(() => c.ingest(n('http://user@10.9.9.9/d'), sender), /credentials/);
  assert.throws(() => c.ingest(n('http://:pw@10.9.9.9/d'), sender), /credentials/);
  const strict = new SsdpCache({ now: clock });
  assert.throws(() => strict.ingest(n('http://user@192.168.1.5/d'), sender), /credentials/);
  const record = (type: number, data: Buffer, name: Buffer) => Buffer.concat([name, u16(type), u16(1), u32(1), u16(data.length), data]);
  const msg = Buffer.concat([Buffer.from([0, 0, 0x80, 0, 0, 0, 0, 2, 0, 0, 0, 0]), record(47, Buffer.from([1, 0x6e]), Buffer.from([1, 0x61, 0])), record(1, Buffer.from([1, 2, 3, 4]), Buffer.from([0]))]);
  assert.throws(() => decodeMessage(msg), /NSEC/);
  const fixed = Buffer.concat([Buffer.from([0, 0, 0x80, 0, 0, 0, 0, 2, 0, 0, 0, 0]), record(47, Buffer.from([1, 0x6e, 0]), Buffer.from([1, 0x61, 0])), record(1, Buffer.from([1, 2, 3, 4]), Buffer.from([0]))]);
  assert.deepEqual(decodeMessage(fixed).answers.map((a) => a.data.type), ['NSEC', 'A']);
});

test('max-age and BOOTID stop at 2^31-1 seconds', () => {
  assert.doesNotThrow(() => notify({ ...alive, maxAge: 0x7fffffff, bootId: 0x7fffffff }));
  assert.throws(() => notify({ ...alive, maxAge: 0x80000000 }), /max-age/);
  assert.throws(() => notify({ ...alive, bootId: 0x80000000 }), /BOOTID/);
  assert.throws(() => searchResponse({ st: 'a', usn: 'b', location: 'http://h/', maxAge: 0x80000000 }), /max-age/);
});
