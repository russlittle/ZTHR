import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExifError, ExifLimitError, exifOf, find, formatExposure, inferTakenAt, merge, normaliseCamera, parseIptc, parseTiff, parseXmp, read, withoutLocation } from './index.ts';

// A JPEG written by Pillow 12.3 (big-endian EXIF) from known values: the ground truth is what was put in.
const PILLOW_JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4QJgRXhpZgAATU0AKgAAAAgACQEPAAIAAAAGAAAAegEQAAIAAAAVAAAAgAESAAMAAAABAAYAAAExAAIAAAAIAAAAlgEyAAIAAAAUAAAAngE7AAIAAAALAAAAsoKYAAIAAAANAAAAvodpAAQAAAABAAAAzIglAAQAAAABAAABlgAAAABDYW5vbgBDYW5vbiBFT1MgNUQgTWFyayBJVgAAR2VuIDEuMAAyMDI0OjA3OjA0IDE4OjMwOjE1AEFuYSBBcnRpc3QAAChjKSBBbmEgMjAyNAAAAAqCmgAFAAAAAQAAAUqCnQAFAAAAAQAAAVKIJwADAAAAAQGQAACQAwACAAAAFAAAAVqQEQACAAAABwAAAW6SCQADAAAAAQAQAACSCgAFAAAAAQAAAXagAgADAAAAAQAIAACgAwADAAAAAQAIAACkNAACAAAAGAAAAX4AAAAAAAAAAQAAAPoAAAAOAAAABTIwMjQ6MDc6MDQgMTg6MzA6MTUAKzAyOjAwAAAAAABVAAAAAUVGMjQtNzBtbSBmLzIuOEwgSUkgVVNNAAAIAAEAAgAAAAJOAAAAAAIABQAAAAMAAAH8AAMAAgAAAAJFAAAAAAQABQAAAAMAAAIUAAUAAQAAAAEAAAAAAAYABQAAAAEAAAIsAAcABQAAAAMAAAI0AB0AAgAAAAsAAAJMAAAAAAAAADAAAAABAAAAMwAAAAEAAALrAAAAGQAAAAIAAAABAAAAFQAAAAEAAADJAAAAGQAAACMAAAABAAAAEAAAAAEAAAAeAAAAAQAAAAkAAAABMjAyNDowNzowNAAA/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/9sAQwEJCQkMCwwYDQ0YMiEcITIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8A8BooopiP/9k=', 'base64');

type V = { tag: number; type: number; v: number[] | string | Buffer };
const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const rat = (...pairs: [number, number][]): V['v'] => pairs.flat();
/** Builds a TIFF block: IFD0 (with pointers to the Exif and GPS IFDs when given), and an optional IFD1. */
function tiff(le: boolean, ifd0: V[], exif?: V[], gps?: V[], ifd1?: V[]): Buffer {
  const w16 = (b: Buffer, o: number, n: number) => (le ? b.writeUInt16LE(n, o) : b.writeUInt16BE(n, o));
  const w32 = (b: Buffer, o: number, n: number) => (le ? b.writeUInt32LE(n >>> 0, o) : b.writeUInt32BE(n >>> 0, o));
  const ptr = (tag: number): V => ({ tag, type: 4, v: [0] });
  const lists = [{ name: 'ifd0', es: [...ifd0, ...(exif ? [ptr(0x8769)] : []), ...(gps ? [ptr(0x8825)] : [])] }, ...(exif ? [{ name: 'exif', es: exif }] : []), ...(gps ? [{ name: 'gps', es: gps }] : []), ...(ifd1 ? [{ name: 'ifd1', es: ifd1 }] : [])];
  const offs: Record<string, number> = {};
  let p = 8;
  for (const l of lists) {
    offs[l.name] = p;
    p += 2 + l.es.length * 12 + 4;
  }
  const parts: Buffer[] = [];
  const head = Buffer.alloc(p);
  head.write(le ? 'II' : 'MM', 0, 'latin1');
  w16(head, 2, 42);
  w32(head, 4, 8);
  let data = p;
  for (let li = 0; li < lists.length; li++) {
    const l = lists[li]!;
    let o = offs[l.name]!;
    w16(head, o, l.es.length);
    o += 2;
    for (const e of l.es) {
      let bytes: Buffer;
      let count: number;
      if (typeof e.v === 'string') {
        bytes = Buffer.from(e.v + '\0', 'latin1');
        count = bytes.length;
      } else if (Buffer.isBuffer(e.v)) {
        bytes = e.v;
        count = e.type === 2 || e.type === 7 || e.type === 1 ? bytes.length : bytes.length / SIZE[e.type]!;
      } else if (e.tag === 0x8769 || e.tag === 0x8825) {
        bytes = Buffer.alloc(4);
        w32(bytes, 0, offs[e.tag === 0x8769 ? 'exif' : 'gps']!);
        count = 1;
      } else {
        const n = e.type === 5 || e.type === 10 ? e.v.length / 2 : e.v.length;
        const unit = e.type === 5 || e.type === 10 ? 4 : SIZE[e.type]!;
        bytes = Buffer.alloc(n * (e.type === 5 || e.type === 10 ? 8 : unit));
        e.v.forEach((x, i) => {
          if (unit === 1) bytes[i] = x;
          else if (unit === 2) w16(bytes, i * 2, x);
          else w32(bytes, i * 4, x);
        });
        count = n;
      }
      w16(head, o, e.tag);
      w16(head, o + 2, e.type);
      w32(head, o + 4, count);
      if (bytes.length <= 4) bytes.copy(head, o + 8);
      else {
        w32(head, o + 8, data);
        parts.push(bytes);
        data += bytes.length;
        if (bytes.length % 2) (parts.push(Buffer.alloc(1)), data++);
      }
      o += 12;
    }
    w32(head, o, l.name === 'ifd0' && ifd1 ? offs['ifd1']! : 0);
  }
  return Buffer.concat([head, ...parts]);
}
const A = (tag: number, s: string): V => ({ tag, type: 2, v: s });
const S = (tag: number, ...v: number[]): V => ({ tag, type: 3, v });
const L = (tag: number, ...v: number[]): V => ({ tag, type: 4, v });
const R = (tag: number, ...pairs: [number, number][]): V => ({ tag, type: 5, v: rat(...pairs) });
const ex = (b: Buffer, o = {}) => exifOf(parseTiff(b), o);
const seg = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
const jpeg = (...segs: Buffer[]) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...segs, Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9])]);
const exifSeg = (t: Buffer) => seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]));
const xmpSeg = (x: string) => seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0' + x, 'utf8'));

test('a JPEG written by Pillow reads back to the values it was given', () => {
  const m = read(PILLOW_JPEG);
  const e = m.exif!;
  assert.deepEqual([e.make, e.model, e.camera], ['Canon', 'Canon EOS 5D Mark IV', 'Canon EOS 5D Mark IV']);
  assert.deepEqual([e.orientation, e.software, e.artist, e.copyright], [6, 'Gen 1.0', 'Ana Artist', '(c) Ana 2024']);
  assert.deepEqual([e.exposure, e.fNumber, e.iso, e.focalLength, e.lens, e.width, e.height], ['1/250', 2.8, 400, 85, 'EF24-70mm f/2.8L II USM', 8, 8]);
  assert.deepEqual(e.flash, { fired: false, raw: 16 });
  assert.deepEqual(e.takenAt, { local: '2024-07-04T18:30:15', offset: '+02:00', utc: '2024-07-04T16:30:15.000Z', source: 'offset-tag' });
  assert.ok(Math.abs(e.gps!.lat - (48 + 51 / 60 + 29.88 / 3600)) < 1e-9);
  assert.ok(Math.abs(e.gps!.lon - (2 + 21 / 60 + 8.04 / 3600)) < 1e-9);
  assert.deepEqual([e.gps!.alt, e.gps!.time], [35, '2024-07-04T16:30:09.000Z']);
  assert.deepEqual(m.warnings, []);
  assert.equal(e.bodySerial, undefined);
});

test('little-endian and big-endian files with the same values read the same', () => {
  const build = (le: boolean) => tiff(le, [A(0x010f, 'NIKON CORPORATION'), A(0x0110, 'NIKON D850'), S(0x0112, 3)], [R(0x829a, [1, 2000]), R(0x829d, [4, 1]), S(0x8827, 64), A(0x9003, '2023:12:31 23:59:59'), R(0x920a, [200, 1])], [A(1, 'S'), R(2, [33, 1], [51, 1], [0, 1]), A(3, 'W'), R(4, [70, 1], [0, 1], [0, 1])]);
  const a = ex(build(true));
  const b = ex(build(false));
  assert.deepEqual(a, b);
  assert.deepEqual([a.camera, a.exposure, a.fNumber, a.iso, a.orientation], ['Nikon D850', '1/2000', 4, 64, 3]);
  assert.deepEqual([a.gps!.lat, a.gps!.lon], [-33.85, -70]);
});

test('capture time: the offset tag, else GPS against the camera clock, else no zone claimed; bad dates refused', () => {
  assert.deepEqual(inferTakenAt('2024:07:04 18:30:15', '+02:00', undefined), { local: '2024-07-04T18:30:15', offset: '+02:00', utc: '2024-07-04T16:30:15.000Z', source: 'offset-tag' });
  assert.equal(inferTakenAt('2024:07:04 18:30:15', '-05:30', undefined)!.utc, '2024-07-05T00:00:15.000Z');
  const gps = (s: string) => inferTakenAt('2024:07:04 18:30:15', undefined, s);
  assert.deepEqual(gps('2024-07-04T16:30:09.000Z'), { local: '2024-07-04T18:30:15', offset: '+02:00', utc: '2024-07-04T16:30:15.000Z', source: 'gps' });
  assert.equal(gps('2024-07-04T16:34:00.000Z')!.source, 'gps', 'a camera clock four minutes off still gives the zone');
  assert.equal(gps('2024-07-04T16:37:30.000Z')!.source, 'none', 'seven and a half minutes off fits no zone');
  assert.equal(inferTakenAt('2024:07:04 12:00:00', undefined, '2024-07-04T06:30:00.000Z')!.offset, '+05:30');
  assert.equal(gps('2024-07-03T16:30:09.000Z')!.source, 'none', 'a day off is not a zone');
  assert.equal(inferTakenAt('2024:07:04 18:30:15', '+25:00', undefined)!.source, 'none', 'an offset beyond 14 hours is ignored');
  assert.equal(inferTakenAt('2024:07:04 18:30:15', 'junk', undefined)!.source, 'none');
  for (const bad of ['0000:00:00 00:00:00', '2024:13:01 00:00:00', '2024:02:30 00:00:00', '2024:07:04 24:00:00', '2024-07-04 18:30:15 ', '', undefined]) assert.equal(inferTakenAt(bad, undefined, undefined), undefined, String(bad));
  assert.equal(inferTakenAt('2024:02:29 12:00:00', undefined, undefined)!.local, '2024-02-29T12:00:00');
});

test('floats stored in place of rationals are read; NaN and Infinity are absent', () => {
  const f = Buffer.alloc(8);
  f.writeDoubleBE(0.004);
  const g = Buffer.alloc(4);
  g.writeFloatBE(Infinity);
  const e = ex(tiff(false, [], [{ tag: 0x829a, type: 12, v: f }, { tag: 0x829d, type: 11, v: g }]));
  assert.deepEqual([e.exposure, e.fNumber], ['1/250', undefined]);
});

test('rationals with a zero denominator are absent, never NaN or Infinity', () => {
  const e = ex(tiff(false, [], [R(0x829a, [1, 0]), R(0x829d, [0, 0]), R(0x920a, [5, 0]), S(0x8827, 0)]));
  assert.deepEqual([e.exposureTime, e.exposure, e.fNumber, e.focalLength, e.iso], [undefined, undefined, undefined, undefined, undefined]);
  const g = ex(tiff(false, [], undefined, [A(1, 'N'), R(2, [1, 0], [0, 1], [0, 1]), A(3, 'E'), R(4, [1, 1], [0, 1], [0, 1])]));
  assert.equal(g.gps, undefined);
  assert.ok(g.warnings.some((w) => /coordinates are missing or not valid/.test(w)));
});

test('GPS: signs, altitude below sea level, no-fix 0,0, and out-of-range values', () => {
  const g = (latRef: string, lat: [number, number][], lonRef: string, lon: [number, number][], more: V[] = []) => ex(tiff(false, [], undefined, [A(1, latRef), R(2, ...lat), A(3, lonRef), R(4, ...lon), ...more])).gps;
  const D = (d: number, m = 0, s = 0): [number, number][] => [[d, 1], [m, 1], [s, 1]];
  assert.deepEqual([g('N', D(10, 30), 'E', D(20, 15))!.lat, g('N', D(10, 30), 'E', D(20, 15))!.lon], [10.5, 20.25]);
  assert.deepEqual([g('S', D(10, 30), 'W', D(20, 15))!.lat, g('S', D(10, 30), 'W', D(20, 15))!.lon], [-10.5, -20.25]);
  assert.equal(g('N', D(10), 'E', D(20), [{ tag: 5, type: 1, v: [1] }, R(6, [4300, 10])])!.alt, -430, 'AltitudeRef 1 is below sea level');
  assert.equal(g('N', D(0), 'E', D(0)), undefined, 'a camera with no fix writes 0,0');
  assert.equal(g('N', D(91), 'E', D(0, 1)), undefined, 'latitude beyond 90');
  assert.equal(g('N', D(10), 'E', D(181)), undefined, 'longitude beyond 180');
  assert.equal(g('N', D(10, 60), 'E', D(20)), undefined, '60 minutes is not valid');
  assert.equal(g('N', D(10, 0, 60), 'E', D(20)), undefined, '60 seconds is not valid');
  assert.equal(g('X', D(10), 'E', D(20)), undefined, 'no usable hemisphere');
  assert.equal(g('N', [[1, 1], [0, 1]], 'E', D(20)), undefined, 'two values instead of three');
  const t = g('N', D(10), 'E', D(20), [A(29, '2024:02:30'), R(7, [1, 1], [2, 1], [3, 1])]);
  assert.equal(t!.time, undefined, 'an impossible date gives no GPS time');
});

test('structural damage throws a typed error; the message says what is wrong', () => {
  const ok = tiff(false, [A(0x010f, 'X')]);
  assert.throws(() => parseTiff(Buffer.alloc(0)), ExifError);
  assert.throws(() => parseTiff(ok.subarray(0, 7)), /too short/);
  assert.throws(() => parseTiff(Buffer.concat([Buffer.from('XX'), ok.subarray(2)])), /neither II nor MM/);
  const magic = Buffer.from(ok);
  magic.writeUInt16BE(43, 2);
  assert.throws(() => parseTiff(magic), /not 42/);
  for (const off of [0, 4, 7, 0x7fffffff, ok.length - 1, ok.length]) {
    const b = Buffer.from(ok);
    b.writeUInt32BE(off, 4);
    assert.throws(() => parseTiff(b), /first IFD offset/, String(off));
  }
  assert.throws(() => parseTiff(Buffer.alloc(100), { maxFileBytes: 50 }), /too large/);
  assert.throws(() => parseTiff(Buffer.from('MM\0*\0\0\0\u0008', 'latin1')), /first IFD offset/, 'eight bytes are a whole header');
});

test('an IFD that points back at one already read is not followed again', () => {
  const b = tiff(false, [A(0x010f, 'Canon')], [S(0x8827, 100)]);
  const ifd0 = 8;
  const n = b.readUInt16BE(ifd0);
  b.writeUInt32BE(8, ifd0 + 2 + n * 12); // IFD1 pointer back to IFD0
  const t = parseTiff(b);
  assert.ok(t.warnings.some((w) => /already read/.test(w)));
  assert.equal(exifOf(t).make, 'Canon');
  const c = tiff(false, [A(0x010f, 'Canon')], [S(0x8827, 100)]);
  // the ExifIFD pointer aimed at IFD0 itself
  for (let i = 0; i < c.readUInt16BE(8); i++) if (c.readUInt16BE(10 + i * 12) === 0x8769) c.writeUInt32BE(8, 10 + i * 12 + 8);
  const u = parseTiff(c);
  assert.ok(u.warnings.some((w) => /Exif IFD: the IFD at 8 was already read/.test(w)));
  assert.equal(exifOf(u).iso, undefined);
});

test('a value that points outside the data, or is huge, is skipped; the rest of the file reads', () => {
  const b = tiff(false, [A(0x010f, 'Canon'), A(0x0110, 'EOS R5 body name that is longer than four bytes'), A(0x0131, 'Firmware')]);
  // entry 2 (model): point its value past the end
  b.writeUInt32BE(b.length + 10, 10 + 1 * 12 + 8);
  // entry 3 (software): claim 4 GiB
  b.writeUInt32BE(0xffffffff, 10 + 2 * 12 + 4);
  const e = ex(b);
  assert.deepEqual([e.make, e.model, e.software], ['Canon', undefined, undefined]);
  assert.equal(e.warnings.filter((w) => /outside the data|over the/.test(w)).length, 2);
  const low = Buffer.from(tiff(false, [A(0x010f, 'Canon'), A(0x0110, 'Some long model name here')]));
  low.writeUInt32BE(2, 10 + 12 + 8); // offset into the header
  assert.equal(ex(low).model, undefined);
  const odd = Buffer.from(tiff(false, [A(0x010f, 'Canon')]));
  odd.writeUInt16BE(99, 10 + 2);
  assert.ok(ex(odd).warnings.some((w) => /unknown type 99/.test(w)));
});

test('entry counts: a count beyond the data is cut to what fits; a flood past the limit is refused', () => {
  const b = tiff(false, [A(0x010f, 'Canon')]);
  b.writeUInt16BE(65_535, 8);
  const e = ex(b);
  assert.equal(e.make, 'Canon', 'the entries that do fit are read');
  assert.ok(e.warnings.some((w) => /65535 entries declared but only/.test(w)));
  const many = tiff(false, Array.from({ length: 300 }, (_, i) => S(0x1000 + i, 1)));
  assert.equal(parseTiff(many).ifd0.size, 300);
  assert.throws(() => parseTiff(many, { maxEntries: 100 }), ExifLimitError);
});

test('text: cut at NUL, control and bidi characters removed, long strings capped, repeated tags use the first', () => {
  const t = tiff(false, [{ tag: 0x010f, type: 2, v: Buffer.from('Can\u0000on\0', 'latin1') }, { tag: 0x0110, type: 2, v: Buffer.from(['A', String.fromCharCode(0x202e), 'B', String.fromCharCode(7), 'C\tD   E\0'].join(''), 'utf8') }, A(0x0131, 'x'.repeat(5000)), A(0x013b, 'first'), A(0x013b, 'second')]);
  const e = ex(t);
  assert.equal(e.make, 'Can');
  assert.equal(e.model, 'ABC D E');
  assert.equal(e.software!.length, 2000);
  assert.equal(e.artist, 'first');
  assert.ok(e.warnings.some((w) => /appears twice/.test(w)));
});

test('UserComment honours its character-code prefix and refuses unknown ones', () => {
  const uc = (code: string, body: Buffer): V => ({ tag: 0x9286, type: 7, v: Buffer.concat([Buffer.from(code.padEnd(8, '\0'), 'latin1'), body]) });
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.from('hello'))])).userComment, 'hello');
  assert.equal(ex(tiff(false, [], [uc('UNICODE', Buffer.from('héllo', 'utf16le').swap16())])).userComment, 'héllo');
  assert.equal(ex(tiff(true, [], [uc('UNICODE', Buffer.from('héllo', 'utf16le'))])).userComment, 'héllo');
  assert.equal(ex(tiff(false, [], [uc('\0\0\0\0\0\0\0\0', Buffer.from('plain'))])).userComment, 'plain');
  assert.equal(ex(tiff(false, [], [uc('JIS', Buffer.from('xx'))])).userComment, undefined);
  assert.equal(ex(tiff(false, [], [{ tag: 0x9286, type: 7, v: Buffer.from('short') }])).userComment, undefined);
});

test('thumbnail location is reported only when it lies inside the data; maker note is sized, not read; serials are opt-in', () => {
  const body = Buffer.alloc(64, 7);
  const mk = (off: number, len: number) => tiff(false, [A(0x010f, 'Canon')], [{ tag: 0x927c, type: 7, v: body }, A(0xa431, 'SN12345'), A(0xa435, 'LENS999')], undefined, [L(0x0201, off), L(0x0202, len)]);
  const good = mk(100, 20);
  const g = ex(good);
  assert.deepEqual(g.thumbnail, { offset: 100, length: 20 });
  assert.deepEqual(g.makerNote, { size: 64 });
  assert.deepEqual([g.bodySerial, g.lensSerial], [undefined, undefined]);
  assert.deepEqual([ex(good, { serials: true }).bodySerial, ex(good, { serials: true }).lensSerial], ['SN12345', 'LENS999']);
  const bad = ex(mk(100, 100_000));
  assert.equal(bad.thumbnail, undefined);
  assert.ok(bad.warnings.some((w) => /thumbnail lies outside/.test(w)));
  assert.equal(ex(mk(2, 10)).thumbnail, undefined, 'inside the header is not a thumbnail');
});

test('containers: JPEG, PNG, WebP and bare TIFF are found; truncation and non-images are handled', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  assert.equal(read(jpeg(exifSeg(t))).exif!.make, 'Canon');
  assert.equal(read(t).exif!.make, 'Canon');
  const crc = Buffer.alloc(4);
  const chunk = (type: string, body: Buffer) => Buffer.concat([Buffer.from([body.length >>> 24, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255]), Buffer.from(type, 'latin1'), body, crc]);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('eXIf', t), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(read(png).exif!.make, 'Canon');
  const wp = (body: Buffer) => { const h = Buffer.alloc(8); h.write('EXIF', 0, 'latin1'); h.writeUInt32LE(body.length, 4); const rest = Buffer.concat([Buffer.from('WEBP', 'latin1'), h, body, Buffer.alloc(body.length % 2)]); const r = Buffer.alloc(8); r.write('RIFF', 0, 'latin1'); r.writeUInt32LE(rest.length, 4); return Buffer.concat([r, rest]); };
  assert.equal(read(wp(t)).exif!.make, 'Canon');
  assert.equal(read(wp(Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]))).exif!.make, 'Canon');
  const cut = jpeg(exifSeg(t)).subarray(0, 20);
  const r = read(cut);
  assert.equal(r.exif, undefined);
  assert.ok(r.warnings.some((w) => /longer than the file/.test(w)));
  assert.throws(() => read(Buffer.from('GIF89a......')), /not a JPEG, PNG, WebP or TIFF/);
  assert.throws(() => read(Buffer.alloc(0)), ExifError);
  assert.equal(read(jpeg()).exif, undefined);
  assert.equal(find(jpeg(exifSeg(t), exifSeg(tiff(false, [A(0x010f, 'Other')])))).tiff!.equals(t), true, 'the first EXIF segment wins');
});

test('a damaged EXIF block in a good file is a warning, not a failure; a flood is a failure', () => {
  const r = read(jpeg(exifSeg(Buffer.from('MM\0*\0\0\0\u0001garbage-and-more', 'latin1'))));
  assert.equal(r.exif, undefined);
  assert.ok(r.warnings.some((w) => /^EXIF:/.test(w)));
  const flood = tiff(false, Array.from({ length: 200 }, (_, i) => S(0x1000 + i, 1)));
  assert.throws(() => read(jpeg(exifSeg(flood)), { maxEntries: 50 }), ExifLimitError);
});

function iim(...sets: [number, number, string | Buffer][]): Buffer {
  return Buffer.concat(sets.map(([rec, ds, d]) => { const data = Buffer.isBuffer(d) ? d : Buffer.from(d, 'latin1'); return Buffer.concat([Buffer.from([0x1c, rec, ds, data.length >> 8, data.length & 255]), data]); }));
}
function photoshop(iptc: Buffer): Buffer {
  const pad = iptc.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0);
  const other = Buffer.concat([Buffer.from('8BIM'), Buffer.from([0x04, 0x21, 0, 0]), Buffer.from([0, 0, 0, 3]), Buffer.from('abc'), Buffer.alloc(1)]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(iptc.length);
  return Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), other, Buffer.from('8BIM'), Buffer.from([0x04, 0x04, 0, 0]), size, iptc, pad]);
}

test('IPTC: fields, repeated keywords, UTF-8 declaration, date, and a Photoshop wrapper with padding', () => {
  const block = iim([1, 90, '\u001b%G'], [2, 5, 'Sunset'], [2, 25, 'beach'], [2, 25, 'café'], [2, 80, 'Ana'], [2, 80, 'Bo'], [2, 90, 'Zürich'], [2, 101, 'Switzerland'], [2, 55, '20240704'], [2, 120, 'A caption'], [2, 116, '(c) Ana']);
  const utf = iim([1, 90, '\u001b%G'], [2, 25, Buffer.from('café', 'utf8')], [2, 90, Buffer.from('Zürich', 'utf8')], [2, 5, 'Sunset'], [2, 55, '20240704'], [2, 120, 'A caption'], [2, 80, 'Ana'], [2, 80, 'Bo']);
  const i = parseIptc(utf);
  assert.deepEqual([i.title, i.caption, i.keywords, i.creators, i.city, i.dateCreated], ['Sunset', 'A caption', ['café'], ['Ana', 'Bo'], 'Zürich', '2024-07-04']);
  const latin = parseIptc(iim([2, 90, Buffer.from([0x5a, 0xfc, 0x72, 0x69, 0x63, 0x68])]));
  assert.equal(latin.city, 'Zürich', 'without a charset declaration the text is Latin-1');
  assert.equal(parseIptc(block).keywords.length, 2);
  const fromJpeg = read(jpeg(seg(0xed, photoshop(utf))));
  assert.deepEqual(fromJpeg.iptc!.keywords, ['café']);
  assert.equal(parseIptc(iim([2, 55, '20241399'])).dateCreated, undefined);
  assert.equal(parseIptc(iim([2, 55, '2024-07-04'])).dateCreated, undefined);
});

test('IPTC and Photoshop blocks cut short, with bad markers or with extended lengths, stop with a warning', () => {
  const good = iim([2, 5, 'Title'], [2, 120, 'Caption text']);
  const cut = parseIptc(good.subarray(0, good.length - 4));
  assert.equal(cut.title, 'Title');
  assert.ok(cut.warnings.some((w) => /longer than the block/.test(w)));
  assert.ok(parseIptc(Buffer.concat([good, Buffer.from([0x00, 2, 5, 0, 1, 65])])).warnings.some((w) => /0x1C/.test(w)));
  assert.ok(parseIptc(Buffer.from([0x1c, 2, 120, 0x80, 4, 0, 0, 0, 100])).warnings.some((w) => /extended-length/.test(w)));
  const many = Buffer.concat(Array.from({ length: 50 }, () => iim([2, 25, 'k'])));
  assert.equal(parseIptc(many, { maxDatasets: 10 }).keywords.length, 10);
  const ps = photoshop(good);
  const broken = Buffer.from(ps);
  broken.writeUInt32BE(0x7fffffff, broken.indexOf('8BIM', 15) + 8);
  assert.ok(read(jpeg(seg(0xed, broken))).warnings.some((w) => /longer than the segment/.test(w)));
  assert.ok(read(jpeg(seg(0xed, Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), Buffer.from('XXXXXXXXXXXXXXXX')])))).warnings.some((w) => /8BIM/.test(w)));
});

const XMP = `<?xpacket begin="\u{FEFF}" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmp:Rating="4" xmp:CreateDate="2024-07-04T18:30:15+02:00" tiff:Make="NIKON CORPORATION" tiff:Model="NIKON D850" photoshop:City="Paris">
<dc:title><rdf:Alt><rdf:li xml:lang="fr">Coucher</rdf:li><rdf:li xml:lang="x-default">Sunset &amp; sea</rdf:li></rdf:Alt></dc:title>
<dc:description><rdf:Alt><rdf:li xml:lang="x-default">From the pier</rdf:li></rdf:Alt></dc:description>
<dc:creator><rdf:Seq><rdf:li>Ana</rdf:li><rdf:li>Bo</rdf:li></rdf:Seq></dc:creator>
<dc:subject><rdf:Bag><rdf:li>Beach</rdf:li><rdf:li>sea</rdf:li></rdf:Bag></dc:subject>
<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">(c) Ana</rdf:li></rdf:Alt></dc:rights>
<photoshop:Country>France</photoshop:Country>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

test('XMP: attribute and element forms, language alternatives, bags, and the xpacket wrapper', () => {
  const x = parseXmp(XMP);
  assert.deepEqual([x.title, x.description, x.creators, x.keywords, x.rights, x.rating], ['Sunset & sea', 'From the pier', ['Ana', 'Bo'], ['Beach', 'sea'], '(c) Ana', 4]);
  assert.deepEqual([x.make, x.model, x.city, x.country, x.createDate], ['NIKON CORPORATION', 'NIKON D850', 'Paris', 'France', '2024-07-04T18:30:15+02:00']);
  assert.equal(read(jpeg(xmpSeg(XMP))).xmp!.title, 'Sunset & sea');
  const rated = (r: string) => parseXmp(XMP.replace('xmp:Rating="4"', `xmp:Rating="${r}"`)).rating;
  assert.deepEqual(['-1', '6', 'x', '', '0', '5'].map(rated), [undefined, undefined, undefined, undefined, 0, 5]);
  assert.throws(() => parseXmp('<nothing/>'), /no XMP packet/);
});

test('XMP: DTDs, entity bombs, bad XML and oversize are refused without failing the file', () => {
  const bomb = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>' + XMP;
  assert.throws(() => parseXmp(bomb), /not acceptable XML/);
  const xxe = XMP.replace('<x:xmpmeta', '<!DOCTYPE r [<!ENTITY e SYSTEM "file:///etc/passwd">]><x:xmpmeta').replace('Sunset &amp; sea', '&e;');
  assert.throws(() => parseXmp(xxe), /not acceptable XML/);
  assert.throws(() => parseXmp(XMP.replace('Sunset &amp; sea', 'Sunset &nbsp; sea')), /not acceptable XML/);
  assert.throws(() => parseXmp(XMP.replace('</rdf:RDF>', '')), /not acceptable XML/);
  const r = read(jpeg(xmpSeg(bomb)));
  assert.equal(r.xmp, undefined);
  assert.ok(r.warnings.some((w) => /^XMP:/.test(w)));
  assert.ok(read(jpeg(xmpSeg(XMP)), { maxXmpBytes: 100 }).warnings.some((w) => /larger than the limit/.test(w)));
});

test('merge: editorial fields by precedence with sidecar first, camera facts from EXIF, keywords joined without duplicates', () => {
  const t = tiff(false, [A(0x010f, 'Canon'), A(0x0110, 'Canon EOS R5'), A(0x010e, 'EXIF description'), A(0x013b, 'Exif Artist'), A(0x8298, 'exif rights')], [A(0x9003, '2024:07:04 18:30:15'), A(0x9011, '+02:00'), A(0xa434, 'RF24-70mm')]);
  const iptc = iim([2, 5, 'IPTC title'], [2, 25, 'Sea'], [2, 25, 'sunset'], [2, 120, 'IPTC caption'], [2, 90, 'Nice'], [2, 95, 'PACA'], [2, 101, 'France'], [2, 110, 'AFP']);
  const m = read(jpeg(exifSeg(t), xmpSeg(XMP), seg(0xed, photoshop(iptc))));
  const out = merge(m);
  assert.deepEqual([out.title, out.caption, out.copyright, out.rating, out.credit], ['Sunset & sea', 'From the pier', '(c) Ana', 4, 'AFP']);
  assert.deepEqual(out.keywords, ['Beach', 'sea', 'sunset'], 'Sea and sea are one keyword; the first spelling stays');
  assert.deepEqual(out.creators, ['Ana', 'Bo']);
  assert.deepEqual([out.camera, out.lens, out.takenAt!.source], ['Canon EOS R5', 'RF24-70mm', 'offset-tag'], 'the sidecar and XMP say Nikon, the sensor says Canon');
  assert.deepEqual(out.place, { city: 'Paris', state: 'PACA', country: 'France' });
  assert.deepEqual([out.from['title'], out.from['credit'], out.from['camera']], ['xmp', 'iptc', 'exif']);
  const sidecar = parseXmp(XMP.replace('Sunset &amp; sea', 'Edited title').replace('xmp:Rating="4"', 'xmp:Rating="1"').replace('NIKON D850', 'Hacked'));
  const s = merge(m, sidecar);
  assert.deepEqual([s.title, s.rating, s.from['title']], ['Edited title', 1, 'sidecar']);
  assert.equal(s.camera, 'Canon EOS R5');
  const bare = merge(read(jpeg(exifSeg(tiff(false, [A(0x013b, 'Only Artist'), A(0x010e, 'Only caption')])))));
  assert.deepEqual([bare.creators, bare.caption, bare.title], [['Only Artist'], 'Only caption', undefined]);
  const noExif = merge(read(jpeg(xmpSeg(XMP))));
  assert.deepEqual([noExif.camera, noExif.takenAt!.utc], ['Nikon D850', '2024-07-04T16:30:15.000Z']);
});

test('withoutLocation removes GPS and place names everywhere and leaves the rest', () => {
  const m = read(PILLOW_JPEG);
  assert.ok(m.exif!.gps);
  const full = read(jpeg(exifSeg(tiff(false, [A(0x010f, 'Canon')], undefined, [A(1, 'N'), R(2, [10, 1], [0, 1], [0, 1]), A(3, 'E'), R(4, [20, 1], [0, 1], [0, 1])])), xmpSeg(XMP), seg(0xed, photoshop(iim([2, 90, 'Nice'], [2, 5, 'T'])))));
  const w = withoutLocation(full);
  assert.deepEqual([w.exif!.gps, w.exif!.make, w.iptc!.city, w.iptc!.title, w.xmp!.city, w.xmp!.country, w.xmp!.title], [undefined, 'Canon', undefined, 'T', undefined, undefined, 'Sunset & sea']);
  assert.ok(full.exif!.gps, 'the original is unchanged');
  assert.equal(merge(w).gps, undefined);
});

test('camera names: brand written once, vendor aliases folded, odd input kept sane', () => {
  const cases: [string | undefined, string | undefined, string | undefined][] = [
    ['NIKON CORPORATION', 'NIKON D850', 'Nikon D850'],
    ['Canon', 'Canon EOS 5D Mark IV', 'Canon EOS 5D Mark IV'],
    ['Canon', 'EOS R5', 'Canon EOS R5'],
    ['SONY', 'ILCE-7M4', 'Sony ILCE-7M4'],
    ['OLYMPUS IMAGING CORP.', 'E-M1MarkII', 'Olympus E-M1MarkII'],
    ['FUJIFILM', 'X-T5', 'Fujifilm X-T5'],
    ['Apple', 'iPhone 15 Pro', 'Apple iPhone 15 Pro'],
    ['Unknown Maker', 'Model 1', 'Unknown Maker Model 1'],
    ['Canon', undefined, 'Canon'],
    [undefined, 'Lone Model', 'Lone Model'],
    [undefined, undefined, undefined],
    ['  Canon\u0000 ', ' EOS  R ', 'Canon EOS R'],
  ];
  for (const [mk, md, want] of cases) assert.equal(normaliseCamera(mk, md), want, `${mk} / ${md}`);
});

test('exposure text: fractions of a second, whole seconds, and nonsense', () => {
  assert.deepEqual([0.004, 1 / 8000, 1 / 3, 0.5, 1, 2, 2.5, 30].map(formatExposure), ['1/250', '1/8000', '1/3', '1/2', '1s', '2s', '2.5s', '30s']);
  assert.deepEqual([0, -1, NaN, Infinity, undefined].map(formatExposure), [undefined, undefined, undefined, undefined, undefined]);
});

// --- survivors: limits, structure, values -----------------------------------------------------------------------

const warnsOf = (b: Buffer, o = {}) => parseTiff(b, o).warnings;
const poke32 = (b: Buffer, o: number, n: number) => (b.writeUInt32BE(n, o), b);

test('limits: the defaults are the ceilings, and each ceiling is inclusive', () => {
  const ok = tiff(false, [A(0x010f, 'Canon')]);
  assert.doesNotThrow(() => parseTiff(ok, { maxFileBytes: ok.length }));
  assert.throws(() => parseTiff(ok, { maxFileBytes: ok.length - 1 }), /the metadata block is too large/);
  assert.throws(() => parseTiff(Buffer.alloc(64 * 1024 * 1024 + 1)), ExifLimitError);
  assert.throws(() => parseTiff(Buffer.alloc(64 * 1024 * 1024)), (e: Error) => !(e instanceof ExifLimitError) && /neither II nor MM/.test(e.message));
  const j = jpeg(exifSeg(ok));
  assert.doesNotThrow(() => find(j, { maxFileBytes: j.length }));
  assert.throws(() => find(j, { maxFileBytes: j.length - 1 }), /the file is too large/);
  assert.throws(() => find(Buffer.alloc(64 * 1024 * 1024 + 1)), ExifLimitError);
  const entries = (n: number) => tiff(false, Array.from({ length: n }, (_, i) => S(0x1000 + i, 1)));
  assert.equal(parseTiff(entries(4096)).ifd0.size, 4096, 'the default allows 4096 entries');
  assert.throws(() => parseTiff(entries(4097)), /more than 4096 IFD entries/);
  assert.equal(parseTiff(entries(100), { maxEntries: 100 }).ifd0.size, 100, 'exactly the limit is allowed');
  assert.throws(() => parseTiff(entries(101), { maxEntries: 100 }), (e: Error) => e instanceof ExifLimitError && e.message === 'more than 100 IFD entries');
});

test('limits: a single value over the ceiling is skipped with the numbers named, and the ceiling itself is allowed', () => {
  const b = tiff(false, [A(0x010f, 'Canon'), A(0x0110, 'ElevenBytes')]);
  const model = poke32(Buffer.from(b), 10 + 12 + 4, 11); // count 11 -> 11 bytes
  assert.deepEqual(warnsOf(model, { maxValueBytes: 11 }), []);
  assert.deepEqual(warnsOf(model, { maxValueBytes: 10 }), ['IFD0: tag 0x110 is 11 bytes, over the 10 limit']);
  assert.equal(parseTiff(model, { maxValueBytes: 10 }).ifd0.has(0x0110), false);
  assert.deepEqual(warnsOf(poke32(Buffer.from(b), 10 + 12 + 4, (1 << 20) + 1)), ['IFD0: tag 0x110 is 1048577 bytes, over the 1048576 limit']);
  const atLimit = warnsOf(poke32(Buffer.from(b), 10 + 12 + 4, 1 << 20));
  assert.deepEqual(atLimit, ['IFD0: tag 0x110 points outside the data'], 'a megabyte exactly passes the ceiling and fails on the data');
});

test('structure: IFD offsets outside the data are named, and the ends of the data are inclusive', () => {
  const base = tiff(false, [A(0x010f, 'Canon')]);
  const withNext = (n: number, tail = Buffer.alloc(0)) => { const b = Buffer.concat([base, tail]); poke32(b, 10 + 12, n); return b; };
  assert.deepEqual(warnsOf(withNext(base.length)), [`IFD1: the IFD offset ${base.length} is outside the data`]);
  assert.deepEqual(warnsOf(withNext(base.length - 1)), [`IFD1: the IFD offset ${base.length - 1} is outside the data`]);
  assert.deepEqual(warnsOf(withNext(4)), ['IFD1: the IFD offset 4 is outside the data']);
  assert.deepEqual(warnsOf(withNext(7)), ['IFD1: the IFD offset 7 is outside the data']);
  const t = Buffer.concat([base, Buffer.alloc(2)]);
  poke32(t, 10 + 12, base.length);
  assert.deepEqual(warnsOf(t), [], 'an empty IFD in the last two bytes is fine');
  assert.equal(parseTiff(t).ifd1.size, 0);
  assert.deepEqual(warnsOf(Buffer.concat([withNext(8, Buffer.alloc(0))])), ['IFD1: the IFD at 8 was already read (a loop), not followed again']);
});

test('structure: entries that exactly fit are all read; a count past the data says how many fit', () => {
  const b = tiff(false, [A(0x010f, 'Can'), S(0x0112, 1)]);
  const noNext = b.subarray(0, 8 + 2 + 2 * 12);
  assert.deepEqual(warnsOf(noNext), [], 'entries ending exactly at the end of the data fit');
  assert.equal(parseTiff(noNext).ifd0.size, 2);
  assert.equal(ex(noNext).orientation, 1);
  const cut = b.subarray(0, 8 + 2 + 12 + 5);
  assert.equal(warnsOf(cut)[0], 'IFD0: 2 entries declared but only 1 fit in the data');
  assert.equal(parseTiff(cut).ifd0.size, 1);
  const none = b.subarray(0, 10);
  assert.deepEqual(warnsOf(none), ['IFD0: 2 entries declared but only 0 fit in the data']);
  assert.equal(parseTiff(none).ifd0.size, 0);
  const lone = Buffer.concat([b.subarray(0, 8), Buffer.from([0, 5])]);
  assert.deepEqual(warnsOf(lone), ['IFD0: 5 entries declared but only 0 fit in the data']);
  const edge = Buffer.concat([b.subarray(0, 10)]);
  edge.writeUInt16BE(0, 8);
  assert.deepEqual(warnsOf(edge), [], 'a zero-entry IFD in the last two bytes is valid: the first offset may be length - 2');
});

test('structure: the next-IFD pointer is found after the entries that fit, and not read past the data', () => {
  // IFD1 first at 8, then a truncated IFD0 whose next pointer follows the one entry that fits
  const ifd1 = Buffer.alloc(2 + 12 + 4);
  ifd1.writeUInt16BE(1, 0);
  ifd1.writeUInt16BE(0x0201, 2);
  ifd1.writeUInt16BE(4, 4);
  ifd1.writeUInt32BE(1, 6);
  ifd1.writeUInt32BE(77, 10);
  const head = Buffer.from('MM\0*\0\0\0\u0008', 'latin1');
  const ifd0At = 8 + ifd1.length;
  const ifd0 = (tail: number) => { const b = Buffer.alloc(2 + 12 + 4 + tail); b.writeUInt16BE(5, 0); b.writeUInt16BE(0x0112, 2); b.writeUInt16BE(3, 4); b.writeUInt32BE(1, 6); b.writeUInt16BE(1, 10); b.writeUInt32BE(8, 14); return b; };
  const build = (tail: number) => { const b = Buffer.concat([head, ifd1, ifd0(tail)]); poke32(b, 4, ifd0At); return b; };
  for (const tail of [0, 6]) {
    const t = parseTiff(build(tail));
    assert.equal(t.ifd1.size, 1, `tail ${tail}: the pointer right after the fitting entries leads to IFD1`);
    assert.equal(t.warnings.length, 1);
  }
  const full = Buffer.concat([head, ifd1, ifd0(0).subarray(0, 14)]);
  poke32(full, 4, ifd0At);
  full.writeUInt16BE(1, ifd0At);
  assert.equal(parseTiff(full).ifd1.size, 0, 'a pointer that does not fit in the data is not read');
  assert.deepEqual(parseTiff(full).warnings, []);
});

test('structure: unknown entry types are named, the first and last known types are accepted', () => {
  const mk = (type: number) => { const b = Buffer.from(tiff(false, [A(0x010f, 'Canon')])); b.writeUInt16BE(type, 10 + 2); return b; };
  assert.deepEqual(warnsOf(mk(0)), ['IFD0: tag 0x10f has unknown type 0']);
  assert.deepEqual(warnsOf(mk(13)), ['IFD0: tag 0x10f has unknown type 13']);
  assert.equal(parseTiff(mk(0)).ifd0.size, 0);
  const one = Buffer.from(tiff(false, [{ tag: 0x0112, type: 1, v: [3] }]));
  assert.equal(parseTiff(one).ifd0.get(0x0112)!.type, 1);
  assert.equal(ex(one).orientation, 3);
  const dbl = Buffer.alloc(8);
  dbl.writeDoubleBE(2.5);
  assert.equal(parseTiff(tiff(false, [{ tag: 0x829d, type: 12, v: dbl }])).ifd0.get(0x829d)!.type, 12);
});

test('structure: a value may sit at offset 8 and end at the last byte, and no earlier or later', () => {
  const b = tiff(false, [A(0x010f, 'Canon'), A(0x0110, 'Some long model name here')]);
  const at = (o: number) => { const c = Buffer.from(b); poke32(c, 10 + 12 + 8, o); return c; };
  assert.equal(parseTiff(at(8)).ifd0.get(0x0110)!.at, 8, 'the first possible offset');
  assert.deepEqual(warnsOf(at(7)), ['IFD0: tag 0x110 points outside the data']);
  const len = 'Some long model name here'.length + 1;
  assert.equal(parseTiff(at(b.length - len)).ifd0.has(0x0110), true, 'ending exactly at the end');
  assert.deepEqual(warnsOf(at(b.length - len + 1)), ['IFD0: tag 0x110 points outside the data']);
  assert.deepEqual(warnsOf(at(0xffffffff)), ['IFD0: tag 0x110 points outside the data']);
});

test('structure: sub-IFD pointers must be a single LONG; the message names which IFD', () => {
  const b = tiff(false, [A(0x010f, 'Canon')], [S(0x8827, 100)], [A(1, 'N')]);
  const entry = (tag: number) => { for (let i = 0; i < b.readUInt16BE(8); i++) if (b.readUInt16BE(10 + i * 12) === tag) return 10 + i * 12; throw new Error('no entry'); };
  const wrongType = Buffer.from(b);
  wrongType.writeUInt16BE(3, entry(0x8769) + 2);
  assert.deepEqual(warnsOf(wrongType), ['Exif IFD: the pointer tag has the wrong type']);
  const wrongCount = Buffer.from(b);
  wrongCount.writeUInt32BE(2, entry(0x8825) + 4);
  assert.deepEqual(warnsOf(wrongCount), ['GPS IFD: the pointer tag has the wrong type']);
  const t = parseTiff(wrongCount);
  assert.equal(t.gps.size, 0);
  assert.equal(t.exif.size, 1);
  const gpsLoop = Buffer.from(b);
  poke32(gpsLoop, entry(0x8825) + 8, 8);
  assert.deepEqual(warnsOf(gpsLoop), ['GPS IFD: the IFD at 8 was already read (a loop), not followed again']);
  const outside = Buffer.from(b);
  poke32(outside, entry(0x8769) + 8, outside.length + 5);
  assert.deepEqual(warnsOf(outside), [`Exif IFD: the IFD offset ${outside.length + 5} is outside the data`]);
});

test('an IFD pointer that goes round more than once, or that overlaps another IFD, cannot multiply the work', () => {
  // Exif and GPS pointers both aimed at the Exif IFD: read once, warned once
  const b = tiff(false, [A(0x010f, 'Canon')], [S(0x8827, 100)], [A(1, 'N')]);
  const gpsEntry = [...Array(b.readUInt16BE(8)).keys()].map((i) => 10 + i * 12).find((o) => b.readUInt16BE(o) === 0x8825)!;
  const exifEntry = [...Array(b.readUInt16BE(8)).keys()].map((i) => 10 + i * 12).find((o) => b.readUInt16BE(o) === 0x8769)!;
  poke32(b, gpsEntry + 8, b.readUInt32BE(exifEntry + 8));
  const t = parseTiff(b);
  assert.equal(t.exif.size, 1);
  assert.equal(t.gps.size, 0);
  assert.equal(t.warnings.filter((w) => /already read/.test(w)).length, 1);
  // the entry budget is shared by every IFD in the file
  const shared = tiff(false, Array.from({ length: 3 }, (_, i) => S(0x1000 + i, 1)), Array.from({ length: 3 }, (_, i) => S(0x2000 + i, 1)));
  assert.equal(parseTiff(shared, { maxEntries: 7 }).exif.size, 3);
  assert.throws(() => parseTiff(shared, { maxEntries: 6 }), ExifLimitError);
});

test('text values: byte and undefined types read as text, others do not; a NUL ends the text wherever it falls', () => {
  assert.equal(ex(tiff(false, [{ tag: 0x010f, type: 7, v: Buffer.from('Canon\0') }])).make, 'Canon');
  assert.equal(ex(tiff(false, [{ tag: 0x010f, type: 1, v: Buffer.from('Canon\0') }])).make, undefined);
  assert.equal(ex(tiff(false, [S(0x010f, 1)])).make, undefined);
  assert.equal(ex(tiff(false, [{ tag: 0x010f, type: 2, v: Buffer.from('\0abc') }])).make, undefined, 'a NUL first leaves nothing');
  const b = tiff(false, [A(0x010f, 'Canon')]);
  const last = Buffer.concat([b, Buffer.from('LASTVALUE')]);
  poke32(last, 10 + 8, b.length);
  last.writeUInt32BE(9, 10 + 4);
  assert.equal(ex(last).make, 'LASTVALUE', 'a value at the very end with no NUL after it');
  const tail = Buffer.concat([b, Buffer.from('ab\0cd'), Buffer.from('XYZ')]);
  poke32(tail, 10 + 8, b.length);
  tail.writeUInt32BE(8, 10 + 4);
  assert.equal(ex(tail).make, 'ab', 'a NUL inside the value ends it');
  const noNul = Buffer.concat([b, Buffer.from('abcdefg'), Buffer.from('HIJ\0later')]);
  poke32(noNul, 10 + 8, b.length);
  noNul.writeUInt32BE(7, 10 + 4);
  assert.equal(ex(noNul).make, 'abcdefg', 'a NUL after the value does not count, however near');
});

test('numbers: lists of any length read from the right places, in both byte orders, and the wrong type is refused', () => {
  const at = (le: boolean, e: V) => ex(tiff(le, [], [e]));
  for (const le of [false, true]) {
    assert.equal(at(le, S(0x8827, 640, 1, 2, 3)).iso, 640);
    assert.equal(at(le, L(0x8827, 70000, 1, 2, 3)).iso, 70000);
    assert.equal(at(le, { tag: 0x8827, type: 1, v: [200, 1, 2, 3, 4, 5] }).iso, 200);
  }
  // a list that ends exactly at the end of the data must not be read one element too far
  const b = tiff(false, [], [S(0x8827, 400, 1, 2)]);
  assert.equal(ex(b).iso, 400);
  const e = parseTiff(b).exif.get(0x8827)!;
  assert.equal(e.at + e.bytes, b.length, 'the list is the last thing in the data');
  assert.equal(ex(tiff(false, [], [R(0x8827, [1, 1])])).iso, undefined, 'a rational is not an integer');
  assert.equal(ex(tiff(false, [], [{ tag: 0x8827, type: 8, v: [5] }])).iso, undefined, 'nor is a signed short');
  assert.equal(ex(tiff(false, [], [L(0x8827, 9, 8, 7, 6, 5, 4, 3, 2)])).iso, 9, 'a long list at the end of the data');
});

test('rationals: every numeric type is read, signed and unsigned, from every position', () => {
  const dbl = (...v: number[]) => { const b = Buffer.alloc(v.length * 8); v.forEach((x, i) => b.writeDoubleBE(x, i * 8)); return b; };
  const flt = (...v: number[]) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeFloatBE(x, i * 4)); return b; };
  const gpsWith = (lat: V) => ex(tiff(false, [], undefined, [A(1, 'N'), lat, A(3, 'E'), R(4, [20, 1], [0, 1], [0, 1])])).gps;
  assert.deepEqual([gpsWith({ tag: 2, type: 12, v: dbl(10, 30, 36) })!.lat, gpsWith({ tag: 2, type: 11, v: flt(10, 30, 36) })!.lat], [10.51, 10.51]);
  assert.equal(gpsWith({ tag: 2, type: 10, v: [10, 1, 30, 1, 0, 1].map((x) => x) })!.lat, 10.5);
  assert.equal(gpsWith({ tag: 2, type: 3, v: [10, 30, 0] }), undefined, 'a SHORT list is not a coordinate');
  assert.equal(gpsWith({ tag: 2, type: 4, v: [10, 30, 0] }), undefined);
  assert.equal(gpsWith({ tag: 2, type: 9, v: [10, 30, 0] }), undefined);
  assert.equal(gpsWith({ tag: 2, type: 2, v: '10,30,0' }), undefined);
  const withAlt = (alt: V) => ex(tiff(false, [], undefined, [A(1, 'N'), R(2, [10, 1], [0, 1], [0, 1]), A(3, 'E'), R(4, [20, 1], [0, 1], [0, 1]), alt])).gps!.alt;
  assert.equal(withAlt({ tag: 6, type: 5, v: rat([4294967295, 1]) }), 4294967295, 'unsigned numerators keep the high bit');
  const neg = Buffer.alloc(8);
  neg.writeInt32BE(-7);
  neg.writeInt32BE(2, 4);
  assert.equal(withAlt({ tag: 6, type: 10, v: neg }), -3.5, 'signed numerators and denominators');
  const negDen = Buffer.alloc(8);
  negDen.writeInt32BE(7);
  negDen.writeInt32BE(-2, 4);
  assert.equal(withAlt({ tag: 6, type: 10, v: negDen }), -3.5);
  const bigDen = Buffer.alloc(8);
  bigDen.writeUInt32BE(1);
  bigDen.writeUInt32BE(0x80000000, 4);
  assert.equal(withAlt({ tag: 6, type: 5, v: bigDen }), 1 / 0x80000000, 'an unsigned denominator is not read as negative');
  assert.equal(withAlt({ tag: 6, type: 3, v: [5] }), undefined, 'a SHORT is not a rational');
  assert.equal(withAlt({ tag: 6, type: 11, v: flt(2.5) }), 2.5);
  assert.equal(withAlt({ tag: 6, type: 12, v: dbl(-2.5) }), -2.5);
  assert.equal(withAlt({ tag: 6, type: 12, v: dbl(NaN) }), undefined);
});

test('UserComment: the wrong type is refused, an odd-length UNICODE body and an embedded NUL are cut cleanly', () => {
  const uc = (code: string, body: Buffer, type = 7): V => ({ tag: 0x9286, type, v: Buffer.concat([Buffer.from(code.padEnd(8, '\0'), 'latin1'), body]) });
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.from('hello'), 2)])).userComment, undefined, 'only the undefined type holds a comment');
  assert.equal(ex(tiff(false, [], [uc('UNICODE', Buffer.concat([Buffer.from('hé', 'utf16le').swap16(), Buffer.from([0x41])]))])).userComment, 'hé', 'a stray last byte is dropped, big-endian');
  assert.equal(ex(tiff(true, [], [uc('UNICODE', Buffer.concat([Buffer.from('hé', 'utf16le'), Buffer.from([0x41])]))])).userComment, 'hé');
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.from('ab\0cd'))])).userComment, 'ab', 'cut at a NUL');
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.from('\0abc'))])).userComment, undefined, 'nothing before the NUL');
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.alloc(0))])).userComment, undefined, 'a code and no text');
  assert.equal(ex(tiff(false, [], [uc('ASCII', Buffer.from('seven77'))])).userComment, 'seven77');
});

test('dates: every part is checked, including seconds, and nothing before or after the pattern is allowed', () => {
  const at = (s: string) => inferTakenAt(s, undefined, undefined)?.local;
  assert.equal(at('2024:07:04 18:30:15'), '2024-07-04T18:30:15');
  assert.equal(at('2024:07:04T18:30:15'), '2024-07-04T18:30:15', 'a T separates as well as a space');
  assert.equal(at('2024:07:04 18:30:59'), '2024-07-04T18:30:59');
  for (const bad of ['2024:07:04 18:30:60', '2024:07:04 18:30:75', '2024:07:04 18:60:00', '2024:07:04 24:00:00', '2024:07:32 00:00:00', '2024:00:10 00:00:00', '0050:01:01 00:00:00', 'x2024:07:04 18:30:15', '2024:07:04 18:30:15x', '2024:07:04  18:30:15', '2024:7:04 18:30:15']) assert.equal(at(bad), undefined, bad);
  assert.equal(at('2024:07:30 00:00:00'), '2024-07-30T00:00:00');
  assert.equal(at('2024:07:31 23:59:59'), '2024-07-31T23:59:59');
  assert.equal(at('0001:01:01 00:00:00'), undefined, 'years that JavaScript maps into 1900 are not dates');
});

test('zones: offsets are validated whole, shown with their sign, and zero is positive', () => {
  const off = (o: string | undefined) => inferTakenAt('2024:07:04 12:00:00', o, undefined)!;
  assert.deepEqual([off('+00:00').offset, off('-00:00').offset, off('+00:00').utc], ['+00:00', '+00:00', '2024-07-04T12:00:00.000Z']);
  assert.equal(off('-05:30').offset, '-05:30');
  assert.equal(off('-12:00').offset, '-12:00');
  assert.deepEqual([off('+14:00').source, off('+14:00').offset], ['offset-tag', '+14:00']);
  assert.equal(off('+14:01').source, 'none');
  assert.equal(off('-14:01').source, 'none');
  assert.equal(off('+05:59').offset, '+05:59');
  assert.equal(off('+05:60').source, 'none');
  for (const bad of ['x+02:00', '+02:00x', '+2:00', '02:00', '+0200', '']) assert.equal(off(bad).source, 'none', bad);
  assert.equal(off(undefined).source, 'none');
});

test('zones from the GPS clock: the five-minute tolerance and the fourteen-hour limit are inclusive', () => {
  const local = '2024:07:04 18:30:15';
  const gpsFor = (diffMin: number) => new Date(Date.UTC(2024, 6, 4, 18, 30, 15) - diffMin * 60_000).toISOString();
  assert.deepEqual([inferTakenAt(local, undefined, gpsFor(125))!.source, inferTakenAt(local, undefined, gpsFor(125))!.offset], ['gps', '+02:00']);
  assert.equal(inferTakenAt(local, undefined, gpsFor(125.5))!.source, 'none');
  assert.equal(inferTakenAt(local, undefined, gpsFor(115))!.source, 'gps');
  assert.deepEqual([inferTakenAt(local, undefined, gpsFor(14 * 60))!.source, inferTakenAt(local, undefined, gpsFor(14 * 60))!.offset], ['gps', '+14:00']);
  assert.deepEqual([inferTakenAt(local, undefined, gpsFor(-14 * 60))!.source, inferTakenAt(local, undefined, gpsFor(-14 * 60))!.offset], ['gps', '-14:00']);
  assert.equal(inferTakenAt(local, undefined, gpsFor(14 * 60 + 15))!.source, 'none');
  assert.equal(inferTakenAt(local, undefined, 'not a date')!.source, 'none');
  assert.equal(inferTakenAt(local, undefined, '')!.source, 'none');
  assert.equal(inferTakenAt(local, '+01:00', gpsFor(120))!.source, 'offset-tag', 'the tag beats the GPS clock');
});

test('GPS: values at their limits, missing parts, the clock, and the heading', () => {
  const D = (d: number, m = 0, s = 0): [number, number][] => [[d, 1], [m, 1], [s, 1]];
  const gps = (lat: [number, number][], lon: [number, number][], more: V[] = [], refs: [string, string] = ['N', 'E']) => ex(tiff(false, [], undefined, [A(1, refs[0]), R(2, ...lat), A(3, refs[1]), R(4, ...lon), ...more])).gps;
  assert.equal(gps(D(0, 30), D(20))!.lat, 0.5, 'a latitude of 0 degrees and some minutes');
  assert.equal(gps(D(10), D(0, 0, 30))!.lon, 30 / 3600);
  assert.equal(gps(D(0), D(20))!.lon, 20, 'the equator is a place');
  assert.equal(gps(D(10), D(0))!.lat, 10, 'so is the prime meridian');
  assert.equal(gps(D(90), D(180))!.lat, 90);
  assert.equal(gps(D(90), D(180))!.lon, 180);
  assert.equal(gps(D(90, 0, 1), D(20)), undefined);
  assert.equal(gps(D(10), D(100))!.lon, 100, 'longitude may pass 90');
  assert.equal(gps(D(10), D(180, 0, 1)), undefined);
  assert.equal(gps(D(10), D(20), [], ['E', 'N']), undefined, 'N is not a longitude reference');
  assert.equal(gps(D(10), D(20), [], ['S', 'W'])!.lat, -10);
  assert.equal(gps(D(10, 59), D(20, 0, 59))!.lat, 10 + 59 / 60);
  const neg = (d: number, m: number, s: number) => { const b = Buffer.alloc(24); [[d, 1], [m, 1], [s, 1]].forEach(([n, q], i) => { b.writeInt32BE(n!, i * 8); b.writeInt32BE(q!, i * 8 + 4); }); return { tag: 2, type: 10, v: b } as V; };
  for (const [d, m, s] of [[-1, 0, 0], [10, -1, 0], [10, 0, -1]] as const) assert.equal(ex(tiff(false, [], undefined, [A(1, 'N'), neg(d, m, s), A(3, 'E'), R(4, ...D(20))])).gps, undefined, `${d} ${m} ${s}`);
  assert.equal(gps(D(10), D(20), [])!.alt, undefined, 'no altitude, none claimed');
  assert.equal(gps(D(10), D(20), [R(6, [0, 1])])!.alt, 0);
  assert.equal(gps(D(10), D(20), [R(6, [5, 0])])!.alt, undefined);
  assert.equal(gps(D(10), D(20), [{ tag: 5, type: 1, v: [0] }, R(6, [12, 1])])!.alt, 12);
  assert.equal(gps(D(0), D(0, 0, 1))!.lon, 1 / 3600, 'latitude 0 alone is not a missing fix');
  assert.equal(gps(D(0, 0, 1), D(0))!.lat, 1 / 3600, 'nor is longitude 0 alone');
  // the damaged cases say so, and a GPS IFD with no coordinates at all says nothing
  const only = (es: V[]) => ex(tiff(false, [], undefined, es));
  assert.equal(only([A(1, 'N'), A(3, 'E')]).gps, undefined);
  assert.deepEqual(only([A(1, 'N'), A(3, 'E')]).warnings, []);
  assert.equal(only([R(2, ...D(10))]).gps, undefined);
  assert.deepEqual(only([R(2, ...D(10))]).warnings, ['GPS: the coordinates are missing or not valid']);
  assert.deepEqual(only([R(4, ...D(10))]).warnings, ['GPS: the coordinates are missing or not valid']);
  assert.equal(gps([[10, 1], [0, 1], [0, 1], [5, 1]], D(20)), undefined, 'four values are not degrees, minutes, seconds');
  assert.equal(only([A(1, 'N'), R(2, [10, 1], [0, 1], [0, 1]), A(3, 'E')]).gps, undefined, 'no longitude value');
  assert.equal(gps([[10, 1], [0, 0], [0, 1]], D(20)), undefined, 'a zero denominator anywhere');
  // GPS time
  const t = (ds: string | undefined, ts: [number, number][] | undefined) => gps(D(10), D(20), [...(ds === undefined ? [] : [A(29, ds)]), ...(ts ? [R(7, ...ts)] : [])])!.time;
  assert.equal(t('2024:07:04', [[0, 1], [0, 1], [0, 1]]), '2024-07-04T00:00:00.000Z', 'midnight is a time');
  assert.equal(t('2024:07:04', [[23, 1], [59, 1], [59, 1]]), '2024-07-04T23:59:59.000Z');
  assert.equal(t('2024:07:04', [[12, 1], [30, 1], [9, 2]]), '2024-07-04T12:30:04.000Z', 'fractions of a second are dropped');
  for (const bad of [[[24, 1], [0, 1], [0, 1]], [[1, 1], [60, 1], [0, 1]], [[1, 1], [0, 1], [60, 1]], [[1, 1], [0, 1]], [[1, 1], [0, 1], [0, 1], [0, 1]], [[1, 1], [0, 0], [0, 1]], [[1, 0], [0, 1], [0, 1]], [[1, 1], [0, 1], [1, 0]]] as [number, number][][]) assert.equal(t('2024:07:04', bad), undefined, JSON.stringify(bad));
  assert.equal(t('2024:07:04', undefined), undefined);
  assert.equal(t(undefined, [[1, 1], [0, 1], [0, 1]]), undefined);
  for (const bad of ['x2024:07:04', '2024:07:04x', '2024:13:04', '2024:04:31', '2024:07:32', '2024-07-04']) assert.equal(t(bad, [[1, 1], [0, 1], [0, 1]]), undefined, bad);
  assert.equal(t('2024:07:31', [[1, 1], [0, 1], [0, 1]]), '2024-07-31T01:00:00.000Z');
  assert.equal(t('2024:12:31', [[1, 1], [0, 1], [0, 1]]), '2024-12-31T01:00:00.000Z');
  const neg3 = Buffer.alloc(24);
  [[-1, 1], [0, 1], [0, 1]].forEach(([n, q], i) => { neg3.writeInt32BE(n!, i * 8); neg3.writeInt32BE(q!, i * 8 + 4); });
  assert.equal(gps(D(10), D(20), [A(29, '2024:07:04'), { tag: 7, type: 10, v: neg3 }])!.time, undefined, 'a negative hour');
  // heading
  const h = (...pairs: [number, number][]) => gps(D(10), D(20), pairs.length ? [R(17, ...pairs)] : [])!.direction;
  assert.deepEqual([h(), h([0, 1]), h([359, 1]), h([3599, 10]), h([360, 1]), h([361, 1])], [undefined, 0, 359, 359.9, undefined, undefined]);
  assert.equal(gps(D(10), D(20), [{ tag: 17, type: 10, v: (() => { const b = Buffer.alloc(8); b.writeInt32BE(-5); b.writeInt32BE(1, 4); return b; })() }])!.direction, undefined);
  assert.equal(gps(D(10), D(20), [R(17, [5, 0])])!.direction, undefined);
});

test('exposure text rounds only when the fraction is within one percent of whole', () => {
  assert.deepEqual([0.3, 0.625, 1 / 100.4, 0.0125, 1 / 250.4, 0.9, 1.25, 1.5, 59.99, 0.00125].map(formatExposure), ['1/3.3', '1/1.6', '1/100', '1/80', '1/250', '1/1.1', '1.3s', '1.5s', '60s', '1/800']);
  assert.equal(formatExposure(1 / 1000.4), '1/1000');
  assert.equal(formatExposure(1 / 33.5), '1/33.5');
  assert.equal(formatExposure(0.9999), '1/1', 'just under a second');
  assert.equal(formatExposure(1.04), '1s', 'a little over a second keeps one decimal only when it has one');
});

test('camera makes: each vendor spelling folds to one name, and only the whole name does', () => {
  const same: [string[], string][] = [
    [['nikon', 'NIKON', 'Nikon Corporation', 'NIKON CORPORATION'], 'Nikon'],
    [['canon', 'Canon Inc', 'Canon Inc.', 'CANON INC.'], 'Canon'],
    [['sony', 'SONY', 'Sony Corporation'], 'Sony'],
    [['olympus', 'OLYMPUS IMAGING CORP.', 'Olympus Imaging Corp', 'OLYMPUS CORPORATION', 'Olympus Optical Co., Ltd.', 'OLYMPUS OPTICAL CO LTD', 'Olympus Optical Co. Ltd', 'Olympus Optical Co, Ltd.', 'Olympus Optical Co., Ltd'], 'Olympus'],
    [['fujifilm', 'FUJIFILM', 'Fuji Photo Film Co., Ltd.', 'FUJI PHOTO FILM CO LTD', 'Fuji Photo Film Co. Ltd', 'Fuji Photo Film Co, Ltd.', 'Fuji Photo Film Co., Ltd'], 'Fujifilm'],
    [['panasonic', 'PANASONIC'], 'Panasonic'],
    [['apple', 'APPLE'], 'Apple'],
    [['samsung', 'SAMSUNG ELECTRONICS', 'Samsung Electronics'], 'Samsung'],
    [['google', 'GOOGLE'], 'Google'],
    [['leica', 'LEICA CAMERA AG', 'Leica Camera AG'], 'Leica'],
    [['pentax', 'PENTAX Corporation', 'RICOH IMAGING COMPANY, LTD.', 'RICOH IMAGING COMPANY LTD', 'Ricoh Imaging Company, Ltd', 'RICOH IMAGING COMPANY LTD.'], 'Pentax'],
    [['hasselblad', 'HASSELBLAD'], 'Hasselblad'],
    [['gopro', 'GoPro'], 'GoPro'],
    [['dji', 'DJI'], 'DJI'],
  ];
  for (const [names, want] of same) {
    for (const n of names) {
      assert.equal(normaliseCamera(n, undefined), want, n);
      assert.equal(normaliseCamera(n, 'M1'), `${want} M1`, n);
    }
  }
  const notSame = ['Nikon Corp', 'xnikon', 'nikon x', 'Canon Inc.x', 'xcanon', 'Canon Incx', 'xsony', 'sony x', 'xolympus', 'olympus imaging', 'Olympus Optical Co', 'xfujifilm', 'fujifilmx', 'fuji', 'Fuji Photo Film', 'xpanasonic', 'panasonicx', 'xapple', 'applex', 'xsamsung', 'samsung electronic', 'samsung x', 'xgoogle', 'googlex', 'xleica', 'leicax', 'xleica camera ag', 'leica camera agx', 'xpentax', 'pentax x', 'pentax corp', 'xricoh imaging company ltd', 'ricoh imaging company ltd x', 'xhasselblad', 'hasselbladx', 'xgopro', 'goprox', 'xdji', 'djix'];
  for (const n of notSame) assert.equal(normaliseCamera(n, undefined), n, n);
  assert.equal(normaliseCamera('ricoh imaging company, ltd. x', undefined), 'ricoh imaging company, ltd. x');
});

test('camera names: the model may repeat the brand in any case, and another brand in the model is kept', () => {
  const cases: [string, string, string][] = [
    ['Unknown Maker', 'unknown maker Model 1', 'Unknown Maker Model 1'],
    ['Unknown Maker', 'UNKNOWN MAKER Model 1', 'Unknown Maker Model 1'],
    ['Unknown', 'Unknown', 'Unknown'],
    ['Unknown', 'UNKNOWN', 'Unknown'],
    ['Unknown', 'Unknownish 5', 'Unknown Unknownish 5'],
    ['Canon', 'Nikon D850', 'Canon Nikon D850'],
    ['Canon', 'Canon', 'Canon'],
    ['Canon', 'canon EOS R', 'Canon EOS R'],
    ['Canon', 'EOS Canon', 'Canon EOS Canon'],
    ['Sony', 'Canon', 'Sony Canon'],
  ];
  for (const [mk, md, want] of cases) assert.equal(normaliseCamera(mk, md), want, `${mk} / ${md}`);
});

test('the Exif fields: fallbacks, limits of valid values, and what is said when a value is not usable', () => {
  const ifd = (e0: V[], e: V[] = []) => ex(tiff(false, e0, e));
  assert.equal(ifd([A(0x0132, '2024:07:04 18:30:15')]).takenAt!.local, '2024-07-04T18:30:15', 'the DateTime tag stands in for the original time');
  assert.equal(ifd([A(0x0132, '2020:01:01 00:00:00')], [A(0x9003, '2024:07:04 18:30:15')]).takenAt!.local, '2024-07-04T18:30:15');
  const off = (e: V[]) => ifd([], [A(0x9003, '2024:07:04 18:30:15'), ...e]).takenAt!.offset;
  assert.equal(off([A(0x9011, '+02:00'), A(0x9010, '+05:00')]), '+02:00', 'the original-time offset wins');
  assert.equal(off([A(0x9010, '+05:00')]), undefined, 'the file-time offset says nothing about the original time when that is given');
  assert.equal(ifd([A(0x0132, '2024:07:04 18:30:15')], [A(0x9010, '+05:00')]).takenAt!.offset, '+05:00', 'but it does when only the file time is known');
  const bad = ifd([], [A(0x9003, '2024:99:99 18:30:15')]);
  assert.equal(bad.takenAt, undefined);
  assert.deepEqual(bad.warnings, ['the capture time is not a valid date']);
  assert.deepEqual(ifd([A(0x010f, 'Canon')]).warnings, []);
  assert.equal(ifd([], [A(0x9004, '2024:07:04 19:00:01')]).digitizedAt, '2024-07-04T19:00:01');
  assert.equal(ifd([], [A(0x9004, 'yesterday')]).digitizedAt, undefined);
  assert.equal(ifd([], []).digitizedAt, undefined);
  assert.deepEqual([0, 1, 8, 9, 65535].map((o) => ifd([S(0x0112, o)]).orientation), [undefined, 1, 8, undefined, undefined]);
  assert.equal(ifd([]).orientation, undefined);
  const r = (tag: number, p: [number, number]) => ifd([], [R(tag, p)]);
  assert.deepEqual([r(0x829a, [0, 1]).exposureTime, r(0x829a, [0, 1]).exposure, r(0x829a, [1, 250]).exposureTime], [undefined, undefined, 0.004]);
  assert.equal(ifd([], [{ tag: 0x829a, type: 10, v: (() => { const b = Buffer.alloc(8); b.writeInt32BE(-1); b.writeInt32BE(250, 4); return b; })() }]).exposureTime, undefined, 'a negative time is no time');
  assert.deepEqual([r(0x829d, [0, 1]).fNumber, r(0x829d, [28, 10]).fNumber, r(0x920a, [0, 1]).focalLength, r(0x920a, [50, 1]).focalLength], [undefined, 2.8, undefined, 50]);
  assert.equal(ifd([], []).fNumber, undefined);
  assert.equal(ifd([], []).focalLength, undefined);
  assert.deepEqual([ifd([], [S(0x8831, 800)]).iso, ifd([], [S(0x8827, 200), S(0x8831, 800)]).iso, ifd([], [S(0x8827, 0), S(0x8831, 800)]).iso, ifd([], [S(0x8827, 0)]).iso, ifd([]).iso], [800, 200, 0 || undefined, undefined, undefined].map((x, i) => (i === 2 ? undefined : x)));
  assert.deepEqual([ifd([], [S(0x9209, 25)]).flash, ifd([], [S(0x9209, 0)]).flash, ifd([], [S(0x9209, 1)]).flash, ifd([]).flash], [{ fired: true, raw: 25 }, { fired: false, raw: 0 }, { fired: true, raw: 1 }, undefined]);
  assert.deepEqual([ifd([], [S(0xa405, 35)]).focalLength35, ifd([], [L(0xa002, 6000)]).width, ifd([], [L(0xa003, 4000)]).height], [35, 6000, 4000]);
  assert.deepEqual(ifd([A(0x0131, 'Fw 1'), A(0x010e, 'Desc'), A(0x013b, 'Art'), A(0x8298, 'Rts')]).software, 'Fw 1');
  assert.deepEqual([ifd([A(0x010e, 'Desc')]).description, ifd([A(0x013b, 'Art')]).artist, ifd([A(0x8298, 'Rts')]).copyright], ['Desc', 'Art', 'Rts']);
});

test('thumbnails: both numbers are needed, the length must be above zero, and the place may start at 8 and end at the last byte', () => {
  const mk = (...e: V[]) => ex(tiff(false, [A(0x010f, 'Canon')], undefined, undefined, e));
  const total = tiff(false, [A(0x010f, 'Canon')], undefined, undefined, [L(0x0201, 8), L(0x0202, 1)]).length;
  assert.deepEqual(mk(L(0x0201, 8), L(0x0202, 1)).thumbnail, { offset: 8, length: 1 });
  assert.deepEqual(mk(L(0x0201, total - 5), L(0x0202, 5)).thumbnail, { offset: total - 5, length: 5 }, 'ends exactly at the end of the data');
  assert.equal(mk(L(0x0201, total - 5), L(0x0202, 6)).thumbnail, undefined);
  assert.equal(mk(L(0x0201, 7), L(0x0202, 5)).thumbnail, undefined);
  const w = 'IFD1: the thumbnail lies outside the data';
  assert.deepEqual(mk(L(0x0201, 100)).warnings, [w], 'an offset with no length');
  assert.deepEqual(mk(L(0x0202, 100)).warnings, [w], 'a length with no offset');
  assert.deepEqual(mk(L(0x0201, 8), L(0x0202, 0)).warnings, [w], 'a zero length');
  assert.equal(mk(L(0x0201, 8), L(0x0202, 0)).thumbnail, undefined);
  assert.deepEqual(mk(L(0x0201, 8), L(0x0202, 20)).warnings, []);
  assert.deepEqual(mk().warnings, []);
  assert.equal(mk().thumbnail, undefined);
});

function rawJpeg(...parts: (Buffer | number[])[]): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p)))]);
}

test('JPEG: markers are walked exactly: padding, standalone markers, the end of the image, short segments and the end of the file', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  const e = exifSeg(t);
  const found = (b: Buffer) => find(b).tiff !== undefined;
  assert.equal(found(rawJpeg(e)), true, 'a segment that ends exactly at the end of the file');
  assert.deepEqual(find(rawJpeg(e)).warnings, []);
  assert.equal(found(rawJpeg([0xff, 0xff, 0xff], e)), true, 'fill bytes before a marker');
  assert.equal(found(rawJpeg([0xff, 0x01], e)), true, 'TEM has no length');
  for (const m of [0xd0, 0xd4, 0xd7]) assert.equal(found(rawJpeg([0xff, m], e)), true, `RST ${m.toString(16)} has no length`);
  assert.equal(found(rawJpeg([0xff, 0xd8], e)), true, 'a second SOI has no length');
  assert.equal(found(rawJpeg([0xff, 0xcf, 0, 4, 1, 1], e)), true, 'a marker next to the standalone range has a length');
  assert.equal(found(rawJpeg([0xff, 0xe0, 0, 2], e)), true, 'a segment of length 2 is empty and well formed');
  assert.deepEqual(find(rawJpeg([0xff, 0xe0, 0, 2], e)).warnings, []);
  assert.equal(found(rawJpeg([0xff, 0xd9], e)), false, 'nothing after the end of the image');
  assert.equal(found(rawJpeg([0xff, 0xda, 0, 2], e)), false, 'nothing after the start of the scan');
  for (const len of [0, 1]) {
    const r = find(rawJpeg([0xff, 0xe0, 0, len, 0, 0, 0, 0], e));
    assert.deepEqual([r.tiff, r.warnings], [undefined, ['JPEG: a segment is longer than the file']], `length ${len}`);
  }
  assert.deepEqual(find(rawJpeg([0xff, 0xe0, 0, 200], e)).warnings, ['JPEG: a segment is longer than the file']);
  assert.deepEqual(find(rawJpeg([0xff, 0xe0, 0, 2, 0x00, 0x11, 0x22, 0x33])).warnings, ['JPEG: a marker is missing, stopped reading']);
  assert.deepEqual(find(rawJpeg([0xff, 0xe0, 0, 2, 0x12, 0x34, 0x56, 0x78], e)).tiff, undefined);
  assert.equal(found(rawJpeg([0xff, 0xe0, 0, 6, 0, 0, 0, 0], e)), true);
  assert.deepEqual(find(Buffer.from('ffd8ffe0', 'hex')).warnings, [], 'three bytes of marker and nothing else is the end');
  assert.deepEqual(find(Buffer.from('ffd8ffe000', 'hex')).warnings, []);
  assert.deepEqual(find(Buffer.from('ffd8ff', 'hex')).warnings, []);
  assert.deepEqual(find(Buffer.from('ffd8ffe00002', 'hex')).warnings, [], 'a segment header with an empty body ends the file');
  assert.deepEqual(find(Buffer.from('ffd8ffe000020011', 'hex')).warnings, [], 'fewer than four bytes after a segment are not looked at');
});

test('JPEG: only an Exif or XMP APP1 and a Photoshop APP13 are looked at; look-alikes in other segments are ignored', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  const ps = photoshop(iim([2, 5, 'T']));
  const f = (...s: Buffer[]) => find(jpeg(...s));
  assert.equal(f(seg(0xe1, Buffer.from('Exif\0\0'))).tiff, undefined, 'six bytes of Exif header and no TIFF');
  assert.deepEqual(read(jpeg(seg(0xe1, Buffer.from('Exif\0\0')))).warnings, []);
  assert.equal(f(seg(0xe1, Buffer.from('Exif\0\0x'))).tiff!.length, 1);
  assert.equal(f(seg(0xe1, Buffer.from('Exfi\0\0abcdefgh'))).tiff, undefined);
  assert.equal(f(seg(0xe1, Buffer.from('some other APP1 payload that is long enough'))).xmp, undefined, 'unknown APP1');
  assert.equal(f(seg(0xe1, Buffer.from('some other APP1 payload that is long enough')), xmpSeg(XMP)).xmp!.includes('rdf:RDF'), true);
  assert.equal(f(seg(0xe2, Buffer.from('http://ns.adobe.com/xap/1.0/\0' + XMP))).xmp, undefined, 'XMP in the wrong segment');
  assert.equal(f(seg(0xe2, Buffer.concat([Buffer.from('Exif\0\0'), t]))).tiff, undefined, 'Exif in the wrong segment');
  assert.equal(f(seg(0xe2, ps)).iptc, undefined, 'a Photoshop block in the wrong segment');
  assert.equal(f(seg(0xed, ps)).iptc!.length > 0, true);
  assert.equal(f(seg(0xed, Buffer.from('Photoshop 4.0\0xxxxxxxxxxxxxxxx'))).iptc, undefined);
  assert.equal(f(seg(0xed, ps.subarray(1))).iptc, undefined);
  assert.equal(f(seg(0xed, ps), seg(0xed, photoshop(iim([2, 5, 'Second'])))).iptc!.equals(f(seg(0xed, ps)).iptc!), true, 'the first block wins');
  assert.equal(f(xmpSeg(XMP), xmpSeg(XMP.replace('Sunset', 'Second'))).xmp!.includes('Second'), false, 'the first XMP wins');
});

test('XMP size limit in a JPEG: a packet of exactly the limit is read, one byte more is refused with the limit named', () => {
  const x = '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>';
  const n = Buffer.byteLength(x);
  assert.equal(find(jpeg(xmpSeg(x)), { maxXmpBytes: n }).xmp, x);
  const over = find(jpeg(xmpSeg(x)), { maxXmpBytes: n - 1 });
  assert.equal(over.xmp, undefined);
  assert.deepEqual(over.warnings, ['XMP: larger than the limit, ignored']);
});

test('PNG and WebP: the chunk walk reads exactly to the end, in both directions', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  const crc = Buffer.alloc(4);
  const chunk = (type: string, body: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(body.length); return Buffer.concat([l, Buffer.from(type, 'latin1'), body, crc]); };
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  assert.deepEqual(find(Buffer.concat([sig, chunk('eXIf', t)])).warnings, [], 'the last chunk ends exactly at the end of the file, no IEND');
  assert.equal(find(Buffer.concat([sig, chunk('eXIf', t)])).tiff!.equals(t), true);
  assert.deepEqual(find(Buffer.concat([sig, chunk('IEND', Buffer.alloc(0))])).warnings, []);
  assert.deepEqual(find(Buffer.concat([sig, chunk('IEND', Buffer.alloc(0))])).tiff, undefined);
  const lone = find(Buffer.concat([sig, chunk('eXIf', Buffer.alloc(0))]));
  assert.equal(lone.tiff!.length, 0, 'a chunk of length 0 that is the last 12 bytes is still a chunk');
  assert.ok(read(Buffer.concat([sig, chunk('eXIf', Buffer.alloc(0))])).warnings.some((w) => /^EXIF: too short/.test(w)));
  const cut = Buffer.concat([sig, chunk('eXIf', t)]).subarray(0, -1);
  assert.deepEqual(find(cut).warnings, ['PNG: a chunk is longer than the file']);
  assert.equal(find(cut).tiff, undefined);
  const huge = Buffer.concat([sig, chunk('eXIf', t)]);
  huge.writeUInt32BE(0xffffffff, 8);
  assert.deepEqual(find(huge).warnings, ['PNG: a chunk is longer than the file']);
  assert.equal(find(Buffer.concat([sig, chunk('IEND', Buffer.alloc(0)), chunk('eXIf', t)])).tiff, undefined, 'nothing after IEND');
  assert.equal(find(Buffer.concat([sig, chunk('tEXt', Buffer.from('a\0b')), chunk('eXIf', t)])).tiff!.equals(t), true);
  assert.equal(find(Buffer.concat([sig, chunk('eXIf', t), chunk('eXIf', tiff(false, [A(0x010f, 'Other')]))])).tiff!.equals(t), true, 'the first eXIf wins');
  assert.equal(find(Buffer.concat([sig, chunk('eXTf', t)])).tiff, undefined);
  assert.deepEqual(find(Buffer.concat([sig, chunk('IEND', Buffer.alloc(0))])).xmp, undefined);
  assert.deepEqual(read(Buffer.concat([sig, chunk('eXIf', t)])).warnings, []);
});

test('PNG XMP in an iTXt chunk: the keyword, the flags, the two strings, and the size limit', () => {
  const crc = Buffer.alloc(4);
  const chunk = (type: string, body: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(body.length); return Buffer.concat([l, Buffer.from(type, 'latin1'), body, crc]); };
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const itxt = (text: string, o: { comp?: number; lang?: string; trans?: string; key?: string } = {}) => Buffer.concat([Buffer.from(`${o.key ?? 'XML:com.adobe.xmp'}\0`, 'latin1'), Buffer.from([o.comp ?? 0, 0]), Buffer.from(`${o.lang ?? ''}\0${o.trans ?? ''}\0`, 'utf8'), Buffer.from(text, 'utf8')]);
  const png = (body: Buffer) => Buffer.concat([sig, chunk('iTXt', body), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(find(png(itxt(XMP))).xmp, XMP);
  assert.equal(find(png(itxt(XMP, { lang: 'en', trans: 'Ünïcode' }))).xmp, XMP, 'language and translated keyword are skipped');
  assert.equal(find(png(itxt('<é/>'))).xmp, '<é/>', 'text is UTF-8');
  assert.deepEqual(find(png(itxt(XMP))).warnings, []);
  const comp = find(png(itxt(XMP, { comp: 1 })));
  assert.equal(comp.xmp, undefined);
  assert.deepEqual(comp.warnings, ['XMP: compressed or oversized iTXt, ignored']);
  assert.equal(find(png(itxt(XMP, { key: 'Comment' }))).xmp, undefined, 'another keyword is not XMP');
  assert.deepEqual(find(png(itxt(XMP, { key: 'Comment' }))).warnings, []);
  assert.equal(find(png(itxt(XMP, { key: 'XML:com.adobe.xmq' }))).xmp, undefined);
  const x = '<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>';
  assert.equal(find(png(itxt(x)), { maxXmpBytes: Buffer.byteLength(x) }).xmp, x, 'exactly the limit');
  assert.equal(find(png(itxt(x)), { maxXmpBytes: Buffer.byteLength(x) - 1 }).xmp, undefined);
  assert.deepEqual(find(png(itxt(x)), { maxXmpBytes: Buffer.byteLength(x) - 1 }).warnings, ['XMP: compressed or oversized iTXt, ignored']);
  const noStrings = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0', 'latin1'), Buffer.from([0, 0])]);
  assert.equal(find(png(noStrings)).xmp, '');
  const oneNul = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0', 'latin1'), Buffer.from([0, 0]), Buffer.from('en\0text-without-second-nul')]);
  assert.equal(find(png(oneNul)).xmp, '', 'a missing second string leaves no text');
  const big = Buffer.concat([sig, chunk('iTXt', itxt('x'.repeat((1 << 20) + 1))), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(find(big).xmp, undefined, 'the default is a megabyte');
  const ok = Buffer.concat([sig, chunk('iTXt', itxt('x'.repeat(1 << 20))), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(find(ok).xmp!.length, 1 << 20);
  assert.equal(find(Buffer.concat([sig, chunk('iTXt', itxt('first')), chunk('iTXt', itxt('second'))])).xmp, 'first');
});

test('WebP: chunks are walked with their padding, EXIF and XMP are taken from the first of each', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  const chunk = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.write(type, 0, 'latin1'); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body, Buffer.alloc(body.length % 2)]); };
  const riff = (...cs: Buffer[]) => { const body = Buffer.concat([Buffer.from('WEBP'), ...cs]); const h = Buffer.alloc(8); h.write('RIFF', 0, 'latin1'); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); };
  assert.deepEqual(find(riff(chunk('EXIF', t))).warnings, []);
  assert.equal(find(riff(chunk('EXIF', t))).tiff!.equals(t), true);
  assert.equal(find(riff(chunk('VP8 ', Buffer.alloc(5)), chunk('EXIF', t))).tiff!.equals(t), true, 'an odd-sized chunk is padded to even');
  assert.equal(find(riff(chunk('VP8 ', Buffer.alloc(4)), chunk('EXIF', t))).tiff!.equals(t), true);
  assert.equal(find(riff(chunk('EXIF', t), chunk('EXIF', tiff(false, [A(0x010f, 'Other')])))).tiff!.equals(t), true);
  assert.equal(find(riff(chunk('EXIT', t))).tiff, undefined);
  assert.equal(find(riff(chunk('XMP ', Buffer.from(XMP)))).xmp, XMP);
  assert.equal(find(riff(chunk('XMP ', Buffer.from('first')), chunk('XMP ', Buffer.from('second')))).xmp, 'first');
  assert.equal(find(riff(chunk('XMP', Buffer.from(XMP)))).xmp, undefined);
  assert.equal(find(riff(chunk('EXIF', Buffer.from(XMP)))).xmp, undefined);
  assert.equal(find(riff(chunk('XMP ', Buffer.from('abcd')), chunk('EXIF', t))).tiff!.equals(t), true);
  assert.equal(find(riff(chunk('XMP ', Buffer.from('abcd')), chunk('XMP ', Buffer.from('xy')))).xmp, 'abcd');
  assert.equal(find(riff(chunk('XMP ', Buffer.from('abcd'))), { maxXmpBytes: 4 }).xmp, 'abcd', 'exactly the limit');
  assert.equal(find(riff(chunk('XMP ', Buffer.from('abcd'))), { maxXmpBytes: 3 }).xmp, undefined);
  assert.equal(find(riff(chunk('XMP ', Buffer.alloc((1 << 20) + 1, 0x78)))).xmp, undefined, 'the default is a megabyte');
  assert.equal(find(riff(chunk('XMP ', Buffer.alloc(1 << 20, 0x78)))).xmp!.length, 1 << 20);
  const last = riff(chunk('EXIF', t));
  assert.equal(find(last.subarray(0, -1)).tiff, undefined);
  assert.deepEqual(find(last.subarray(0, -1)).warnings, ['WebP: a chunk is longer than the file']);
  const huge = Buffer.from(last);
  huge.writeUInt32LE(0xffffffff, 16);
  assert.deepEqual(find(huge).warnings, ['WebP: a chunk is longer than the file']);
  const prefixed = riff(chunk('EXIF', Buffer.concat([Buffer.from('Exif\0\0'), t])));
  assert.equal(find(prefixed).tiff!.equals(t), true, 'the Exif header some writers add is dropped');
  assert.deepEqual(find(riff()).warnings, []);
  assert.equal(find(riff(Buffer.alloc(8))).tiff, undefined);
  assert.deepEqual(find(riff(chunk('ABCD', Buffer.alloc(0)))).warnings, [], 'an empty chunk at the very end');
  const empty = find(riff(chunk('EXIF', Buffer.alloc(0))));
  assert.equal(empty.tiff!.length, 0);
});

test('file type: each signature is checked in full, and the smallest valid files are recognised', () => {
  assert.throws(() => find(Buffer.from('ffd8', 'hex')), /not a JPEG/);
  assert.deepEqual(find(Buffer.from('ffd8ff', 'hex')).warnings, [], 'three bytes are a JPEG');
  assert.throws(() => find(Buffer.from('ffd8ee', 'hex')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('ff00ff', 'hex')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('00d8ff', 'hex')), /not a JPEG/);
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  assert.deepEqual(find(sig).warnings, [], 'eight bytes are a PNG');
  const badPng = Buffer.from(sig);
  badPng[0] = 0x88;
  assert.throws(() => find(badPng), /not a JPEG/);
  const badPng2 = Buffer.from(sig);
  badPng2[7] = 0x0b;
  assert.throws(() => find(badPng2), /not a JPEG/);
  const riffHead = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
  assert.deepEqual(find(riffHead).warnings, [], 'twelve bytes are a WebP');
  assert.throws(() => find(Buffer.from('RIFF\0\0\0\0WEBQ', 'latin1')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('RIFX\0\0\0\0WEBP', 'latin1')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('RIFF\0\0\0\0WAVE', 'latin1')), /not a JPEG/);
  assert.deepEqual(find(Buffer.from('II*\0', 'latin1')).warnings, [], 'four bytes are a TIFF');
  assert.deepEqual(find(Buffer.from('MM\0*', 'latin1')).warnings, []);
  assert.throws(() => find(Buffer.from('II*', 'latin1')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('IM*\0', 'latin1')), /not a JPEG/);
  assert.throws(() => find(Buffer.from('XX*\0', 'latin1')), /not a JPEG/);
  assert.equal(find(Buffer.from('MM\0*', 'latin1')).iptc, undefined);
  assert.equal(find(Buffer.from('MM\0*', 'latin1')).xmp, undefined);
  assert.equal(find(Buffer.from('II*\0', 'latin1')).tiff!.length, 4);
});

/** A Photoshop 8BIM block with a named 0x0404 resource, or the given raw resources. */
function psBlock(...resources: { id: number; name?: string; data: Buffer }[]): Buffer {
  const parts = resources.map((r) => {
    const name = Buffer.from(r.name ?? '', 'latin1');
    const nm = Buffer.concat([Buffer.from([name.length]), name]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(r.data.length);
    const id = Buffer.alloc(2);
    id.writeUInt16BE(r.id);
    return Buffer.concat([Buffer.from('8BIM'), id, nm, Buffer.alloc(nm.length % 2), size, r.data, Buffer.alloc(r.data.length % 2)]);
  });
  return Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), ...parts]);
}

test('Photoshop blocks: names of any length are stepped over, and the resource list is read to its last byte', () => {
  const data = iim([2, 5, 'Named']);
  for (const name of ['', 'a', 'ab', 'abc', 'abcd', 'abcde']) {
    const b = psBlock({ id: 0x0421, name, data: Buffer.from('xyz') }, { id: 0x0404, name, data });
    assert.equal(read(jpeg(seg(0xed, b))).iptc!.title, 'Named', `name "${name}"`);
  }
  const empty = psBlock({ id: 0x0404, data: Buffer.alloc(0) });
  assert.equal(find(jpeg(seg(0xed, empty))).iptc!.length, 0, 'a resource of size 0 that is the last thing in the block');
  assert.notEqual(read(jpeg(seg(0xed, empty))).iptc, undefined);
  const namedEmpty = psBlock({ id: 0x0404, name: 'ab', data: Buffer.alloc(0) });
  assert.notEqual(read(jpeg(seg(0xed, namedEmpty))).iptc, undefined, 'a named resource with the size field in the last four bytes');
  const cut = psBlock({ id: 0x0404, name: 'ab', data: Buffer.alloc(0) }).subarray(0, -1);
  const r = read(jpeg(seg(0xed, cut)));
  assert.equal(r.iptc, undefined);
  assert.deepEqual(r.warnings, []);
  const justHeader = Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), Buffer.from('8BIM\x04\x04\0', 'latin1')]);
  assert.deepEqual(read(jpeg(seg(0xed, justHeader))).warnings, [], 'a header and a fragment is not looked at');
  assert.deepEqual(read(jpeg(seg(0xed, Buffer.from('Photoshop 3.0\0', 'latin1')))).warnings, []);
  const longName = Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), Buffer.from('8BIM\x04\x04\xf0', 'latin1'), Buffer.alloc(8)]);
  assert.equal(read(jpeg(seg(0xed, longName))).iptc, undefined, 'a name that runs past the block');
  const later = psBlock({ id: 0x0421, data: Buffer.from('abc') }, { id: 0x0404, data: iim([2, 5, 'Second resource']) });
  assert.equal(read(jpeg(seg(0xed, later))).iptc!.title, 'Second resource');
  const exactly = psBlock({ id: 0x0404, data: iim([2, 5, 'Last']) });
  assert.equal(read(jpeg(seg(0xed, exactly))).iptc!.title, 'Last');
  assert.deepEqual(read(jpeg(seg(0xed, exactly))).warnings, []);
  const twelve = Buffer.concat([Buffer.from('Photoshop 3.0\0', 'latin1'), Buffer.from('8BIM'), Buffer.from([0x04, 0x21, 0, 0]), Buffer.alloc(4)]);
  assert.equal(read(jpeg(seg(0xed, Buffer.concat([twelve, twelve])))).iptc, undefined, 'a block of 12-byte resources that has no IPTC');
});

test('IPTC: datasets are read to the last byte, text is Latin-1 unless declared UTF-8, dates must exist', () => {
  assert.deepEqual(parseIptc(iim([2, 5, 'A'])).warnings, []);
  assert.equal(parseIptc(iim([2, 5, 'A'])).title, 'A');
  const exact = Buffer.concat([iim([2, 5, 'AB']), Buffer.from([0x1c, 2, 120, 0, 0])]);
  assert.equal(parseIptc(exact).title, 'AB');
  assert.deepEqual(parseIptc(exact).warnings, [], 'an empty dataset in the last five bytes');
  assert.deepEqual(parseIptc(Buffer.from([0x1c, 2, 5, 0, 0])).warnings, []);
  assert.deepEqual(parseIptc(Buffer.from([0x1c, 2, 5, 0])).warnings, [], 'fewer than five bytes are not a dataset');
  assert.deepEqual(parseIptc(iim([2, 25, 'a'], [2, 25, 'b']), { maxDatasets: 2 }).warnings, []);
  assert.deepEqual(parseIptc(iim([2, 25, 'a'], [2, 25, 'b'], [2, 25, 'c']), { maxDatasets: 2 }).warnings, ['IPTC: more than 2 datasets, stopped reading']);
  assert.deepEqual(parseIptc(Buffer.from([0x1c, 2, 120, 0x80, 0, 0, 0])).warnings, ['IPTC: an extended-length dataset, stopped reading']);
  assert.deepEqual(parseIptc(Buffer.from([0x1c, 2, 120, 0, 9, 65])).warnings, ['IPTC: a dataset is longer than the block']);
  assert.deepEqual(parseIptc(Buffer.from([0x1d, 2, 120, 0, 1, 65])).warnings, ['IPTC: a dataset does not start with 0x1C, stopped reading']);
  // the UTF-8 declaration is record 1 dataset 90 with exactly ESC % G
  const utf = (rec: number, ds: number, data: string) => parseIptc(iim([rec, ds, data], [2, 90, Buffer.from('Zürich', 'utf8')])).city;
  assert.equal(utf(1, 90, '\u001b%G'), 'Zürich');
  assert.notEqual(utf(1, 90, '\u001b%H'), 'Zürich');
  assert.notEqual(utf(2, 90, '\u001b%G'), 'Zürich', 'record 2 is not the envelope');
  assert.notEqual(utf(1, 91, '\u001b%G'), 'Zürich');
  assert.notEqual(utf(1, 90, 'x'), 'Zürich');
  // single and repeated fields come from record 2 only
  const i = parseIptc(iim([1, 5, 'envelope title'], [2, 5, 'real title'], [1, 25, 'envelope kw'], [2, 25, 'kw1']));
  assert.deepEqual([i.title, i.keywords], ['real title', ['kw1']]);
  assert.equal(parseIptc(iim([2, 5, 'first'], [2, 5, 'second'])).title, 'first');
  assert.deepEqual(parseIptc(iim([2, 25, 'a'], [2, 25, ''], [2, 25, 'b'])).keywords, ['a', 'b'], 'empty keywords are dropped');
  assert.equal(parseIptc(iim([2, 5, ''], [2, 5, 'second'])).title, undefined, 'an empty first title is the title');
  assert.deepEqual([parseIptc(iim([2, 105, 'H'])).headline, parseIptc(iim([2, 110, 'C'])).credit, parseIptc(iim([2, 115, 'S'])).source, parseIptc(iim([2, 116, 'R'])).copyright, parseIptc(iim([2, 92, 'L'])).sublocation, parseIptc(iim([2, 95, 'P'])).state], ['H', 'C', 'S', 'R', 'L', 'P']);
  const date = (s: string) => parseIptc(iim([2, 55, s])).dateCreated;
  assert.deepEqual([date('20240704'), date('20240229'), date('20240230'), date('00500101'), date('20230229'), date('20240431'), date('20241301'), date('20240001'), date('20240132'), date('2024070'), date('202407044'), date('x20240704'), date('20240704x'), date('')], ['2024-07-04', '2024-02-29', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  assert.equal(parseIptc(iim([2, 5, 'x'])).dateCreated, undefined);
});

test('XMP: the packet is found by its element, and what is wrong with it is said', () => {
  const small = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="3"/></rdf:RDF></x:xmpmeta>';
  assert.equal(parseXmp(small).rating, 3);
  assert.equal(parseXmp(small.replace(/x:xmpmeta/g, 'xmpmeta').replace('xmlns:x="adobe:ns:meta/"', '')).rating, 3, 'an xmpmeta without a prefix');
  assert.equal(parseXmp('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="2"/></rdf:RDF>').rating, 2, 'bare RDF');
  assert.throws(() => parseXmp('just text'), /no XMP packet found/);
  assert.throws(() => parseXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/">'), /no XMP packet found/, 'no closing tag at all');
  assert.throws(() => parseXmp('</x:xmpmeta>'), /no XMP packet found/, 'a closing tag and no start');
  assert.throws(() => parseXmp('<!doctype x>' + small), /document type declarations are not accepted/);
  assert.throws(() => parseXmp('<!ENTITY x "y">' + small), /document type declarations are not accepted/);
  assert.throws(() => parseXmp(small, { maxXmpBytes: 100 }), /not acceptable XML/);
  assert.doesNotThrow(() => parseXmp(small, { maxXmpBytes: small.length }));
  assert.throws(() => parseXmp(small, { maxXmpBytes: small.length - 1 }), /not acceptable XML/);
  assert.equal(parseXmp(`<?xpacket begin=""?>junk before <x:xmpmeta xmlns:x="adobe:ns:meta/"/>junk after`.replace('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>', small) + '<?xpacket end="w"?>').rating, 3, 'text before and after the packet is cut off');
  const r = parseXmp(small.replace('<rdf:Description', '<rdf:Description xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:Credit="AFP" xmp:Label="Red"'));
  assert.deepEqual([r.credit, r.label], ['AFP', 'Red']);
});

test('XMP: lists, language alternatives and properties, from attributes or elements, in every description', () => {
  const doc = (body: string, attrs = '') => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:tiff="http://ns.adobe.com/tiff/1.0/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/">${body}</rdf:RDF></x:xmpmeta>`;
  const d = (inner: string, attrs = '') => `<rdf:Description ${attrs}>${inner}</rdf:Description>`;
  assert.equal(parseXmp(doc(d('<xmp:Rating>5</xmp:Rating>'))).rating, 5, 'an element, not an attribute');
  assert.equal(parseXmp(doc(d('<xmp:Rating>6</xmp:Rating>'))).rating, undefined);
  assert.equal(parseXmp(doc(d('<xmp:Rating>50</xmp:Rating>'))).rating, undefined, 'the whole value must be one digit');
  assert.equal(parseXmp(doc(d('<xmp:Rating>x5</xmp:Rating>'))).rating, undefined);
  assert.equal(parseXmp(doc(d('<xmp:Rating>5x</xmp:Rating>'))).rating, undefined);
  assert.equal(parseXmp(doc(d('<xmp:Rating>  </xmp:Rating>'))).rating, undefined);
  assert.equal(parseXmp(doc(d(''))).rating, undefined);
  assert.equal(parseXmp(doc(d('<xmp:Rating><b>3</b></xmp:Rating>'))).rating, undefined, 'a property with children is not a plain value');
  assert.equal(parseXmp(doc(d('<xmp:Label> Blue </xmp:Label>'))).label, 'Blue');
  assert.equal(parseXmp(doc(d('<xmp:Label>   </xmp:Label>'))).label, undefined, 'blank is absent');
  assert.equal(parseXmp(doc(d('') + d('', 'xmp:Label="Second"'))).label, 'Second', 'the next description is tried');
  assert.equal(parseXmp(doc(d('<xmp:Label>First</xmp:Label>') + d('', 'xmp:Label="Second"'))).label, 'First');
  assert.equal(parseXmp(doc(d('', 'xmp:Label=""') + d('', 'xmp:Label="Second"'))).label, undefined, 'an empty attribute is the answer');
  assert.equal(parseXmp(doc(d('<xmp:Label>Same</xmp:Label>'))).label, 'Same');
  assert.deepEqual([parseXmp(doc(d('<xmp:CreateDate>2024-01-02T03:04:05</xmp:CreateDate>'))).createDate, parseXmp(doc(d('<exif:DateTimeOriginal>2024-05-06T07:08:09</exif:DateTimeOriginal>'))).createDate, parseXmp(doc(d('<xmp:CreateDate>A</xmp:CreateDate><exif:DateTimeOriginal>B</exif:DateTimeOriginal>'))).createDate], ['2024-01-02T03:04:05', '2024-05-06T07:08:09', 'A']);
  assert.deepEqual([parseXmp(doc(d('<tiff:Make>Nikon</tiff:Make><tiff:Model>Z6</tiff:Model><photoshop:City>Nice</photoshop:City><photoshop:Country>FR</photoshop:Country><photoshop:Credit>AFP</photoshop:Credit>')))].map((x) => [x.make, x.model, x.city, x.country, x.credit]), [['Nikon', 'Z6', 'Nice', 'FR', 'AFP']]);
  assert.equal(parseXmp(doc('<other:Description xmlns:other="urn:x" xmp:Label="No"/>' + d('', 'xmp:Label="Yes"'))).label, 'Yes', 'only RDF descriptions');
  assert.equal(parseXmp(doc(`<rdf:Other xmp:Label="No"/>`)).label, undefined);
  assert.equal(parseXmp(doc(d('<other:Label xmlns:other="urn:x">No</other:Label>'))).label, undefined, 'the namespace matters');
  assert.equal(parseXmp(doc('<rdf:Description xmlns:q="http://ns.adobe.com/xap/1.0/" q:Label="Prefix-free"/>')).label, 'Prefix-free', 'the prefix does not matter');
  const li = (...x: string[]) => x.map((v) => `<rdf:li>${v}</rdf:li>`).join('');
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><rdf:Bag>${li('a', ' ', 'b')}</rdf:Bag></dc:subject>`))).keywords, ['a', 'b']);
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><rdf:Seq>${li('a')}</rdf:Seq></dc:subject>`))).keywords, ['a']);
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><rdf:Alt>${li('a')}</rdf:Alt></dc:subject>`))).keywords, ['a']);
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><rdf:Other>${li('a')}</rdf:Other></dc:subject>`))).keywords, [], 'only Seq, Bag and Alt are lists');
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><x:Bag xmlns:x="urn:x">${li('a')}</x:Bag></dc:subject>`))).keywords, []);
  assert.deepEqual(parseXmp(doc(d(`<dc:subject><rdf:Bag><rdf:ne>a</rdf:ne><x:li xmlns:x="urn:x">b</x:li>${li('c')}</rdf:Bag></dc:subject>`))).keywords, ['c'], 'only rdf:li items');
  assert.deepEqual(parseXmp(doc(d(`<dc:subject/>`))).keywords, []);
  assert.deepEqual(parseXmp(doc(d(''))).keywords, []);
  assert.deepEqual(parseXmp(doc(d(`<dc:creator><rdf:Seq>${li('Ana', 'Bo')}</rdf:Seq></dc:creator>`))).creators, ['Ana', 'Bo']);
  const alt = (inner: string) => parseXmp(doc(d(`<dc:title>${inner}</dc:title>`))).title;
  assert.equal(alt(`<rdf:Alt><rdf:li xml:lang="de">Hallo</rdf:li><rdf:li xml:lang="x-default">Hello</rdf:li></rdf:Alt>`), 'Hello');
  assert.equal(alt(`<rdf:Alt><rdf:li xml:lang="de">Hallo</rdf:li><rdf:li xml:lang="fr">Salut</rdf:li></rdf:Alt>`), 'Hallo', 'the first when none is the default');
  assert.equal(alt(`<rdf:Alt><rdf:li xml:lang="x-default">  </rdf:li></rdf:Alt>`), undefined);
  assert.equal(alt(`<rdf:Alt><rdf:li xml:lang="x-default"></rdf:li><rdf:li>Second</rdf:li></rdf:Alt>`), undefined, 'an empty default is the answer');
  assert.equal(alt(`<rdf:Alt></rdf:Alt>`), undefined);
  assert.equal(alt(`<rdf:Bag><rdf:li>Not an alt</rdf:li></rdf:Bag>`), undefined);
  assert.equal(alt(`plain text`), 'plain text', 'a plain element is its text');
  assert.equal(alt(`   `), undefined);
  assert.equal(alt(``), undefined);
  assert.equal(alt(`<x:Alt xmlns:x="urn:x"><x:li>No</x:li></x:Alt>`), undefined, 'the Alt must be RDF');
  assert.equal(alt(`<rdf:Alt><x:li xmlns:x="urn:x">Other ns</x:li></rdf:Alt>`), 'Other ns', 'an li of any namespace, as the reader has always taken');
  assert.equal(parseXmp(doc(d(''))).title, undefined);
  assert.equal(parseXmp(doc(d(''))).description, undefined);
  assert.equal(parseXmp(doc(d(''))).rights, undefined);
  assert.equal(parseXmp(doc('<x:Wrapper xmlns:x="urn:x">' + d('<xmp:Label>Deep</xmp:Label>') + '</x:Wrapper>')).label, undefined, 'descriptions are the RDF element\'s own children');
  assert.equal(parseXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><x:wrap><rdf:RDF>${d('<xmp:Label>Nested</xmp:Label>')}</rdf:RDF></x:wrap></x:xmpmeta>`).label, 'Nested', 'the RDF element is found at any depth');
});

test('read: options reach the EXIF reader, and every part reports what it found wrong', () => {
  const t = tiff(false, [A(0x010f, 'Canon')], [A(0xa431, 'SN12345')]);
  assert.equal(read(jpeg(exifSeg(t)), { serials: true }).exif!.bodySerial, 'SN12345');
  assert.equal(read(jpeg(exifSeg(t)), { serials: false }).exif!.bodySerial, undefined);
  assert.equal(read(jpeg(exifSeg(t))).exif!.bodySerial, undefined);
  assert.throws(() => read(jpeg(exifSeg(t)), { maxEntries: 1 }), ExifLimitError);
  assert.throws(() => read(jpeg(exifSeg(t)), { maxFileBytes: 20 }), /the file is too large/);
  const broken = psBlock({ id: 0x0404, data: iim([2, 5, 'T']) });
  broken[broken.length - 1 - 2] = 0;
  const cutIptc = read(jpeg(seg(0xed, psBlock({ id: 0x0404, data: Buffer.concat([iim([2, 5, 'T']), Buffer.from([0x1c, 2, 120, 0, 9, 65])]) }))));
  assert.deepEqual(cutIptc.iptc!.title, 'T');
  assert.deepEqual(cutIptc.warnings, ['IPTC: a dataset is longer than the block']);
  const withXmp = read(jpeg(xmpSeg(XMP.replace('</rdf:RDF>', ''))));
  assert.equal(withXmp.warnings.length, 1);
  assert.match(withXmp.warnings[0]!, /^XMP: the XMP is not acceptable XML/);
  const both = read(jpeg(seg(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), Buffer.from('II*\0\u0001\0\0\0xxxxxxxxxxxx')]))));
  assert.equal(both.exif, undefined);
  assert.match(both.warnings[0]!, /^EXIF: /);
  assert.equal(read(Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.from('e000020000', 'hex')])).exif, undefined);
  assert.equal(read(jpeg()).iptc, undefined);
  assert.equal(read(jpeg()).xmp, undefined);
});

// Metadata built by hand, so each source can be present or absent on its own.
type M = Parameters<typeof merge>[0];
const none = { warnings: [] as string[] };
const ex0 = (o: object) => ({ make: undefined, model: undefined, camera: undefined, lens: undefined, takenAt: undefined, gps: undefined, description: undefined, artist: undefined, copyright: undefined, ...none, ...o });
const iptc0 = (o: object) => ({ title: undefined, caption: undefined, headline: undefined, keywords: [], creators: [], credit: undefined, source: undefined, copyright: undefined, city: undefined, sublocation: undefined, state: undefined, country: undefined, dateCreated: undefined, ...none, ...o });
const xmp0 = (o: object) => ({ title: undefined, description: undefined, creators: [], keywords: [], rights: undefined, rating: undefined, label: undefined, createDate: undefined, make: undefined, model: undefined, city: undefined, country: undefined, credit: undefined, ...o });
const meta = (o: { exif?: object; iptc?: object; xmp?: object }): M => ({ exif: o.exif ? ex0(o.exif) : undefined, iptc: o.iptc ? iptc0(o.iptc) : undefined, xmp: o.xmp ? xmp0(o.xmp) : undefined, ...none }) as unknown as M;
const side = (o: object) => xmp0(o) as unknown as Parameters<typeof merge>[1];

test('merge: each editorial field is taken from the first source that has it, and says which', () => {
  const rows: [string, string, [object | undefined, object | undefined, object | undefined, object | undefined]][] = [
    ['title', 'title', [{ title: 'S' }, { title: 'X' }, { title: 'I' }, undefined]],
    ['caption', 'caption', [{ description: 'S' }, { description: 'X' }, { caption: 'I' }, { description: 'E' }]],
    ['copyright', 'copyright', [{ rights: 'S' }, { rights: 'X' }, { copyright: 'I' }, { copyright: 'E' }]],
    ['credit', 'credit', [{ credit: 'S' }, { credit: 'X' }, { credit: 'I' }, undefined]],
    ['rating', 'rating', [{ rating: 1 }, { rating: 2 }, undefined, undefined]],
    ['city', 'place.city', [{ city: 'S' }, { city: 'X' }, { city: 'I' }, undefined]],
    ['country', 'place.country', [{ country: 'S' }, { country: 'X' }, { country: 'I' }, undefined]],
  ];
  const get = (m: ReturnType<typeof merge>, path: string) => (path === 'place.city' ? m.place.city : path === 'place.country' ? m.place.country : (m as unknown as Record<string, unknown>)[path]);
  const order = ['sidecar', 'xmp', 'iptc', 'exif'] as const;
  for (const [field, path, [s, x, i, e]] of rows) {
    const srcs = [s, x, i, e];
    for (let skip = 0; skip < 4; skip++) {
      const live = srcs.map((v, k) => (k >= skip ? v : undefined));
      const first = live.findIndex((v) => v !== undefined);
      const out = merge(meta({ ...(live[3] ? { exif: live[3] } : {}), ...(live[2] ? { iptc: live[2] } : {}), ...(live[1] ? { xmp: live[1] } : {}) }), live[0] ? side(live[0]) : undefined);
      const want = first < 0 ? undefined : Object.values(live[first]!)[0];
      assert.equal(get(out, path), want, `${field} from ${first < 0 ? 'nothing' : order[first]}`);
      assert.equal(out.from[field], first < 0 ? undefined : order[first], `${field} says where it came from`);
    }
  }
  assert.deepEqual(Object.keys(merge(meta({ exif: {} })).from), [], 'a field with no source has no entry');
  assert.equal(merge(meta({ iptc: { headline: 'H' } })).title, 'H', 'the headline stands in for a missing title');
  assert.equal(merge(meta({ iptc: { headline: 'H' } })).from['title'], 'iptc');
  assert.equal(merge(meta({ iptc: { title: 'T', headline: 'H' } })).title, 'T');
  assert.equal(merge(meta({ xmp: { title: 'X' }, iptc: { title: 'T' } }), side({ rating: 0 })).rating, 0, 'a rating of zero is a rating');
  assert.equal(merge(meta({ xmp: { rating: 3 } }), side({ rating: 0 })).from['rating'], 'sidecar');
  assert.equal(merge(meta({ iptc: { state: 'PACA' } }), side({})).place.state, 'PACA');
  assert.equal(merge(meta({ exif: {} })).place.state, undefined);
});

test('merge: creators, keywords and the camera facts have their own rules', () => {
  assert.deepEqual(merge(meta({ exif: { artist: 'E' }, iptc: { creators: ['I'] }, xmp: { creators: ['X'] } }), side({ creators: ['S1', 'S2'] })).creators, ['S1', 'S2']);
  assert.deepEqual(merge(meta({ exif: { artist: 'E' }, iptc: { creators: ['I'] }, xmp: { creators: ['X'] } }), side({})).creators, ['X']);
  assert.deepEqual(merge(meta({ exif: { artist: 'E' }, iptc: { creators: ['I'] }, xmp: {} })).creators, ['I']);
  assert.deepEqual(merge(meta({ exif: { artist: 'E' }, iptc: {}, xmp: {} })).creators, ['E']);
  assert.deepEqual(merge(meta({ exif: {}, iptc: {}, xmp: {} })).creators, []);
  assert.deepEqual(merge(meta({})).creators, []);
  assert.deepEqual(merge(meta({})).keywords, [], 'no sources, no keywords');
  assert.deepEqual(merge(meta({ exif: {} })).keywords, []);
  assert.deepEqual(merge(meta({ xmp: { keywords: ['A', 'b'] }, iptc: { keywords: ['a', 'C'] } }), side({ keywords: ['B', 'd'] })).keywords, ['B', 'd', 'A', 'C'], 'sidecar first, then XMP, then IPTC; case ignored, first spelling kept');
  const cam = (o: { exif?: object; xmp?: object }, s?: object) => merge(meta(o), s ? side(s) : undefined);
  assert.deepEqual([cam({ exif: { camera: 'Canon EOS' }, xmp: { make: 'Nikon', model: 'D850' } }, { make: 'Sony' }).camera, cam({ exif: {}, xmp: { make: 'Nikon', model: 'D850' } }, { make: 'Sony' }).camera, cam({ exif: {}, xmp: {} }, { make: 'Sony', model: 'A7' }).camera], ['Canon EOS', 'Nikon D850', 'Sony A7']);
  assert.equal(cam({ xmp: { model: 'Only Model' } }).camera, 'Only Model', 'a model with no make');
  assert.equal(cam({ xmp: { make: 'Canon' } }).camera, 'Canon', 'a make with no model');
  assert.equal(cam({ xmp: {} }, { model: 'Side Model' }).camera, 'Side Model');
  assert.equal(cam({ xmp: {} }, { make: 'Side Make' }).camera, 'Side Make');
  assert.deepEqual([cam({ xmp: {} }).camera, cam({ xmp: {} }).from['camera']], [undefined, undefined]);
  assert.deepEqual([cam({ exif: { camera: 'C' } }).from['camera'], cam({ xmp: { model: 'M' } }).from['camera'], cam({}, { model: 'M' }).from['camera']], ['exif', 'xmp', 'sidecar']);
  assert.equal(merge(meta({ exif: { lens: 'RF 50' } })).lens, 'RF 50');
  const gps = { lat: 1, lon: 2, alt: undefined, time: undefined, direction: undefined };
  assert.deepEqual(merge(meta({ exif: { gps } })).gps, gps);
  assert.equal(merge(meta({ xmp: {} })).gps, undefined);
});

test('merge: when the camera has no time, the XMP or sidecar date is used, with its zone if it states one', () => {
  const at = (x: string | undefined, s?: string, exif?: object) => merge(meta({ ...(exif ? { exif } : {}), xmp: { createDate: x } }), s === undefined ? undefined : side({ createDate: s })).takenAt;
  assert.deepEqual(at('2024-07-04T18:30:15+02:00'), { local: '2024-07-04T18:30:15', offset: '+02:00', utc: '2024-07-04T16:30:15.000Z', source: 'offset-tag' });
  assert.deepEqual(at('2024-07-04T18:30:15-05:30'), { local: '2024-07-04T18:30:15', offset: '-05:30', utc: '2024-07-05T00:00:15.000Z', source: 'offset-tag' });
  assert.deepEqual(at('2024-07-04T18:30:15'), { local: '2024-07-04T18:30:15', offset: undefined, utc: undefined, source: 'none' });
  assert.deepEqual(at('2024-07-04 18:30:15.250'), { local: '2024-07-04T18:30:15', offset: undefined, utc: undefined, source: 'none' });
  assert.equal(at('2024-07-04T18:30:15-05:00Z')!.source, 'none', 'a zone must end the text');
  assert.equal(at('2024-07-04'), undefined, 'a date with no time of day');
  assert.equal(at('yesterday'), undefined);
  assert.equal(at(undefined), undefined);
  assert.equal(at(undefined, '2024-07-04T01:02:03')!.local, '2024-07-04T01:02:03', 'the sidecar date when XMP has none');
  assert.equal(at('2024-07-04T01:02:03', '2023-01-01T00:00:00')!.local, '2024-07-04T01:02:03', 'XMP before the sidecar');
  assert.equal(at('2024-07-04T01:02:03', undefined, { takenAt: { local: 'cam', offset: undefined, utc: undefined, source: 'none' } })!.local, 'cam', 'the camera before both');
  assert.equal(merge(meta({ exif: {} })).takenAt, undefined);
  assert.equal(merge(meta({})).takenAt, undefined);
});

test('withoutLocation: GPS and place names go from every part, warnings and the rest stay, and absent parts stay absent', () => {
  const m = meta({ exif: { gps: { lat: 1, lon: 2, alt: 3, time: 't', direction: 4 }, camera: 'C' }, iptc: { city: 'c', sublocation: 'sl', state: 'st', country: 'co', title: 'T', keywords: ['k'] }, xmp: { city: 'c', country: 'co', title: 'X', credit: 'cr' } });
  const w = withoutLocation({ ...m, warnings: ['a warning'] } as M);
  assert.deepEqual([w.exif!.gps, w.exif!.camera], [undefined, 'C']);
  assert.deepEqual([w.iptc!.city, w.iptc!.sublocation, w.iptc!.state, w.iptc!.country, w.iptc!.title, w.iptc!.keywords], [undefined, undefined, undefined, undefined, 'T', ['k']]);
  assert.deepEqual([w.xmp!.city, w.xmp!.country, w.xmp!.title, w.xmp!.credit], [undefined, undefined, 'X', 'cr']);
  assert.deepEqual(w.warnings, ['a warning']);
  assert.ok(m.exif!.gps && m.iptc!.city && m.xmp!.city, 'the input is not changed');
  const bare = withoutLocation(meta({}));
  assert.deepEqual([bare.exif, bare.iptc, bare.xmp], [undefined, undefined, undefined]);
  assert.equal(Object.keys(withoutLocation(meta({ exif: {} })).exif!).includes('gps'), true);
});

test('survivors: counts that overshoot by a few bytes, lists that start at the top of the data, little-endian floats', () => {
  const b = tiff(false, [A(0x010f, 'Can'), S(0x0112, 1)]);
  const exact = b.subarray(0, 8 + 2 + 2 * 12);
  assert.equal(warnsOf(exact.subarray(0, -1))[0], 'IFD0: 2 entries declared but only 1 fit in the data', 'one byte short of the last entry');
  assert.equal(warnsOf(exact.subarray(0, -4))[0], 'IFD0: 2 entries declared but only 1 fit in the data');
  assert.equal(warnsOf(exact.subarray(0, 8 + 2 + 12 + 9))[0], 'IFD0: 2 entries declared but only 1 fit in the data', 'nine spare bytes are not another entry');
  // a list of four LONGs whose first byte is at offset 8 (the top of the data) is read from there, not from before it
  const four = tiff(false, [], [L(0x8827, 11, 22, 33, 44)]);
  const isoEntry = (() => { const entryAt = [...Array(four.readUInt16BE(8)).keys()].map((i) => 10 + i * 12).find((o) => four.readUInt16BE(o) === 0x8769)!; return four.readUInt32BE(entryAt + 8) + 2; })();
  const moved = Buffer.from(four);
  poke32(moved, isoEntry + 8, 8);
  assert.equal(ex(moved).iso, moved.readUInt32BE(8), 'read from offset 8 without stepping before it');
  // floats and doubles in little-endian files, at every position
  const flt = (...v: number[]) => { const x = Buffer.alloc(v.length * 4); v.forEach((n, i) => x.writeFloatLE(n, i * 4)); return x; };
  const dbl = (...v: number[]) => { const x = Buffer.alloc(v.length * 8); v.forEach((n, i) => x.writeDoubleLE(n, i * 8)); return x; };
  for (const [type, v] of [[11, flt(10, 30, 36)], [12, dbl(10, 30, 36)]] as const) {
    const g = ex(tiff(true, [], undefined, [A(1, 'N'), { tag: 2, type, v }, A(3, 'E'), { tag: 4, type, v }])).gps!;
    assert.deepEqual([g.lat, g.lon], [10.51, 10.51], `type ${type}`);
  }
  // an altitude reference below sea level with no altitude is no altitude
  const g = ex(tiff(false, [], undefined, [A(1, 'N'), R(2, [10, 1], [0, 1], [0, 1]), A(3, 'E'), R(4, [20, 1], [0, 1], [0, 1]), { tag: 5, type: 1, v: [1] }])).gps!;
  assert.equal(g.alt, undefined);
  // a negative minute or second is not a time
  const sgn = (...p: [number, number][]) => { const x = Buffer.alloc(p.length * 8); p.forEach(([n, d], i) => { x.writeInt32BE(n, i * 8); x.writeInt32BE(d, i * 8 + 4); }); return x; };
  const tm = (...p: [number, number][]) => ex(tiff(false, [], undefined, [A(1, 'N'), R(2, [10, 1], [0, 1], [0, 1]), A(3, 'E'), R(4, [20, 1], [0, 1], [0, 1]), A(29, '2024:07:04'), { tag: 7, type: 10, v: sgn(...p) }])).gps!.time;
  assert.equal(tm([1, 1], [30, 1], [0, 1]), '2024-07-04T01:30:00.000Z');
  assert.equal(tm([1, 1], [-1, 1], [0, 1]), undefined, 'a negative minute');
  assert.equal(tm([1, 1], [0, 1], [-1, 1]), undefined, 'a negative second');
  assert.equal(tm([0, 1], [0, 1], [0, 1]), '2024-07-04T00:00:00.000Z');
});

test('survivors: end-of-image and look-alike segments say nothing, and a segment cut a few bytes short is reported', () => {
  const t = tiff(false, [A(0x010f, 'Canon')]);
  const e = exifSeg(t);
  assert.deepEqual(find(rawJpeg([0xff, 0xd9], e)).warnings, [], 'nothing is read after the end of the image, not even to complain');
  assert.deepEqual(find(rawJpeg([0xff, 0xda, 0, 2], e)).warnings, []);
  for (const cut of [1, 2, 3, 4]) {
    const r = find(rawJpeg(e.subarray(0, e.length - cut)));
    assert.deepEqual([r.tiff, r.warnings], [undefined, ['JPEG: a segment is longer than the file']], `${cut} bytes short`);
  }
  assert.deepEqual(read(jpeg(seg(0xed, Buffer.from('Photoshop 4.0\0xxxxxxxxxxxxxxxx')))).warnings, [], 'another vendor header is not looked into');
  assert.deepEqual(read(jpeg(seg(0xed, Buffer.from('Adobe_CM\0\0\0\0\0\0\0\0\0\0\0\0\0\0\0')))).warnings, []);
  const crc = Buffer.alloc(4);
  const chunk = (type: string, body: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(body.length); return Buffer.concat([l, Buffer.from(type, 'latin1'), body, crc]); };
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const body = Buffer.concat([Buffer.from('XML:com.adobe.xmp\0', 'latin1'), Buffer.from([0, 0, 0, 0]), Buffer.from(XMP)]);
  assert.equal(find(Buffer.concat([sig, chunk('tEXt', body)])).xmp, undefined, 'the keyword in another kind of chunk');
  assert.equal(find(Buffer.concat([sig, chunk('iTXt', body)])).xmp, XMP);
});

test('survivors: XMP structure and IPTC character set', () => {
  const ns = 'xmlns:x="adobe:ns:meta/" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/"';
  const doc = (inner: string) => `<x:xmpmeta ${ns}>${inner}</x:xmpmeta>`;
  const desc = (inner: string, attrs = '') => `<rdf:Description ${attrs}>${inner}</rdf:Description>`;
  const empty = parseXmp(doc(''));
  assert.deepEqual([empty.title, empty.keywords, empty.creators, empty.rating], [undefined, [], [], undefined], 'no RDF element is an empty result, not a crash');
  assert.throws(() => parseXmp(`</a><x:xmpmeta ${ns}/>`), /not acceptable XML/, 'a closing tag at the very start does not hide the packet');
  // the RDF element is the one in the RDF namespace named RDF, and nothing else will do
  assert.equal(parseXmp(doc(`<x:note xmlns:x="urn:x"><rdf:Alt/></x:note><rdf:RDF>${desc('', 'xmp:Label="Yes"')}</rdf:RDF>`)).label, 'Yes', 'another element in the RDF namespace comes first');
  assert.equal(parseXmp(doc(`<y:RDF xmlns:y="urn:y">${desc('', 'xmp:Label="No"')}</y:RDF><rdf:RDF>${desc('', 'xmp:Label="Yes"')}</rdf:RDF>`)).label, 'Yes', 'an RDF element of another namespace comes first');
  // property elements: plain text only, and blank ones are passed over
  assert.equal(parseXmp(doc(`<rdf:RDF>${desc('<xmp:Label>Hello <b xmlns="urn:b">x</b></xmp:Label>')}</rdf:RDF>`)).label, undefined, 'mixed content is not a plain value');
  assert.equal(parseXmp(doc(`<rdf:RDF>${desc('<xmp:Label>   </xmp:Label>')}${desc('', 'xmp:Label="Yes"')}</rdf:RDF>`)).label, 'Yes', 'a blank element does not hide a later description');
  assert.equal(parseXmp(doc(`<rdf:RDF>${desc('<q:title xmlns:q="urn:q"><rdf:Alt><rdf:li>Wrong</rdf:li></rdf:Alt></q:title><dc:title><rdf:Alt><rdf:li>Right</rdf:li></rdf:Alt></dc:title>')}</rdf:RDF>`)).title, 'Right', 'a title of another namespace is not the title');
  assert.equal(parseXmp(doc(`<rdf:RDF>${desc('<dc:title><rdf:Alt><rdf:foo>Bad</rdf:foo><rdf:li>Good</rdf:li></rdf:Alt></dc:title>')}</rdf:RDF>`)).title, 'Good', 'only list items are alternatives');
  assert.equal(parseXmp(doc(`<rdf:RDF>${desc('<dc:title><rdf:Alt><rdf:foo>Bad</rdf:foo></rdf:Alt></dc:title>')}</rdf:RDF>`)).title, undefined);
  // the IPTC UTF-8 declaration is the envelope record's, and only that
  const title = (...sets: [number, number, string | Buffer][]) => parseIptc(iim(...sets)).title;
  const eacute = Buffer.from('é', 'utf8');
  assert.equal(title([1, 90, '\u001b%G'], [2, 5, eacute]), 'é');
  assert.equal(title([2, 90, '\u001b%G'], [2, 5, eacute]), 'Ã©', 'a city that happens to read ESC % G is not a declaration');
  assert.equal(title([1, 90, '\u001b%G'], [2, 5, eacute], [1, 90, 'x']), 'é', 'any one declaration is enough');
  assert.equal(title([1, 91, '\u001b%G'], [2, 5, eacute]), 'Ã©');
});
