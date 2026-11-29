import assert from 'node:assert/strict';
import { test } from 'node:test';
import { esdsCodec, find, findAll, findMotionPhoto, hevcCodec, IsoError, isLivePhotoPair, parseBoxes, parseIso6709, path, probe, rotationFromMatrix } from './index.ts';

// ------------------------------------------------------------ a tiny box writer for fixtures

const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const be = (n: number, bytes: number): number[] => Array.from({ length: bytes }, (_, i) => Math.floor(n / 2 ** (8 * (bytes - 1 - i))) & 0xff);
const u32 = (n: number) => be(n, 4);
const u16 = (n: number) => be(n, 2);
const str = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const box = (type: string, ...payload: (Uint8Array | number[])[]): Uint8Array => {
  const body = cat(...payload);
  return cat(u32(8 + body.length), str(type), body);
};
const full = (type: string, version: number, flags: number, ...payload: (Uint8Array | number[])[]) => box(type, [version, ...be(flags, 3)], ...payload);
const fixed = (n: number) => u32(Math.round(n * 65536) >>> 0);
const MATRIX: Record<number, number[]> = {
  0: [...fixed(1), ...fixed(0), ...fixed(0), ...fixed(0), ...fixed(1), ...fixed(0), ...u32(0), ...u32(0), ...u32(0x40000000)],
  90: [...fixed(0), ...fixed(1), ...fixed(0), ...u32((-65536) >>> 0), ...fixed(0), ...fixed(0), ...u32(0), ...u32(0), ...u32(0x40000000)],
  180: [...u32((-65536) >>> 0), ...fixed(0), ...fixed(0), ...fixed(0), ...u32((-65536) >>> 0), ...fixed(0), ...u32(0), ...u32(0), ...u32(0x40000000)],
  270: [...fixed(0), ...u32((-65536) >>> 0), ...fixed(0), ...fixed(1), ...fixed(0), ...fixed(0), ...u32(0), ...u32(0), ...u32(0x40000000)],
};
const mvhd = (timescale: number, duration: number, created = 3_786_912_000) => full('mvhd', 0, 0, u32(created), u32(created), u32(timescale), u32(duration), fixed(1), u16(0x100), new Array(10).fill(0), MATRIX[0]!, new Array(24).fill(0), u32(3));
const tkhd = (id: number, duration: number, w: number, h: number, rot: 0 | 90 | 180 | 270 = 0, flags = 3) =>
  full('tkhd', 0, flags, u32(0), u32(0), u32(id), u32(0), u32(duration), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), MATRIX[rot]!, fixed(w), fixed(h));
const mdhd = (timescale: number, duration: number, lang = 'eng') => {
  const l = lang.split('').reduce((acc, ch) => (acc << 5) | (ch.charCodeAt(0) - 0x60), 0);
  return full('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(duration), u16(l), u16(0));
};
const hdlr = (type: string) => full('hdlr', 0, 0, u32(0), str(type), new Array(12).fill(0), [0]);
const stts = (count: number, delta: number) => full('stts', 0, 0, u32(1), u32(count), u32(delta));
const stszTable = (sizes: number[]) => full('stsz', 0, 0, u32(0), u32(sizes.length), ...sizes.map(u32));
const visualEntry = (type: string, w: number, h: number, ...children: Uint8Array[]) =>
  box(type, new Array(6).fill(0), u16(1), new Array(16).fill(0), u16(w), u16(h), u32(0x480000), u32(0x480000), u32(0), u16(1), new Array(32).fill(0), u16(0x18), u16(0xffff), ...children);
const audioEntry = (type: string, channels: number, rate: number, ...children: Uint8Array[]) =>
  box(type, new Array(6).fill(0), u16(1), u16(0), u16(0), u32(0), u16(channels), u16(16), u16(0), u16(0), u32(rate * 65536), ...children);
const stsd = (...entries: Uint8Array[]) => full('stsd', 0, 0, u32(entries.length), ...entries);
const avcC = (profile: number, compat: number, level: number) => box('avcC', [1, profile, compat, level, 0xff, 0xe0, 0]);
const esds = (aot: number, oti = 0x40) => {
  const dsi = [0x05, 0x02, (aot << 3) | 4, 0x10];
  const dcd = [0x04, 13 + dsi.length, oti, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, ...dsi];
  const es = [0x03, 3 + dcd.length, 0, 1, 0, ...dcd];
  return full('esds', 0, 0, es);
};
const minf = (stbl: Uint8Array) => box('minf', stbl);
const trak = (head: Uint8Array, mediaHeader: Uint8Array, handler: string, sampleTable: Uint8Array) => box('trak', head, box('mdia', mediaHeader, hdlr(handler), minf(sampleTable)));
const videoTrak = (id: number, w: number, h: number, secs: number, frames: number, rot: 0 | 90 | 180 | 270 = 0, codec = visualEntry('avc1', w, h, avcC(0x64, 0, 0x1f))) =>
  trak(tkhd(id, secs * 1000, w, h, rot), mdhd(30000, secs * 30000), 'vide', box('stbl', stsd(codec), stts(frames, Math.round((secs * 30000) / frames)), stszTable(Array.from({ length: frames }, () => 5000))));
const audioTrak = (id: number, secs: number) =>
  trak(tkhd(id, secs * 1000, 0, 0), mdhd(44100, secs * 44100, 'fra'), 'soun', box('stbl', stsd(audioEntry('mp4a', 2, 44100, esds(2))), stts(secs * 43, 1024), stszTable(Array.from({ length: secs * 43 }, () => 400))));
const ftyp = (major: string, brands: string[]) => box('ftyp', str(major), u32(512), ...brands.map(str));

function movie(order: 'moov-first' | 'mdat-first' = 'moov-first', extraMoov: Uint8Array[] = [], secs = 10): Uint8Array {
  const moov = box('moov', mvhd(1000, secs * 1000), videoTrak(1, 1920, 1080, secs, secs * 30), audioTrak(2, secs), ...extraMoov);
  const mdat = box('mdat', new Array(64).fill(7));
  return cat(ftyp('isom', ['isom', 'iso2', 'avc1', 'mp41']), ...(order === 'moov-first' ? [moov, mdat] : [mdat, moov]));
}

// ------------------------------------------------------------ the box tree

test('boxes parse with sizes, nesting, 64-bit sizes, size-zero to the end, and uuid extended types', () => {
  const inner = box('free', [1, 2, 3]);
  const data = cat(box('moov', inner), cat(u32(1), str('wide'), be(16 + 4, 8), [9, 9, 9, 9]), cat(u32(0), str('mdat'), [1, 2, 3]));
  const top = parseBoxes(data);
  assert.deepEqual(top.map((b) => [b.type, b.size, b.headerSize]), [['moov', 19, 8], ['wide', 20, 16], ['mdat', 11, 8]]);
  assert.deepEqual(top[0]!.children.map((b) => [b.type, b.size]), [['free', 11]]);
  const u = parseBoxes(cat(box('uuid', Array.from({ length: 16 }, (_, i) => i), [5])));
  assert.equal(u[0]!.uuid, '000102030405060708090a0b0c0d0e0f');
  assert.equal(u[0]!.headerSize, 24);
});

test('a box that runs past the end is marked truncated and the boxes before it still read', () => {
  const full1 = box('free', [1, 2]);
  const cut = cat(full1, cat(u32(100), str('mdat'), [1, 2, 3]));
  const top = parseBoxes(cut);
  assert.deepEqual(top.map((b) => [b.type, b.truncated]), [['free', false], ['mdat', true]]);
  assert.equal(top[1]!.size, cut.length - full1.length);
});

test('malformed trees are refused: a size smaller than the header, too deep, too many boxes', () => {
  assert.throws(() => parseBoxes(cat(u32(4), str('free'))), /smaller than its own header/);
  assert.throws(() => parseBoxes(cat(u32(1), str('free'), be(10, 8))), /smaller than its own header/);
  let nested: Uint8Array = box('free', []);
  for (let i = 0; i < 20; i++) nested = box(i % 2 ? 'trak' : 'moov', nested);
  assert.throws(() => parseBoxes(nested), /nested deeper/);
  assert.throws(() => parseBoxes(cat(...Array.from({ length: 50 }, () => box('free', []))), 0, 400, { maxDepth: 5, maxBoxes: 10 }), /more than 10 boxes/);
  assert.deepEqual(parseBoxes(new Uint8Array(0)), []);
  assert.throws(() => parseBoxes(cat(u32(1), str('mdat'), be(2 ** 60, 8))), /too large/);
});

// ------------------------------------------------------------ probing a movie

test('a movie gives brands, duration, creation time, and a track list with codec strings, sizes and rates', () => {
  const p = probe(movie());
  assert.equal(p.majorBrand, 'isom');
  assert.deepEqual(p.brands, ['isom', 'iso2', 'avc1', 'mp41']);
  assert.equal(p.kind, 'video');
  assert.equal(p.durationSeconds, 10);
  assert.equal(p.creationTime!.toISOString(), '2024-01-01T00:00:00.000Z'); // 3786912000 s after 1904
  assert.equal(p.fragmented, false);
  assert.equal(p.tracks.length, 2);
  const [v, a] = p.tracks as [typeof p.tracks[0], typeof p.tracks[0]];
  assert.deepEqual({ id: v.id, kind: v.kind, codec: v.codec, cs: v.codecString, w: v.width, h: v.height, fps: v.frameRate, dur: v.durationSeconds, rot: v.rotation }, { id: 1, kind: 'video', codec: 'avc1', cs: 'avc1.64001f', w: 1920, h: 1080, fps: 30, dur: 10, rot: 0 });
  assert.equal(v.bitrate, Math.round((300 * 5000 * 8) / 10));
  assert.deepEqual({ id: a.id, kind: a.kind, codec: a.codec, cs: a.codecString, ch: a.channels, sr: a.sampleRate, lang: a.language }, { id: 2, kind: 'audio', codec: 'mp4a', cs: 'mp4a.40.2', ch: 2, sr: 44100, lang: 'fra' });
  assert.equal(v.language, 'eng'); // the default written by the fixture
  const und = probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, 1000, 'und'), 'soun', box('stbl', stsd(audioEntry('mp4a', 1, 8000, esds(2)))))), box('mdat', [0]))).tracks[0]!;
  assert.equal(und.language, undefined); // "und" means undetermined
});

test('container checks pass for a sound file and say what is wrong when moov follows mdat', () => {
  const ok = probe(movie());
  assert.ok(ok.checks.every((c) => c.ok), JSON.stringify(ok.checks.filter((c) => !c.ok)));
  assert.equal(ok.faststart, true);
  const late = probe(movie('mdat-first'));
  assert.equal(late.faststart, false);
  const f = late.checks.find((c) => c.name === 'faststart')!;
  assert.equal(f.ok, false);
  assert.match(f.message, /moov comes after mdat/);
  assert.deepEqual(late.topLevel, ['ftyp', 'mdat', 'moov']);
});

test('a download cut off before moov arrives reports it, and a file with no ftyp is called out', () => {
  const whole = movie('mdat-first');
  const cut = whole.subarray(0, whole.length - 30);
  const p = probe(cut);
  assert.equal(p.truncated, true);
  assert.equal(p.checks.find((c) => c.name === 'moov')!.ok, false);
  assert.equal(p.checks.find((c) => c.name === 'complete')!.ok, false);
  const noFtyp = probe(box('mdat', [1, 2, 3]));
  assert.equal(noFtyp.checks.find((c) => c.name === 'ftyp')!.ok, false);
  assert.equal(noFtyp.majorBrand, undefined);
  assert.equal(probe(new Uint8Array(0)).truncated, true);
  assert.equal(probe(new Uint8Array(0)).kind, 'unknown');
});

test('track durations that disagree with the movie are flagged', () => {
  const moov = box('moov', mvhd(1000, 10_000), videoTrak(1, 640, 360, 60, 1800));
  const p = probe(cat(ftyp('isom', ['isom']), moov, box('mdat', [0])));
  assert.equal(p.checks.find((c) => c.name === 'durations')!.ok, false);
});

test('rotation comes from the track matrix, and a quarter turn swaps the displayed width and height', () => {
  for (const [rot, w, h] of [[0, 1920, 1080], [90, 1080, 1920], [180, 1920, 1080], [270, 1080, 1920]] as const) {
    const moov = box('moov', mvhd(1000, 1000), videoTrak(1, 1920, 1080, 1, 30, rot));
    const t = probe(cat(ftyp('qt  ', ['qt  ']), moov, box('mdat', [0]))).tracks[0]!;
    assert.deepEqual([t.rotation, t.displayWidth, t.displayHeight, t.width, t.height], [rot, w, h, 1920, 1080], `rotation ${rot}`);
  }
  assert.equal(rotationFromMatrix(0, 1, -1, 0), 90);
  assert.equal(rotationFromMatrix(-1, 0, 0, -1), 180);
  assert.equal(rotationFromMatrix(0, -1, 1, 0), 270);
  assert.equal(rotationFromMatrix(1, 0, 0, 1), 0);
});

test('a disabled track is reported as such', () => {
  const moov = box('moov', mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0, 0, 0), mdhd(1000, 1000), 'soun', box('stbl', stsd(audioEntry('mp4a', 1, 8000, esds(2))))));
  assert.equal(probe(cat(ftyp('M4A ', ['M4A ']), moov)).tracks[0]!.enabled, false);
  assert.equal(probe(cat(ftyp('M4A ', ['M4A ']), moov)).kind, 'audio');
});

// ------------------------------------------------------------ codec strings

test('avc, hevc, av1, vp9 and aac codec strings follow RFC 6381', () => {
  const vt = (entry: Uint8Array) => probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, entry)), box('mdat', [0]))).tracks[0]!.codecString;
  assert.equal(vt(visualEntry('avc1', 640, 360, avcC(0x42, 0xc0, 0x1e))), 'avc1.42c01e');
  const hvcC = box('hvcC', [1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 93, 0, 0]);
  assert.equal(vt(visualEntry('hvc1', 640, 360, hvcC)), 'hvc1.1.6.L93.90');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x08, 0x0c, 0]))), 'av01.0.08M.08');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x09, 0x4c, 0]))), 'av01.0.09M.10');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x2a, 0xec, 0]))), 'av01.1.10H.12');
  assert.equal(vt(visualEntry('vp09', 640, 360, full('vpcC', 1, 0, [2, 31, 0xa0, 2, 2, 2]))), 'vp09.02.31.10');
  assert.equal(vt(visualEntry('avc1', 640, 360)), undefined); // no avcC: no string, but the fourcc is known
  assert.equal(hevcCodec('hvc1', new Uint8Array([1, 0x21, 0x40, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 120]), 0), 'hvc1.1.2.H120.B0');
  assert.equal(hevcCodec('hev1', new Uint8Array([1, 0x61, 0x40, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 120]), 0), 'hev1.A1.2.H120.B0'); // profile space A
  const aacLc = esds(2);
  assert.equal(esdsCodec(aacLc, 8, aacLc.length), 'mp4a.40.2');
  const he = esds(5);
  assert.equal(esdsCodec(he, 8, he.length), 'mp4a.40.5');
  const mp3 = esds(0, 0x6b);
  assert.equal(esdsCodec(mp3, 8, mp3.length)?.startsWith('mp4a.6B'), true);
});

// ------------------------------------------------------------ fragmented

test('a fragmented file takes its duration from mehd and says so', () => {
  const moov = box('moov', mvhd(1000, 0), box('mvex', full('mehd', 0, 0, u32(7000)), full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0))), videoTrak(1, 1280, 720, 1, 30));
  const moof = box('moof', full('mfhd', 0, 0, u32(1)));
  const p = probe(cat(ftyp('iso5', ['iso5', 'dash']), moov, moof, box('mdat', [0])));
  assert.equal(p.fragmented, true);
  assert.equal(p.durationSeconds, 7);
  assert.equal(p.checks.find((c) => c.name === 'mdat')!.ok, true);
});

// ------------------------------------------------------------ metadata and GPS

test('the ISO 6709 string parses in decimal degrees and in degrees and minutes, and refuses nonsense', () => {
  assert.deepEqual(parseIso6709('+37.3349-122.0090+012.345/'), { latitude: 37.3349, longitude: -122.009, altitude: 12.345 });
  assert.deepEqual(parseIso6709('-33.8688+151.2093/'), { latitude: -33.8688, longitude: 151.2093 });
  const dm = parseIso6709('+4050.5-07400.5/')!;
  assert.ok(Math.abs(dm.latitude - (40 + 50.5 / 60)) < 1e-9);
  assert.ok(Math.abs(dm.longitude - -(74 + 0.5 / 60)) < 1e-9);
  const dms = parseIso6709('+404030-0740030/')!;
  assert.ok(Math.abs(dms.latitude - (40 + 40 / 60 + 30 / 3600)) < 1e-9);
  assert.equal(parseIso6709('+95.0000+000.0000/'), undefined);
  assert.equal(parseIso6709('+10.0+200.0/'), undefined);
  assert.equal(parseIso6709('hello'), undefined);
  assert.equal(parseIso6709(''), undefined);
});

test('GPS is read from the QuickTime ©xyz atom', () => {
  const xyz = box('©xyz', u16(26), u16(0x15c7), str('+37.3349-122.0090+012.345/'));
  const p = probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), box('udta', xyz)), box('mdat', [0])));
  assert.deepEqual(p.gps, { latitude: 37.3349, longitude: -122.009, altitude: 12.345 });
});

function mdtaMeta(entries: [string, string][], isoFull = false): Uint8Array {
  const keys = full('keys', 0, 0, u32(entries.length), ...entries.map(([k]) => cat(u32(8 + k.length), str('mdta'), str(k))));
  const ilst = box('ilst', ...entries.map(([, v], i) => box(String.fromCharCode(0, 0, 0, i + 1), box('data', u32(1), u32(0), str(v)))));
  const inner = [full('hdlr', 0, 0, u32(0), str('mdta'), new Array(12).fill(0), [0]), keys, ilst];
  return isoFull ? full('meta', 0, 0, ...inner) : box('meta', ...inner);
}

test('QuickTime metadata keys are read (with and without the full-box header), and the content identifier and location come out', () => {
  const entries: [string, string][] = [['com.apple.quicktime.content.identifier', 'ABCD-1234'], ['com.apple.quicktime.make', 'Apple'], ['com.apple.quicktime.location.ISO6709', '+51.5007-000.1246+011.000/']];
  for (const isoFull of [false, true]) {
    const p = probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), mdtaMeta(entries, isoFull)), box('mdat', [0])));
    assert.equal(p.contentIdentifier, 'ABCD-1234', `isoFull=${isoFull}`);
    assert.equal(p.metadata['com.apple.quicktime.make'], 'Apple');
    assert.deepEqual(p.gps, { latitude: 51.5007, longitude: -0.1246, altitude: 11 });
  }
});

test('a live photo pairs a still and a movie by content identifier, ignoring case, and refuses when either is missing', () => {
  const mov = probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), mdtaMeta([['com.apple.quicktime.content.identifier', 'abcd-1234']])), box('mdat', [0])));
  assert.equal(isLivePhotoPair(mov, 'ABCD-1234'), true);
  assert.equal(isLivePhotoPair(mov, 'ABCD-9999'), false);
  assert.equal(isLivePhotoPair(mov, undefined), false);
  assert.equal(isLivePhotoPair(probe(movie()), 'ABCD-1234'), false);
});

// ------------------------------------------------------------ HEIC

test('HEIF items: primary item, types, sizes and rotation from ispe, irot and ipma', () => {
  const infe = (id: number, type: string) => full('infe', 2, 0, u16(id), u16(0), str(type), [0]);
  const ispe = (w: number, h: number) => full('ispe', 0, 0, u32(w), u32(h));
  const meta = full('meta', 0, 0,
    full('hdlr', 0, 0, u32(0), str('pict'), new Array(12).fill(0), [0]),
    full('pitm', 0, 0, u16(1)),
    full('iinf', 0, 0, u16(3), infe(1, 'hvc1'), infe(2, 'hvc1'), infe(3, 'Exif')),
    box('iprp', box('ipco', ispe(4032, 3024), box('irot', [1]), ispe(320, 240)), full('ipma', 0, 0, u32(2), u16(1), [2, 1, 2], u16(2), [1, 3])));
  const p = probe(cat(ftyp('heic', ['heic', 'mif1']), meta, box('mdat', [0])));
  assert.equal(p.kind, 'image');
  assert.deepEqual(p.items.map((i) => ({ id: i.id, type: i.type, primary: i.primary, w: i.width, h: i.height, rot: i.rotation })), [
    { id: 1, type: 'hvc1', primary: true, w: 4032, h: 3024, rot: 90 },
    { id: 2, type: 'hvc1', primary: false, w: 320, h: 240, rot: 0 },
    { id: 3, type: 'Exif', primary: false, w: undefined, h: undefined, rot: 0 },
  ]);
  assert.ok(p.checks.every((c) => c.ok));
});

// ------------------------------------------------------------ motion photos

function jpegWith(xmp: string, mp4: Uint8Array | undefined, padding = 200): Uint8Array {
  const x = new TextEncoder().encode(xmp);
  return cat([0xff, 0xd8], [0xff, 0xe1], u16(x.length + 2), x, new Array(padding).fill(0x11), [0xff, 0xd9], mp4 ?? []);
}
const smallMp4 = () => cat(ftyp('isom', ['isom', 'mp42']), box('mdat', new Array(40).fill(1)));

test('a Google motion photo is found through MicroVideoOffset, and trusted only if ftyp is really there', () => {
  const mp4 = smallMp4();
  const good = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.length}"/>`, mp4);
  assert.deepEqual(findMotionPhoto(good), { offset: good.length - mp4.length, length: mp4.length, source: 'xmp-microvideo' });
  const lying = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.length + 7}"/>`, mp4);
  assert.equal(findMotionPhoto(lying)!.source, 'scan'); // the offset points at nothing, so it falls back to scanning
  assert.equal(findMotionPhoto(lying)!.offset, lying.length - mp4.length);
});

test('a Samsung or Pixel container directory with Item:Semantic MotionPhoto names the video length', () => {
  const mp4 = smallMp4();
  const j = jpegWith(`<rdf:li Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${mp4.length}"/>`, mp4);
  assert.deepEqual(findMotionPhoto(j), { offset: j.length - mp4.length, length: mp4.length, source: 'xmp-container' });
});

test('a plain JPEG has no motion photo, and a non-JPEG is refused', () => {
  assert.equal(findMotionPhoto(jpegWith('<x/>', undefined)), undefined);
  assert.throws(() => findMotionPhoto(new Uint8Array([1, 2, 3, 4])), IsoError);
  assert.throws(() => findMotionPhoto(new Uint8Array(0)), /not a JPEG/);
});

test('path() follows box types from the top', () => {
  const top = parseBoxes(movie());
  assert.deepEqual(path(top, 'moov', 'trak').map((b) => b.type), ['trak', 'trak']);
  assert.deepEqual(path(top, 'moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd').length, 2);
  assert.deepEqual(path(top, 'moov', 'nope'), []);
});

// ------------------------------------------------------------ hostile input: defects found by the night shift

const indexOfAscii = (d: Uint8Array, s: string): number => Buffer.from(d).indexOf(s, 0, 'latin1');
const probeCutAfter = (d: Uint8Array, marker: string, extra: number) => probe(d.subarray(0, indexOfAscii(d, marker) + marker.length + extra));

test('a file cut inside a codec configuration box gives a result or an IsoError, never a TypeError', () => {
  const files = [
    cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, visualEntry('avc1', 640, 360, avcC(0x64, 0, 0x1f)))), box('mdat', [0])),
    cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, visualEntry('av01', 640, 360, box('av1C', [0x81, 0x08, 0x0c, 0])))), box('mdat', [0])),
    cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, visualEntry('vp09', 640, 360, full('vpcC', 1, 0, [2, 31, 0xa0, 2, 2, 2])))), box('mdat', [0])),
    cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), audioTrak(1, 1)), box('mdat', [0])),
    movie(),
  ];
  for (const [n, f] of files.entries()) {
    for (let len = 0; len <= f.length; len++) {
      try { probe(f.subarray(0, len)); } catch (e) { assert.ok(e instanceof IsoError, `file ${n} cut at ${len}: ${(e as Error).message}`); }
    }
  }
});

test('a codec configuration box that is too short gives no codec string rather than garbage', () => {
  const vt = (entry: Uint8Array) => probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, entry)), box('mdat', [0]))).tracks[0]!.codecString;
  assert.equal(vt(visualEntry('avc1', 640, 360, box('avcC', [1, 0x64]))), undefined);
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81]))), undefined);
  assert.equal(vt(visualEntry('vp09', 640, 360, full('vpcC', 1, 0, [2, 31]))), undefined);
  assert.equal(vt(visualEntry('hvc1', 640, 360, box('hvcC', [1, 0x01, 0x60]))), undefined);
  const e = esds(2);
  assert.equal(esdsCodec(e.subarray(0, 8 + 4 + 5), 8, 8 + 4 + 5), undefined);
});

test('a range past the end of the data is clamped, and a negative start is treated as zero', () => {
  const d = cat(box('free', [1, 2, 3]), box('mdat', [4]));
  assert.deepEqual(parseBoxes(d, 0, d.length + 1000).map((b) => [b.type, b.size, b.truncated]), [['free', 11, false], ['mdat', 9, false]]);
  assert.deepEqual(parseBoxes(d, -5).map((b) => b.type), ['free', 'mdat']);
  assert.deepEqual(parseBoxes(d, 5, 3), []);
});

test('a creation time too large to be a date is reported as unset, not as an invalid Date', () => {
  const v1 = full('mvhd', 1, 0, be(2 ** 52, 8), be(2 ** 52, 8), u32(1000), be(1000, 8), fixed(1), u16(0x100), new Array(10).fill(0), MATRIX[0]!, new Array(24).fill(0), u32(3));
  const p = probe(cat(ftyp('isom', ['isom']), box('moov', v1), box('mdat', [0])));
  assert.equal(p.creationTime, undefined);
  assert.equal(p.durationSeconds, 1);
});

test('a box that overflows its parent is reported by a check, a box cut by the end of the data is not double counted', () => {
  const trakBad = cat(u32(500), str('trak'), [1, 2, 3, 4]);
  const moov = box('moov', mvhd(1000, 1000), trakBad);
  const p = probe(cat(ftyp('isom', ['isom']), moov, box('mdat', [0])));
  const nest = p.checks.find((c) => c.name === 'nesting')!;
  assert.equal(nest.ok, false);
  assert.match(nest.message, /trak/);
  assert.equal(p.truncated, false);
  assert.equal(probe(movie()).checks.find((c) => c.name === 'nesting')!.ok, true);
  assert.equal(probe(movie().subarray(0, 300)).checks.find((c) => c.name === 'nesting')!.ok, true);
});

test('motion photo detection stays fast on hostile XMP', () => {
  const x = new TextEncoder().encode('Item:Semantic="MotionPhoto" '.repeat(9000));
  const jpeg = cat([0xff, 0xd8], x);
  const t0 = Date.now();
  assert.equal(findMotionPhoto(jpeg), undefined);
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});

// ------------------------------------------------------------ structure: every container type, limits, header forms

test('every container type is descended into and a plain box is not', () => {
  for (const t of ['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta', 'edts', 'dinf', 'mvex', 'moof', 'traf', 'iprp', 'ipco', 'ilst', 'sinf', 'schi']) {
    const top = parseBoxes(box(t, box('free', [1])));
    assert.deepEqual(top[0]!.children.map((c) => c.type), ['free'], t);
  }
  assert.deepEqual(parseBoxes(box('free', box('free', [1])))[0]!.children, []);
  assert.deepEqual(parseBoxes(box('mdat', box('free', [1])))[0]!.children, []);
});

test('the depth and box-count limits are exact', () => {
  const nest = (n: number) => { let b: Uint8Array = box('free', [1]); for (let i = 0; i < n; i++) b = box(i % 2 ? 'trak' : 'moov', b); return b; };
  assert.doesNotThrow(() => parseBoxes(nest(12))); // twelve containers: the leaf sits at depth 12
  assert.throws(() => parseBoxes(nest(13)), /nested deeper than 12/);
  assert.doesNotThrow(() => parseBoxes(nest(3), 0, undefined, { maxDepth: 3, maxBoxes: 100 }));
  assert.throws(() => parseBoxes(nest(4), 0, undefined, { maxDepth: 3, maxBoxes: 100 }), /nested deeper than 3/);
  const ten = cat(...Array.from({ length: 10 }, () => box('free', [])));
  assert.equal(parseBoxes(ten, 0, undefined, { maxDepth: 5, maxBoxes: 10 }).length, 10);
  assert.throws(() => parseBoxes(ten, 0, undefined, { maxDepth: 5, maxBoxes: 9 }), /more than 9 boxes/);
  assert.throws(() => probe(ten, { maxBoxes: 9 }), /more than 9 boxes/);
  assert.throws(() => probe(nest(5), { maxDepth: 3 }), /nested deeper than 3/);
  assert.doesNotThrow(() => probe(ten));
});

test('a 64-bit size, a cut 64-bit header, a cut uuid header, and size zero inside a container', () => {
  const big = cat(u32(1), str('mdat'), be(2 ** 32 + 20, 8), [1, 2, 3, 4]);
  const a = parseBoxes(big)[0]!;
  assert.deepEqual([a.type, a.size, a.headerSize, a.truncated], ['mdat', 20, 16, true]);
  assert.deepEqual(parseBoxes(cat(u32(1), str('mdat'), be(20, 8), [1, 2, 3, 4]))[0]!.size, 20);
  const cut = parseBoxes(cat(box('free', [1]), u32(1), str('mdat'), [0, 0, 0]));
  assert.deepEqual(cut.map((b) => [b.type, b.offset, b.size, b.headerSize, b.truncated, b.children.length]), [['free', 0, 9, 8, false, 0], ['mdat', 9, 11, 8, true, 0]]);
  const exact = parseBoxes(cat(u32(1), str('mdat'), be(16, 8)));
  assert.deepEqual([exact[0]!.size, exact[0]!.truncated], [16, false]);
  const cutUuid = parseBoxes(cat(box('free', []), u32(30), str('uuid'), [1, 2, 3]));
  assert.deepEqual(cutUuid.map((b) => [b.type, b.offset, b.size, b.headerSize, b.truncated]), [['free', 0, 8, 8, false], ['uuid', 8, 11, 8, true]]);
  const noUuid = parseBoxes(cat(u32(24), str('uuid'), new Array(16).fill(0xab)));
  assert.equal(noUuid[0]!.uuid, 'ab'.repeat(16));
  assert.equal(noUuid[0]!.truncated, false);
  const big64Uuid = parseBoxes(cat(u32(1), str('uuid'), be(40, 8), new Array(16).fill(1), [9, 9, 9, 9, 9, 9, 9, 9]))[0]!;
  assert.deepEqual([big64Uuid.headerSize, big64Uuid.size, big64Uuid.uuid], [32, 40, '01'.repeat(16)]);
  // size zero inside a container runs to the end of the container, not of the data
  const inner = parseBoxes(cat(box('moov', cat(u32(0), str('free'), [1, 2])), box('mdat', [7])));
  assert.deepEqual(inner.map((b) => [b.type, b.size]), [['moov', 8 + 10], ['mdat', 9]]);
  assert.deepEqual(inner[0]!.children.map((c) => [c.type, c.size, c.truncated]), [['free', 10, false]]);
  // a box exactly as big as its parent's remainder is whole; one byte over is truncated
  assert.equal(parseBoxes(cat(u32(17), str('moov'), box('free', [1])))[0]!.children[0]!.truncated, false);
  assert.equal(parseBoxes(cat(u32(16), str('moov'), box('free', [1])))[0]!.children[0]!.truncated, true);
  assert.equal(parseBoxes(cat(u32(16), str('moov'), box('free', [1])))[0]!.truncated, false);
});

test('a box with a 7-byte remainder ends the list, and parseBoxes honours start and end', () => {
  const d = cat(box('free', [1]), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(parseBoxes(d).length, 1);
  const two = cat(box('free', [1]), box('skip', [2]));
  assert.deepEqual(parseBoxes(two, 9).map((b) => [b.type, b.offset]), [['skip', 9]]);
  assert.deepEqual(parseBoxes(two, 0, 9).map((b) => b.type), ['free']);
  assert.deepEqual(parseBoxes(two, 0, 17).map((b) => [b.type, b.size, b.truncated]), [['free', 9, false], ['skip', 8, true]]);
  assert.equal(parseBoxes(two, 0, 8).length, 1);
  assert.equal(parseBoxes(two, 0, 7).length, 0);
});

test('size fields above 2^31 read as unsigned', () => {
  const b = parseBoxes(cat(u32(0xf0000000), str('mdat'), [1, 2, 3]))[0]!;
  assert.deepEqual([b.size, b.truncated], [11, true]);
  assert.throws(() => parseBoxes(cat(u32(1), str('mdat'), be(2 ** 53, 8))), /too large/);
  assert.deepEqual(parseBoxes(cat(u32(1), str('mdat'), be(2 ** 53 - 1, 8), [0]))[0]!.truncated, true);
});

test('the meta box is read as an ISO full box or a QuickTime atom, by what follows', () => {
  const hd = full('hdlr', 0, 0, u32(0), str('mdta'), new Array(12).fill(0), [0]);
  const qt = parseBoxes(box('meta', hd, box('keys', [0, 0, 0, 0, 0, 0, 0, 0])))[0]!;
  assert.deepEqual(qt.children.map((c) => c.type), ['hdlr', 'keys']);
  const iso = parseBoxes(full('meta', 0, 0, hd, box('keys', [0, 0, 0, 0, 0, 0, 0, 0])))[0]!;
  assert.deepEqual(iso.children.map((c) => c.type), ['hdlr', 'keys']);
  for (const t of ['hdlr', 'keys', 'ilst', 'free', 'ctry', 'lang']) {
    const m = parseBoxes(box('meta', box(t, [0, 0, 0, 0])))[0]!;
    assert.deepEqual(m.children.map((c) => c.type), [t], t);
  }
  // an ISO meta whose first child box type is not one of those is a full box: skip four bytes
  const isoOther = parseBoxes(full('meta', 0, 0, box('pitm', [0, 0, 0, 0, 0, 1])))[0]!;
  assert.deepEqual(isoOther.children.map((c) => c.type), ['pitm']);
  // a QuickTime-looking meta whose first atom is bigger than the box is not QuickTime
  const tooBig = parseBoxes(box('meta', cat(u32(100), str('hdlr'), [0, 0, 0, 0])))[0]!;
  assert.ok(!tooBig.children.some((c) => c.type === 'hdlr'), 'tooBig');
  // a first atom smaller than 8 bytes is not QuickTime either
  const small = parseBoxes(box('meta', cat(u32(4), str('hdlr'), [0, 0, 0, 0, 0, 0, 0, 0])))[0]!;
  assert.ok(!small.children.some((c) => c.type === 'hdlr'), 'small');
  // the atom type must be four characters of [a-z0-9 ]
  const odd = parseBoxes(box('meta', cat(u32(8), [0x68, 0x64, 0x6c, 0xff], [0, 0, 0, 0, 0, 0, 0, 0])))[0]!;
  assert.ok(!odd.children.some((c) => c.type === 'hdlr'), 'odd');
  const upper = parseBoxes(box('meta', cat(u32(8), str('HDLR'), [0, 0, 0, 0, 0, 0, 0, 0])))[0]!;
  assert.ok(!upper.children.some((c) => c.type === 'hdlr'), 'upper');
  // exactly 8 bytes: an atom with an empty body is QuickTime
  const eight = parseBoxes(box('meta', cat(u32(8), str('free'))))[0]!;
  assert.deepEqual(eight.children.map((c) => c.type), ['free']);
  const eightIso = parseBoxes(full('meta', 0, 0, cat(u32(8), str('xxxx'))))[0]!;
  assert.deepEqual(eightIso.children.map((c) => c.type), ['xxxx']);
});

test('iinf entries start after the version-dependent count, and ilst items are containers whatever their type', () => {
  const infe = (id: number, type: string) => full('infe', 2, 0, u16(id), u16(0), str(type), [0]);
  const v0 = parseBoxes(full('iinf', 0, 0, u16(1), infe(1, 'hvc1')))[0]!;
  assert.deepEqual(v0.children.map((c) => c.type), ['infe']);
  const v1 = parseBoxes(full('iinf', 1, 0, u32(1), infe(1, 'hvc1')))[0]!;
  assert.deepEqual(v1.children.map((c) => c.type), ['infe']);
  const ilst = parseBoxes(box('ilst', box('©nam', box('data', u32(1), u32(0), str('x'))), box('trkn', box('data', [0])))).at(0)!;
  assert.deepEqual(ilst.children.map((c) => [c.type, c.children.map((x) => x.type)]), [['©nam', ['data']], ['trkn', ['data']]]);
});

test('sample entries: video and audio fields come first, audio versions 1 and 2 are longer, other entries have no children', () => {
  const stsdOf = (entry: Uint8Array) => parseBoxes(stsd(entry))[0]!.children[0]!;
  assert.deepEqual(stsdOf(visualEntry('avc1', 64, 48, avcC(1, 2, 3))).children.map((c) => c.type), ['avcC']);
  assert.deepEqual(stsdOf(visualEntry('avc1', 64, 48)).children, []);
  const audio = (ver: number, extra: number) => box('mp4a', new Array(6).fill(0), u16(1), u16(ver), u16(0), u32(0), u16(2), u16(16), u16(0), u16(0), u32(44100 * 65536), new Array(extra).fill(0), esds(2));
  assert.deepEqual(stsdOf(audio(0, 0)).children.map((c) => c.type), ['esds']);
  assert.deepEqual(stsdOf(audio(1, 16)).children.map((c) => c.type), ['esds']);
  assert.deepEqual(stsdOf(audio(2, 36)).children.map((c) => c.type), ['esds']);
  assert.deepEqual(stsdOf(box('tx3g', [1, 2, 3, 4], box('free', []))).children, []);
  assert.deepEqual(stsdOf(box('mett', box('free', []))).children, []);
  // a video entry with nothing after its 78 fixed bytes, and one that ends exactly there
  assert.deepEqual(stsdOf(box('avc1', new Array(78).fill(0))).children, []);
  assert.deepEqual(stsdOf(box('avc1', new Array(79).fill(0))).children, []);
  assert.deepEqual(stsdOf(box('avc1', new Array(78).fill(0), box('avcC', [1, 2, 3, 4]))).children.map((c) => c.type), ['avcC']);
});

test('the sample-entry fourcc decides video, audio, or neither', () => {
  const probeEntry = (entry: Uint8Array, handler = 'vide') => probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, 1000), handler, box('stbl', stsd(entry)))), box('mdat', [0]))).tracks[0]!;
  for (const t of ['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp08', 'vp09', 'mp4v', 'encv', 'dvh1', 'dvhe', 'jpeg', 'mjp2', 'apch', 'apcn', 'apcs', 'apco', 'ap4h']) {
    const tr = probeEntry(visualEntry(t, 320, 240));
    assert.deepEqual([tr.codec, tr.width, tr.height], [t, 320, 240], t);
  }
  for (const t of ['mp4a', 'enca', 'Opus', 'ac-3', 'ec-3', 'alac', 'fLaC', 'sowt', 'twos', 'lpcm', 'ipcm', 'fpcm', 'samr', 'sawb', '.mp3']) {
    const tr = probeEntry(audioEntry(t, 2, 48000), 'soun');
    assert.deepEqual([tr.codec, tr.channels, tr.sampleRate, tr.width], [t, 2, 48000, undefined], t);
  }
  const other = probeEntry(box('tx3g', new Array(40).fill(0)), 'text');
  assert.deepEqual([other.codec, other.width, other.channels, other.sampleRate, other.kind], ['tx3g', undefined, undefined, undefined, 'text']);
  // a fourcc that only resembles a known one is not that kind
  for (const t of ['xavc', 'AVC1', 'avc2', 'vp10']) assert.equal(probeEntry(visualEntry(t, 320, 240)).width, undefined, t);
  for (const t of ['xmp4', 'MP4A', 'mp4b', 'opus']) assert.equal(probeEntry(audioEntry(t, 2, 8000), 'soun').channels, undefined, t);
});

test('find and findAll pick by type', () => {
  const top = parseBoxes(cat(box('free', [1]), box('skip', [2]), box('free', [3])));
  assert.equal(find(top, 'skip')!.offset, 9);
  assert.equal(find(top, 'free')!.offset, 0);
  assert.equal(find(top, 'nope'), undefined);
  assert.deepEqual(findAll(top, 'free').map((b) => b.offset), [0, 18]);
  assert.deepEqual(findAll(top, 'nope'), []);
});

// ------------------------------------------------------------ codec strings in depth

test('esds descriptors: multi-byte lengths, a missing decoder-specific info, the escape for audio object types 32 and up', () => {
  const body = (...parts: number[][]) => cat([0, 0, 0, 0], ...parts);
  // ES descriptor (tag 3) with a one-byte length, then DecoderConfig (tag 4) with a four-byte length 0x80808015 -> 21, then DSI
  const dsi = [0x05, 0x02, 0x12, 0x10];
  const dcd = [0x04, 0x80, 0x80, 0x80, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, ...dsi];
  const es = [0x03, 0x80, 0x80, 0x80, 3 + dcd.length, 0, 1, 0, ...dcd];
  const d = body(es);
  assert.equal(esdsCodec(d, 0, d.length), 'mp4a.40.2');
  // no DSI: the string stops at the object type
  const dcdNoDsi = [0x04, 13, 0x6b, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0];
  const d2 = body([0x03, 3 + dcdNoDsi.length, 0, 1, 0, ...dcdNoDsi]);
  assert.equal(esdsCodec(d2, 0, d2.length), 'mp4a.6B');
  // a DSI tag that is not 5 right after the config does not count
  const dcdOther = [0x04, 13 + 2, 0x40, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0x06, 0x00];
  const d3 = body([0x03, 3 + dcdOther.length, 0, 1, 0, ...dcdOther]);
  assert.equal(esdsCodec(d3, 0, d3.length), 'mp4a.40');
  // escape: object type 31 means 32 + the next six bits
  const esc = [0x05, 0x02, (31 << 3) | (3 >> 3), (3 << 5) & 0xff]; // 5 bits 11111, then 6 bits 000011 -> 32 + 3
  const dcdEsc = [0x04, 13 + esc.length, 0x40, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, ...esc];
  const d4 = body([0x03, 3 + dcdEsc.length, 0, 1, 0, ...dcdEsc]);
  assert.equal(esdsCodec(d4, 0, d4.length), 'mp4a.40.35');
  const esc2 = [0x05, 0x02, (31 << 3) | 7, 0xe0]; // low 3 bits of byte 0 = 7 -> 7<<3 = 56, plus top 3 bits of byte 1 = 7 -> 63 -> 32 + 63
  const dcdEsc2 = [0x04, 13 + esc2.length, 0x40, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, ...esc2];
  const d5 = body([0x03, 3 + dcdEsc2.length, 0, 1, 0, ...dcdEsc2]);
  assert.equal(esdsCodec(d5, 0, d5.length), 'mp4a.40.95');
  // a descriptor of an unknown tag is skipped by its length; nothing found gives undefined
  assert.equal(esdsCodec(body([0x09, 2, 0, 0]), 0, 8), undefined);
  assert.equal(esdsCodec(body([]), 0, 4), undefined);
  // the search stops at `end`, even when the data goes on
  const d6 = body([0x03, 3 + dcdNoDsi.length, 0, 1, 0, ...dcdNoDsi]);
  assert.equal(esdsCodec(d6, 0, 4), undefined);
  // a descriptor cut inside its length is an IsoError
  assert.throws(() => esdsCodec(body([0x03, 0x80]), 0, 6), (e: Error) => e instanceof IsoError && /a descriptor is cut short/.test(e.message));
  // the object type byte is upper-case hex, two digits
  const dcdLow = [0x04, 13, 0x0a, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0];
  const d7 = body([0x03, 3 + dcdLow.length, 0, 1, 0, ...dcdLow]);
  assert.equal(esdsCodec(d7, 0, d7.length), 'mp4a.0A');
  const dcdFf = [0x04, 13, 0xff, 0x15, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0];
  assert.equal(esdsCodec(body([0x03, 3 + dcdFf.length, 0, 1, 0, ...dcdFf]), 0, 4 + 5 + dcdFf.length), 'mp4a.FF');
});

test('hevc codec string: profile space, tier, reversed compatibility flags, trailing zero constraint bytes dropped, hex in capitals', () => {
  const cfg = (b1: number, compat: number, constraints: number[], level: number) => new Uint8Array([1, b1, ...be(compat, 4), ...constraints, level]);
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x60000000, [0x90, 0, 0, 0, 0, 0], 93), 0), 'hvc1.1.6.L93.90');
  assert.equal(hevcCodec('hvc1', cfg(0x02, 0x04000000, [0xb0, 0, 0, 0, 0, 0], 120), 0), 'hvc1.2.20.L120.B0'); // compat bit 5 reversed -> 0x20
  assert.equal(hevcCodec('hev1', cfg(0x01 | 0x20, 0x60000000, [0, 0, 0, 0, 0, 0], 63), 0), 'hev1.1.6.H63');
  assert.equal(hevcCodec('hvc1', cfg(0x40 | 0x01, 0x60000000, [0, 0, 0, 0, 0, 0], 63), 0), 'hvc1.A1.6.L63');
  assert.equal(hevcCodec('hvc1', cfg(0x80 | 0x01, 0x60000000, [0, 0, 0, 0, 0, 0], 63), 0), 'hvc1.B1.6.L63');
  assert.equal(hevcCodec('hvc1', cfg(0xc0 | 0x01, 0x60000000, [0, 0, 0, 0, 0, 0], 63), 0), 'hvc1.C1.6.L63');
  assert.equal(hevcCodec('hvc1', cfg(0x1f, 0x00000001, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.31.80000000.L1');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x60000000, [0x0a, 0xb0, 0, 0xc0, 0, 0], 1), 0), 'hvc1.1.6.L1.A.B0.0.C0');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x60000000, [0, 0, 0, 0, 0, 0xff], 1), 0), 'hvc1.1.6.L1.0.0.0.0.0.FF');
  // an offset into the data
  const padded = cat([9, 9, 9], cfg(0x01, 0x60000000, [0x90, 0, 0, 0, 0, 0], 93));
  assert.equal(hevcCodec('hvc1', padded, 3), 'hvc1.1.6.L93.90');
  // the highest compatibility bit (bit 31) reverses to bit 0, and bit 0 to 0x80000000, written in capitals
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x80000000, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.1.1.L1');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0xffffffff, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.1.FFFFFFFF.L1');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x00000010, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.1.8000000.L1');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x0000a000, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.1.50000.L1');
  assert.equal(hevcCodec('hvc1', cfg(0x01, 0x000000ab, [0, 0, 0, 0, 0, 0], 1), 0), 'hvc1.1.D5000000.L1');
});

test('codec strings for avc3, hev1, vp08, av1 levels and tiers, and the audio and fixed ones', () => {
  const vt = (entry: Uint8Array) => probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30, 0, entry)), box('mdat', [0]))).tracks[0]!.codecString;
  assert.equal(vt(visualEntry('avc3', 640, 360, avcC(0x4d, 0x40, 0x28))), 'avc3.4d4028');
  assert.equal(vt(visualEntry('avc1', 640, 360, avcC(0x01, 0x02, 0x03))), 'avc1.010203'); // two hex digits each
  assert.equal(vt(visualEntry('avc1', 640, 360, avcC(0xab, 0xcd, 0xef))), 'avc1.abcdef'); // lower case
  const hvcC = box('hvcC', [1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 93, 0, 0]);
  assert.equal(vt(visualEntry('hev1', 640, 360, hvcC)), 'hev1.1.6.L93.90');
  assert.equal(vt(visualEntry('hvc1', 640, 360, box('hvcC', [1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 93]))), 'hvc1.1.6.L93.90'); // exactly 13 bytes
  assert.equal(vt(visualEntry('hvc1', 640, 360, box('hvcC', [1, 0x01, 0x60, 0, 0, 0, 0x90, 0, 0, 0, 0, 0]))), undefined); // 12 bytes
  assert.equal(vt(visualEntry('vp08', 640, 360, full('vpcC', 1, 0, [0, 10, 0x80, 2, 2, 2]))), 'vp08.00.10.08');
  assert.equal(vt(visualEntry('vp09', 640, 360, full('vpcC', 1, 0, [3, 51, 0xf0, 2, 2, 2]))), 'vp09.03.51.15');
  assert.equal(vt(visualEntry('vp09', 640, 360, full('vpcC', 1, 0, [2, 31, 0xa0]))), 'vp09.02.31.10'); // exactly 3 bytes after the header
  assert.equal(vt(visualEntry('vp09', 640, 360)), undefined);
  assert.equal(vt(visualEntry('av01', 640, 360)), undefined);
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0xc5, 0x00]))), 'av01.6.05M.08'); // profile = top 3 bits, level 5, 3 bytes is enough
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x00, 0x00, 0]))), 'av01.0.00M.08');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x1f, 0x80, 0]))), 'av01.0.31H.08');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x08, 0x40, 0]))), 'av01.0.08M.10');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x08, 0x60, 0]))), 'av01.0.08M.12');
  assert.equal(vt(visualEntry('av01', 640, 360, box('av1C', [0x81, 0x08, 0x20, 0]))), 'av01.0.08M.08'); // twelve-bit flag alone is ignored
  assert.equal(vt(visualEntry('mp4v', 640, 360)), undefined);
  const at = (entry: Uint8Array) => probe(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, 1000), 'soun', box('stbl', stsd(entry)))), box('mdat', [0]))).tracks[0]!.codecString;
  assert.equal(at(audioEntry('Opus', 2, 48000)), 'opus');
  assert.equal(at(audioEntry('fLaC', 2, 44100)), 'flac');
  assert.equal(at(audioEntry('ac-3', 6, 48000)), 'ac-3');
  assert.equal(at(audioEntry('ec-3', 6, 48000)), 'ec-3');
  assert.equal(at(audioEntry('alac', 2, 44100)), 'alac');
  assert.equal(at(audioEntry('sowt', 2, 44100)), undefined);
  assert.equal(at(audioEntry('mp4a', 2, 44100)), undefined); // no esds
  assert.equal(at(audioEntry('enca', 2, 44100, esds(2))), undefined); // only mp4a reads esds
  assert.equal(at(audioEntry('mp4a', 2, 44100, esds(2))), 'mp4a.40.2');
});

// ------------------------------------------------------------ ISO 6709

test('ISO 6709 in every precision, signs, altitude forms, and what it refuses', () => {
  const near = (a: GeoLike | undefined, lat: number, lon: number, alt?: number) => {
    assert.ok(a, 'parsed');
    assert.ok(Math.abs(a.latitude - lat) < 1e-9 && Math.abs(a.longitude - lon) < 1e-9, JSON.stringify(a));
    assert.equal(a.altitude, alt);
  };
  type GeoLike = { latitude: number; longitude: number; altitude?: number };
  near(parseIso6709('+40-074/'), 40, -74);
  near(parseIso6709('+40.5+074.25/'), 40.5, 74.25);
  near(parseIso6709('-40.5-074.25/'), -40.5, -74.25);
  near(parseIso6709('+4030-07400/'), 40.5, -74);
  near(parseIso6709('+4030.5-07400.3/'), 40 + 30.5 / 60, -(74 + 0.3 / 60));
  near(parseIso6709('+403015-0740045/'), 40 + 30 / 60 + 15 / 3600, -(74 + 0 / 60 + 45 / 3600));
  near(parseIso6709('+403015.5-0740045.25/'), 40 + 30 / 60 + 15.5 / 3600, -(74 + 45.25 / 3600));
  near(parseIso6709('+37.3349-122.0090+012.345/'), 37.3349, -122.009, 12.345);
  near(parseIso6709('+37.3349-122.0090-012.5/'), 37.3349, -122.009, -12.5);
  near(parseIso6709('+37.3349-122.0090+10CRSWGS_84/'), 37.3349, -122.009, 10);
  near(parseIso6709('+37.3349-122.0090/'), 37.3349, -122.009);
  near(parseIso6709('+37.3349-122.0090'), 37.3349, -122.009); // the slash is optional
  near(parseIso6709('  +37.3349-122.0090/  '), 37.3349, -122.009); // surrounding space
  near(parseIso6709('+00.0000+000.0000/'), 0, 0);
  near(parseIso6709('+90.0000+180.0000/'), 90, 180);
  near(parseIso6709('-90.0000-180.0000/'), -90, -180);
  assert.equal(parseIso6709('+90.0001+000.0000/'), undefined);
  assert.equal(parseIso6709('+00.0000+180.0001/'), undefined);
  assert.equal(parseIso6709('+9100-07400/'), undefined); // 91 degrees
  assert.equal(parseIso6709('37.3349-122.0090/'), undefined); // no sign
  assert.equal(parseIso6709('+37.3349 -122.0090/'), undefined);
  assert.equal(parseIso6709('x+37.3349-122.0090/'), undefined);
  assert.equal(parseIso6709('+37.3349-122.0090/x'), undefined);
  assert.equal(parseIso6709('+3-122.0090/'), undefined); // latitude needs two degree digits
  assert.equal(parseIso6709('+37.3349-12.0090/'), undefined); // longitude needs three
  assert.equal(parseIso6709('+37.3349-1222.0090/'), undefined);
  assert.equal(parseIso6709('+37.-122.0090/'), undefined);
  for (const bad of ['+373-12200/', '+37300-12200/', '+3730000-1220000/', '+3730-122000/', '+4030-0740/']) assert.equal(parseIso6709(bad), undefined, bad); // digit counts that are not degrees, minutes or seconds
  assert.equal(parseIso6709('+37.3349-122.0090+/'), undefined);
  assert.equal(parseIso6709('+37.3349-122.0090+1.CRSx/'), undefined);
  assert.equal(parseIso6709('+37.3349-122.0090+1CRS/'), undefined);
});

test('GPS from the ©xyz atom: the text starts after four bytes, NULs are dropped, and a tiny atom gives nothing', () => {
  const withXyz = (payload: Uint8Array | number[]) => probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), box('udta', box('©xyz', payload))), box('mdat', [0])));
  assert.deepEqual(withXyz(cat(u16(10), u16(0x15c7), str('+10.0+020.0/'))).gps, { latitude: 10, longitude: 20 });
  assert.deepEqual(withXyz(cat(u16(10), u16(0x15c7), str('+10.0+020.0/'), [0, 0])).gps, { latitude: 10, longitude: 20 });
  assert.equal(withXyz([0, 0, 0, 0]).gps, undefined); // nothing after the four bytes
  assert.equal(withXyz([0, 0, 0, 0, 0x2b]).gps, undefined); // one character is not a location
  assert.equal(withXyz(cat(u16(0), u16(0), str('garbage'))).gps, undefined);
  // the metadata key is the fallback, and ©xyz wins when both are there
  const both = probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), box('udta', box('©xyz', cat(u16(10), u16(0x15c7), str('+10.0+020.0/')))), mdtaMeta([['com.apple.quicktime.location.ISO6709', '+30.0+040.0/']])), box('mdat', [0])));
  assert.deepEqual(both.gps, { latitude: 10, longitude: 20 });
  const bad = probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), videoTrak(1, 640, 360, 1, 30), box('udta', box('©xyz', cat(u16(0), u16(0), str('nope')))), mdtaMeta([['com.apple.quicktime.location.ISO6709', '+30.0+040.0/']])), box('mdat', [0])));
  assert.deepEqual(bad.gps, { latitude: 30, longitude: 40 });
  assert.equal(probe(movie()).gps, undefined);
});

// ------------------------------------------------------------ tracks in depth

const mvhd1 = (timescale: number, duration: number, created: number) => full('mvhd', 1, 0, be(created, 8), be(created, 8), u32(timescale), be(duration, 8), fixed(1), u16(0x100), new Array(10).fill(0), MATRIX[0]!, new Array(24).fill(0), u32(3));
const tkhd1 = (id: number, duration: number, w: number, h: number, rot: 0 | 90 | 180 | 270 = 0, flags = 3) =>
  full('tkhd', 1, flags, be(0, 8), be(0, 8), u32(id), u32(0), be(duration, 8), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), MATRIX[rot]!, fixed(w), fixed(h));
const mdhd1 = (timescale: number, duration: number, lang = 'eng') => {
  const l = lang.split('').reduce((acc, ch) => (acc << 5) | (ch.charCodeAt(0) - 0x60), 0);
  return full('mdhd', 1, 0, be(0, 8), be(0, 8), u32(timescale), be(duration, 8), u16(l), u16(0));
};
const sttsMulti = (...runs: [number, number][]) => full('stts', 0, 0, u32(runs.length), runs.flatMap(([c, d]) => [...u32(c), ...u32(d)]));
const stszFixed = (size: number, count: number) => full('stsz', 0, 0, u32(size), u32(count));
const file = (...moovParts: Uint8Array[]) => cat(ftyp('isom', ['isom']), box('moov', ...moovParts), box('mdat', [0]));

test('64-bit headers: movie, track and media durations above 2^32 read whole', () => {
  const big = 2 ** 33 + 5;
  const stbl = box('stbl', stsd(visualEntry('avc1', 64, 48, avcC(1, 2, 3))), sttsMulti([10, 1]), stszTable([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  const p = probe(file(mvhd1(1000, big, 3_786_912_000), trak(tkhd1(7, big, 64, 48), mdhd1(1000, big, 'deu'), 'vide', stbl)));
  assert.equal(p.timescale, 1000);
  assert.equal(p.durationSeconds, big / 1000);
  assert.equal(p.creationTime!.toISOString(), '2024-01-01T00:00:00.000Z');
  const t = p.tracks[0]!;
  assert.deepEqual([t.id, t.timescale, t.durationSeconds, t.language, t.enabled, t.width, t.height], [7, 1000, big / 1000, 'deu', true, 64, 48]);
  const created2 = probe(file(mvhd1(1000, 1000, 2 ** 32 + 2_082_844_800 + 60)));
  assert.equal(created2.creationTime!.getTime(), (2 ** 32 + 60) * 1000);
  // version 0 reads 32-bit fields: the same bytes of a version-1 box would be read differently
  assert.equal(probe(file(mvhd(1000, 0xfffffff0, 2_082_844_800 + 1))).durationSeconds, 0xfffffff0 / 1000);
});

test('a movie header cut short and a track header cut short are IsoErrors that name what was cut', () => {
  const m = file(mvhd(1000, 1000));
  assert.throws(() => probe(m.subarray(0, 20 + 8 + 8 + 4 + 10)), (e: Error) => e instanceof IsoError && /the movie header is cut short/.test(e.message));
  const lastTkhd = (head: Uint8Array) => cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000), box('trak', box('mdia', mdhd(1000, 1000), hdlr('vide')), head)));
  const t0 = lastTkhd(tkhd(1, 1000, 0, 0));
  assert.throws(() => probe(t0.subarray(0, t0.length - 40)), (e: Error) => e instanceof IsoError && /a track header is cut short/.test(e.message));
  const t1 = lastTkhd(tkhd1(1, 1000, 0, 0));
  assert.throws(() => probe(t1.subarray(0, t1.length - 40)), /a track header is cut short/);
  assert.throws(() => probe(t0.subarray(0, t0.length - 6)), /a track header is cut short/); // the matrix and size are cut
  assert.doesNotThrow(() => probe(t0));
  assert.doesNotThrow(() => probe(t1));
  // a version-1 header needs 32 bytes after the flags, a version-0 header 20: exactly enough does not throw
  assert.doesNotThrow(() => probe(file(mvhd(1000, 1000))));
  const tight = cat(ftyp('isom', ['isom']), box('moov', box('mvhd', [0, 0, 0, 0], new Array(16).fill(0))));
  assert.doesNotThrow(() => probe(tight));
  const tight1 = cat(ftyp('isom', ['isom']), box('moov', box('mvhd', [1, 0, 0, 0], new Array(28).fill(0))));
  assert.doesNotThrow(() => probe(tight1));
  const short1 = cat(ftyp('isom', ['isom']), box('moov', box('mvhd', [1, 0, 0, 0], new Array(27).fill(0))));
  assert.throws(() => probe(short1), /the movie header is cut short/);
});

test('the track matrix, its sizes and handler decide rotation, coded and displayed size, and kind', () => {
  const mk = (handler: string, w: number, h: number, rot: 0 | 90 | 180 | 270, entry?: Uint8Array) => probe(file(mvhd(1000, 1000), trak(tkhd(1, 1000, w, h, rot), mdhd(1000, 1000), handler, box('stbl', stsd(...(entry ? [entry] : []))))));
  // the tkhd size is used only when the sample entry gives no width
  const fromTkhd = mk('vide', 1280, 720, 90, undefined).tracks[0]!;
  assert.deepEqual([fromTkhd.width, fromTkhd.height, fromTkhd.displayWidth, fromTkhd.displayHeight], [1280, 720, 720, 1280]);
  const fromTkhd2 = mk('vide', 1280.6, 719.4, 0, undefined).tracks[0]!;
  assert.deepEqual([fromTkhd2.width, fromTkhd2.height], [1281, 719]);
  const fromEntry = mk('vide', 1280, 720, 0, visualEntry('avc1', 640, 360)).tracks[0]!;
  assert.deepEqual([fromEntry.width, fromEntry.height], [640, 360]);
  const zeroEntry = mk('vide', 1280, 720, 0, visualEntry('avc1', 0, 0)).tracks[0]!;
  assert.deepEqual([zeroEntry.width, zeroEntry.height], [1280, 720]);
  const noSize = mk('vide', 0, 0, 0, undefined).tracks[0]!;
  assert.deepEqual([noSize.width, noSize.height], [undefined, undefined]);
  const audioNoTkhdSize = mk('soun', 1280, 720, 0, undefined).tracks[0]!;
  assert.deepEqual([audioNoTkhdSize.width, audioNoTkhdSize.height], [undefined, undefined]); // only video falls back to the tkhd
  assert.equal(mk('vide', 100, 50, 0, visualEntry('avc1', 640, 360)).tracks[0]!.displayWidth, 640);
  // kind by handler
  const kinds: [string, string][] = [['vide', 'video'], ['pict', 'video'], ['soun', 'audio'], ['subt', 'subtitle'], ['sbtl', 'subtitle'], ['text', 'text'], ['meta', 'metadata'], ['mdta', 'metadata'], ['hint', 'other'], ['tmcd', 'other']];
  for (const [h, k] of kinds) {
    const t = mk(h, 0, 0, 0).tracks[0]!;
    assert.deepEqual([t.handler, t.kind], [h, k], h);
  }
  assert.deepEqual(['x   ', 'Vide', 'SOUN', 'vid '].map((h) => mk(h, 0, 0, 0).tracks[0]!.kind), ['other', 'other', 'other', 'other']);
  // a track with no hdlr box has an empty handler
  const noHdlr = probe(file(mvhd(1000, 1000), box('trak', tkhd(1, 1000, 0, 0), box('mdia', mdhd(1000, 1000))))).tracks[0]!;
  assert.deepEqual([noHdlr.handler, noHdlr.kind], ['', 'other']);
  // a trak without tkhd or without mdia is dropped
  assert.equal(probe(file(mvhd(1000, 1000), box('trak', box('mdia', mdhd(1000, 1000))))).tracks.length, 0);
  assert.equal(probe(file(mvhd(1000, 1000), box('trak', tkhd(1, 1000, 0, 0)))).tracks.length, 0);
  assert.equal(probe(file(mvhd(1000, 1000), box('trak', tkhd(1, 1000, 0, 0), box('mdia', mdhd(1000, 1000), hdlr('vide'))))).tracks.length, 1);
});

test('a rotated matrix with the sign and place of every term: only a and b matter for the angle, and the table goes by 90 degrees', () => {
  assert.equal(rotationFromMatrix(1, 0, 0, 1), 0);
  assert.equal(rotationFromMatrix(0, 1, 0, 0), 90);
  assert.equal(rotationFromMatrix(-1, 0, 0, 0), 180);
  assert.equal(rotationFromMatrix(0, -1, 0, 0), 270);
  assert.equal(rotationFromMatrix(0.7, 0.7, 0, 0), 90); // 45 degrees rounds up to a quarter turn
  assert.equal(rotationFromMatrix(0.7, -0.7, 0, 0), 0); // -45 rounds to zero (towards +0)
  assert.equal(rotationFromMatrix(0.9, 0.2, 0, 0), 0);
  assert.equal(rotationFromMatrix(0.2, 0.9, 0, 0), 90);
  assert.equal(rotationFromMatrix(-0.9, -0.2, 0, 0), 180);
  assert.equal(rotationFromMatrix(-0.2, -0.9, 0, 0), 270);
  assert.equal(rotationFromMatrix(0, 0, 0, 0), 0);
  assert.ok([0, 90, 180, 270].includes(rotationFromMatrix(-1, 0.0001, 0, 0)));
});

test('media header: language, timescale, duration; a track without mdhd borrows the movie timescale', () => {
  const lang = (l: string, v1 = false) => probe(file(mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), v1 ? mdhd1(1000, 1000, l) : mdhd(1000, 1000, l), 'soun', box('stbl', stsd())))).tracks[0]!.language;
  assert.equal(lang('eng'), 'eng');
  assert.equal(lang('zho', true), 'zho');
  assert.equal(lang('und'), undefined);
  assert.equal(lang('aaa'), 'aaa');
  assert.equal(lang('zzz'), 'zzz');
  const packed = (a: number, b: number, c: number) => probe(file(mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), full('mdhd', 0, 0, u32(0), u32(0), u32(1000), u32(1000), u16((a << 10) | (b << 5) | c), u16(0)), 'soun', box('stbl', stsd())))).tracks[0]!.language;
  assert.equal(packed(0, 0, 0), undefined); // ``` is not a language
  assert.equal(packed(27, 1, 1), undefined); // '{aa' is not letters
  assert.equal(packed(1, 1, 27), undefined);
  assert.equal(packed(1, 27, 1), undefined);
  assert.equal(packed(1, 2, 3), 'abc');
  const noMdhd = probe(file(mvhd(2000, 4000), box('trak', tkhd(1, 6000, 0, 0), box('mdia', hdlr('soun'), minf(box('stbl', stsd())))))).tracks[0]!;
  assert.deepEqual([noMdhd.timescale, noMdhd.durationSeconds, noMdhd.language], [2000, 3, undefined]);
  // a media header of timescale zero falls back to the movie duration
  const zeroScale = probe(file(mvhd(1000, 5000), trak(tkhd(1, 2500, 0, 0), mdhd(0, 99), 'soun', box('stbl', stsd())))).tracks[0]!;
  assert.deepEqual([zeroScale.timescale, zeroScale.durationSeconds], [0, 2.5]);
  // no movie timescale and no media header: no duration
  const none = probe(cat(ftyp('isom', ['isom']), box('moov', box('trak', tkhd(1, 2500, 0, 0), box('mdia', hdlr('soun')))))).tracks[0]!;
  assert.equal(none.durationSeconds, 2500);
});

test('sample tables: frame rate from stts, bitrate from stsz, fixed and per-sample sizes, run lengths', () => {
  const tr = (stbl: Uint8Array, secs = 2, kind: 'vide' | 'soun' = 'vide') => probe(file(mvhd(1000, secs * 1000), trak(tkhd(1, secs * 1000, 0, 0), mdhd(1000, secs * 1000), kind, stbl))).tracks[0]!;
  const a = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), sttsMulti([30, 40], [30, 40]), stszFixed(1000, 60)));
  assert.deepEqual([a.sampleCount, a.frameRate, a.bitrate], [60, 30, 240_000]);
  const b = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), sttsMulti([25, 40]), stszTable([100, 200, 300])));
  assert.deepEqual([b.sampleCount, b.frameRate, b.bitrate], [25, 12.5, 2400]); // the sample count comes from stts, the bytes from stsz
  const c = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), stszTable([100, 200, 300])));
  assert.deepEqual([c.sampleCount, c.frameRate, c.bitrate], [3, 1.5, 2400]); // no stts: the count comes from stsz
  const d = tr(box('stbl', stsd(audioEntry('mp4a', 2, 44100)), sttsMulti([86, 1024]), stszFixed(400, 86)), 2, 'soun');
  assert.deepEqual([d.sampleCount, d.frameRate, d.bitrate], [86, undefined, 137_600]); // audio has no frame rate
  const e = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), sttsMulti([7, 1])), 3);
  assert.deepEqual([e.sampleCount, e.frameRate, e.bitrate], [7, 2.333, undefined]); // frame rate has three decimals
  const f = tr(box('stbl', stsd(visualEntry('avc1', 64, 48))));
  assert.deepEqual([f.sampleCount, f.frameRate, f.bitrate], [undefined, undefined, undefined]);
  const g = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), stszFixed(0, 0)));
  assert.deepEqual([g.sampleCount, g.bitrate], [0, 0]);
  // a stts entry table cut short counts only the whole entries; a stsz table likewise
  const cutStts = full('stts', 0, 0, u32(5), u32(10), u32(1), u32(10), u32(1), u32(10));
  assert.equal(tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), cutStts)).sampleCount, 20 + 10 - 10); // two whole entries and an entry of 4 bytes
  const cutStsz = full('stsz', 0, 0, u32(0), u32(100), u32(1000), u32(2000), u32(3000));
  const cs = tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), cutStsz));
  assert.equal(cs.sampleCount, 100);
  assert.equal(cs.bitrate, Math.round((6000 * 8) / 2));
  const exactStts = full('stts', 0, 0, u32(2), u32(10), u32(1), u32(5), u32(1));
  assert.equal(tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), exactStts)).sampleCount, 15);
  const exactStsz = full('stsz', 0, 0, u32(0), u32(2), u32(7), u32(9));
  assert.equal(tr(box('stbl', stsd(visualEntry('avc1', 64, 48)), exactStsz)).bitrate, Math.round((16 * 8) / 2));
  // stbl missing altogether
  const none = probe(file(mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, 1000), 'vide', box('free', [])))).tracks[0]!;
  assert.deepEqual([none.codec, none.codecString, none.sampleCount], [undefined, undefined, undefined]);
  // an empty stsd has no codec
  assert.equal(tr(box('stbl', stsd())).codec, undefined);
});

test('the track-enabled flag is bit zero, and the id comes from the right place for both versions', () => {
  const flags = (n: number) => probe(file(mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0, 0, n), mdhd(1000, 1000), 'soun', box('stbl', stsd())))).tracks[0]!.enabled;
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(flags), [false, true, false, true, false, true]);
  const v1 = probe(file(mvhd(1000, 1000), trak(tkhd1(300, 1000, 0, 0, 0, 2), mdhd(1000, 1000), 'soun', box('stbl', stsd())))).tracks[0]!;
  assert.deepEqual([v1.id, v1.enabled], [300, false]);
});

// ------------------------------------------------------------ the movie, checks, metadata

test('ftyp: brands, minor version, a short ftyp, and what the checks say', () => {
  const p = probe(cat(box('ftyp', str('M4A '), u32(0x200), str('M4A '), str('mp42'), str('isom')), box('moov', mvhd(1000, 1000)), box('mdat', [0])));
  assert.deepEqual([p.majorBrand, p.minorVersion, p.brands], ['M4A ', 0x200, ['M4A ', 'mp42', 'isom']]);
  assert.equal(p.checks.find((c) => c.name === 'ftyp')!.message, 'brand M4A ');
  const none = probe(cat(box('ftyp', str('M4A '), u32(0)), box('mdat', [0])));
  assert.deepEqual([none.majorBrand, none.minorVersion, none.brands], ['M4A ', 0, []]);
  const tiny = probe(cat(box('ftyp', str('M4A ')), box('mdat', [0])));
  assert.deepEqual([tiny.majorBrand, tiny.minorVersion, tiny.brands], [undefined, undefined, []]);
  const partial = probe(cat(box('ftyp', str('M4A '), u32(0), [1, 2, 3]), box('mdat', [0])));
  assert.deepEqual(partial.brands, []);
  const first = (t: string) => probe(cat(box(t, [0]), ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000)), box('mdat', [0]))).checks.find((c) => c.name === 'ftyp-first')!;
  assert.equal(first('wide').ok, true);
  assert.equal(first('free').ok, true);
  assert.equal(first('skip').ok, false);
  assert.match(first('skip').message, /the first box is "skip", not ftyp/);
  assert.equal(probe(movie()).checks.find((c) => c.name === 'ftyp-first')!.message, 'ftyp is the first box');
  const ck = (f: Uint8Array) => Object.fromEntries(probe(f).checks.map((c) => [c.name, c]));
  const noFtyp = ck(cat(box('moov', mvhd(1000, 1000)), box('mdat', [0])));
  assert.equal(noFtyp['ftyp']!.message, 'there is no ftyp box');
  assert.equal(noFtyp['ftyp-first'], undefined);
  assert.equal(ck(movie())['ftyp']!.message, 'brand isom');
  assert.equal(ck(movie())['moov']!.message, 'movie box present');
  assert.equal(ck(movie())['mdat']!.message, 'media data present');
  assert.equal(ck(movie())['tracks']!.message, '2 track(s)');
  assert.equal(ck(movie())['codecs']!.message, 'every audio and video track has a sample description');
  assert.equal(ck(movie())['track-ids']!.ok, true);
  assert.equal(ck(movie())['durations']!.message, 'track durations agree with the movie');
  assert.equal(ck(movie())['complete']!.message, 'every box is complete');
  assert.equal(ck(movie())['faststart']!.message, 'moov comes before mdat: playback can start before the download ends');
  const noMoov = ck(cat(ftyp('isom', ['isom']), box('mdat', [0])));
  assert.match(noMoov['moov']!.message, /there is no moov box/);
  assert.equal(noMoov['moov']!.ok, false);
  assert.equal(noMoov['faststart'], undefined);
  assert.equal(noMoov['tracks']!.message, 'no tracks');
  assert.equal(noMoov['tracks']!.ok, false);
  const noMdat = ck(cat(ftyp('isom', ['isom']), box('moov', mvhd(1000, 1000))));
  assert.equal(noMdat['mdat']!.ok, false);
  assert.equal(noMdat['mdat']!.message, 'there is no mdat box');
  assert.equal(noMdat['faststart'], undefined);
  const cutMoov = ck(cat(ftyp('isom', ['isom']), cat(u32(500), str('moov'), box('mvhd', new Array(100).fill(0)))));
  assert.equal(cutMoov['moov']!.message, 'the movie box is cut short');
  assert.equal(cutMoov['complete']!.message, 'the data ends inside a box');
  assert.equal(ck(movie('mdat-first'))['faststart']!.message, 'moov comes after mdat: a player must fetch the end of the file first');
});

test('codec and track-id checks name the offending tracks', () => {
  const noCodec = (id: number, h: string) => trak(tkhd(id, 1000, 0, 0), mdhd(1000, 1000), h, box('stbl', stsd()));
  const p = probe(file(mvhd(1000, 1000), noCodec(1, 'vide'), noCodec(2, 'soun'), noCodec(3, 'text')));
  const codecs = p.checks.find((c) => c.name === 'codecs')!;
  assert.equal(codecs.ok, false);
  assert.equal(codecs.message, 'track 1, 2 has no sample description');
  const dup = probe(file(mvhd(1000, 1000), noCodec(4, 'text'), noCodec(4, 'text')));
  assert.equal(dup.checks.find((c) => c.name === 'track-ids')!.ok, false);
  assert.equal(dup.checks.find((c) => c.name === 'codecs')!.ok, true);
  const zero = probe(file(mvhd(1000, 1000), noCodec(0, 'text')));
  assert.equal(zero.checks.find((c) => c.name === 'track-ids')!.ok, false);
  const one = probe(file(mvhd(1000, 1000), noCodec(1, 'text'), noCodec(2, 'text')));
  assert.equal(one.checks.find((c) => c.name === 'track-ids')!.ok, true);
  assert.equal(probe(file(mvhd(1000, 1000), noCodec(1, 'text'))).checks.find((c) => c.name === 'tracks')!.message, '1 track(s)');
});

test('the duration check: 5 percent or 2 seconds of slack, whichever is more, and only when the movie has a duration', () => {
  const dur = (movieSecs: number, trackSecs: number) => {
    const p = probe(file(mvhd(1000, movieSecs * 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, trackSecs * 1000), 'soun', box('stbl', stsd(audioEntry('mp4a', 2, 8000, esds(2)))))));
    return p.checks.find((c) => c.name === 'durations');
  };
  assert.equal(dur(100, 100)!.ok, true);
  assert.equal(dur(100, 105)!.ok, true); // exactly 5 percent
  assert.equal(dur(100, 105.1)!.ok, false);
  assert.equal(dur(100, 95)!.ok, true);
  assert.equal(dur(100, 94.9)!.ok, false);
  assert.equal(dur(10, 12)!.ok, true); // two seconds is more than 5 percent of ten
  assert.equal(dur(10, 12.1)!.ok, false);
  assert.equal(dur(10, 8)!.ok, true);
  assert.equal(dur(10, 7.9)!.ok, false);
  assert.match(dur(10, 30)!.message, /track 1 differs from the movie duration by more than 5%/);
  assert.equal(dur(0, 5), undefined);
  assert.equal(dur(1000, 1000)!.message, 'track durations agree with the movie');
});

test('the movie duration: movie header, mehd v0 and v1 when the header says zero, never when it has one', () => {
  const frag = (mehd: Uint8Array, moovDur: number, ts = 1000) => probe(cat(ftyp('iso5', ['iso5']), box('moov', mvhd(ts, moovDur), box('mvex', mehd)), box('moof', full('mfhd', 0, 0, u32(1))), box('mdat', [0]))).durationSeconds;
  assert.equal(frag(full('mehd', 0, 0, u32(7000)), 0), 7);
  assert.equal(frag(full('mehd', 1, 0, be(2 ** 33, 8)), 0), 2 ** 33 / 1000);
  assert.equal(frag(full('mehd', 0, 0, u32(7000)), 3000), 3);
  assert.equal(frag(full('mehd', 0, 0, u32(7000)), 0, 0), undefined);
  assert.equal(frag(full('mehd', 0, 0, u32(7000)), 0, 2000), 3.5);
  const noMehd = probe(file(mvhd(1000, 0)));
  assert.equal(noMehd.durationSeconds, 0);
  assert.equal(probe(file(mvhd(0, 5000))).durationSeconds, undefined);
  assert.equal(probe(box('mdat', [0])).durationSeconds, undefined);
  assert.equal(probe(box('mdat', [0])).timescale, undefined);
  // fragmented: mvex in moov, or a moof at the top level, and neither otherwise
  assert.equal(probe(cat(ftyp('iso5', ['iso5']), box('moov', mvhd(1000, 1), box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)))))).fragmented, true);
  assert.equal(probe(cat(ftyp('iso5', ['iso5']), box('moof', full('mfhd', 0, 0, u32(1))))).fragmented, true);
  assert.equal(probe(cat(ftyp('iso5', ['iso5']), box('moov', mvhd(1000, 1)), box('mdat', [0]))).fragmented, false);
  assert.equal(probe(cat(ftyp('iso5', ['iso5']), box('moov', mvhd(1000, 1), box('free', []), box('mdat', [0])))).fragmented, false);
  // a fragmented file needs no mdat; creation time zero is unset
  const fr = probe(cat(ftyp('iso5', ['iso5']), box('moov', mvhd(1000, 1, 0), box('mvex', full('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0))))));
  assert.equal(fr.creationTime, undefined);
  assert.equal(fr.checks.find((c) => c.name === 'mdat')!.ok, true);
  assert.equal(probe(file(mvhd(1000, 1, 1))).creationTime!.getTime(), (1 - 2_082_844_800) * 1000);
});

test('metadata keys: text and integer values, several meta boxes, a bad key table, and the content identifier', () => {
  const keyed = (keyNames: string[], items: Uint8Array[]) => box('meta', full('hdlr', 0, 0, u32(0), str('mdta'), new Array(12).fill(0), [0]),
    full('keys', 0, 0, u32(keyNames.length), ...keyNames.map((k) => cat(u32(8 + k.length), str('mdta'), str(k)))), box('ilst', ...items));
  const item = (idx: number, ...payload: (Uint8Array | number[])[]) => box(String.fromCharCode(0, 0, 0, idx), box('data', ...payload));
  const inFile = (...meta: Uint8Array[]) => probe(file(mvhd(1000, 1000), ...meta)).metadata;
  assert.deepEqual(inFile(keyed(['a.text', 'b.int8', 'c.int16', 'd.big', 'e.signed'], [
    item(1, u32(1), u32(0), str('hello')), item(2, u32(0x16), u32(0), [5]), item(3, u32(0x15), u32(0), [1, 2]),
    item(4, u32(0x16), u32(0), [1, 2, 3, 4, 5, 6, 7, 8]), item(5, u32(0x15), u32(0), [0, 0, 0, 0, 0, 0, 1, 0]),
  ])), { 'a.text': 'hello', 'b.int8': '5', 'c.int16': '258', 'd.big': String(((((1 * 256 + 2) * 256 + 3) * 256 + 4) * 256 + 5) * 256 + 6), 'e.signed': '0' });
  // items that point past the table, items of other data types, and items without data are skipped
  assert.deepEqual(inFile(keyed(['k'], [item(2, u32(1), u32(0), str('no')), item(1, u32(2), u32(0), str('type 2')), box(String.fromCharCode(0, 0, 0, 1), box('free', [1])), item(0, u32(1), u32(0), str('zero'))])), {});
  assert.deepEqual(inFile(keyed(['k'], [item(1, u32(1), u32(0), str('v'))]), keyed(['k2'], [item(1, u32(1), u32(0), str('w'))])), { k: 'v', k2: 'w' });
  assert.deepEqual(inFile(keyed(['k'], [item(1, u32(1), u32(0), str('first'))]), keyed(['k'], [item(1, u32(1), u32(0), str('second'))])), { k: 'second' });
  // a meta without keys or without ilst gives nothing
  assert.deepEqual(inFile(box('meta', box('ilst', item(1, u32(1), u32(0), str('v'))))), {});
  assert.deepEqual(inFile(box('meta', full('keys', 0, 0, u32(1), u32(9), str('mdta'), str('k')))), {});
  // a key entry smaller than eight bytes, or larger than the table, ends the list
  const badKeys = box('meta', full('keys', 0, 0, u32(3), u32(9), str('mdta'), str('a'), u32(4), str('mdtb'), u32(9), str('mdta'), str('c')), box('ilst', item(1, u32(1), u32(0), str('x')), item(2, u32(1), u32(0), str('y')), item(3, u32(1), u32(0), str('z'))));
  assert.deepEqual(inFile(badKeys), { a: 'x' });
  const overKeys = box('meta', full('keys', 0, 0, u32(2), u32(9), str('mdta'), str('a'), u32(500), str('mdta'), str('b')), box('ilst', item(1, u32(1), u32(0), str('x')), item(2, u32(1), u32(0), str('y'))));
  assert.deepEqual(inFile(overKeys), { a: 'x' });
  // the key count is honoured even when more entries follow
  const manyKeys = box('meta', full('keys', 0, 0, u32(1), u32(9), str('mdta'), str('a'), u32(9), str('mdta'), str('b')), box('ilst', item(1, u32(1), u32(0), str('x')), item(2, u32(1), u32(0), str('y'))));
  assert.deepEqual(inFile(manyKeys), { a: 'x' });
  // the ilst index is one-based
  assert.deepEqual(inFile(keyed(['first', 'second'], [item(2, u32(1), u32(0), str('two'))])), { second: 'two' });
  // a top-level meta counts too
  const top = probe(cat(ftyp('qt  ', ['qt  ']), keyed(['t'], [item(1, u32(1), u32(0), str('top'))]), box('moov', mvhd(1000, 1000)), box('mdat', [0])));
  assert.deepEqual(top.metadata, { t: 'top' });
  assert.equal(probe(file(mvhd(1000, 1000), keyed(['com.apple.quicktime.content.identifier'], [item(1, u32(1), u32(0), str('ID-1'))]))).contentIdentifier, 'ID-1');
  assert.equal(probe(file(mvhd(1000, 1000))).contentIdentifier, undefined);
  assert.deepEqual(probe(file(mvhd(1000, 1000))).metadata, {});
});

// ------------------------------------------------------------ HEIF in depth

const infeV = (v: 2 | 3, id: number, type: string) => v === 2 ? full('infe', 2, 0, u16(id), u16(0), str(type), [0]) : full('infe', 3, 0, u32(id), u16(0), str(type), [0]);
const infe0 = () => full('infe', 0, 0, u16(9), u16(0), str('name'), [0]);
const ispeB = (w: number, h: number) => full('ispe', 0, 0, u32(w), u32(h));
const heifFile = (opts: { pitm?: Uint8Array; iinf: Uint8Array; ipco: Uint8Array[]; ipma?: Uint8Array | undefined }) => cat(ftyp('heic', ['heic', 'mif1']),
  full('meta', 0, 0, full('hdlr', 0, 0, u32(0), str('pict'), new Array(12).fill(0), [0]), ...(opts.pitm ? [opts.pitm] : []), opts.iinf, box('iprp', box('ipco', ...opts.ipco), ...(opts.ipma ? [opts.ipma] : []))), box('mdat', [0]));
const itemsOf = (p: ReturnType<typeof probe>) => p.items.map((i) => ({ id: i.id, type: i.type, primary: i.primary, w: i.width, h: i.height, rot: i.rotation }));

test('HEIF: version 1 primary item, item info version 3, association version 1 with 15-bit indexes, all four irot values', () => {
  const p = probe(heifFile({
    pitm: full('pitm', 1, 0, u32(70000)),
    iinf: full('iinf', 1, 0, u32(3), infeV(3, 70000, 'av01'), infeV(3, 5, 'grid'), infeV(3, 6, 'Exif')),
    ipco: [ispeB(100, 50), box('irot', [0]), box('irot', [2]), box('irot', [3]), ispeB(7, 8)],
    ipma: full('ipma', 1, 1, u32(2), u32(70000), [2], u16(0x8001), u16(3), u32(5), [2], u16(5), u16(4)),
  }));
  assert.deepEqual(itemsOf(p), [
    { id: 5, type: 'grid', primary: false, w: 7, h: 8, rot: 270 },
    { id: 6, type: 'Exif', primary: false, w: undefined, h: undefined, rot: 0 },
    { id: 70000, type: 'av01', primary: true, w: 100, h: 50, rot: 180 },
  ]);
});

test('HEIF: association version 0 with 7-bit indexes (the top bit is the essential flag), irot uses only two bits, ids sort', () => {
  const p = probe(heifFile({
    pitm: full('pitm', 0, 0, u16(2)),
    iinf: full('iinf', 0, 0, u16(3), infeV(2, 3, 'hvc1'), infeV(2, 1, 'hvc1'), infeV(2, 2, 'hvc1'), infe0()),
    ipco: [ispeB(10, 20), box('irot', [0xfd]), ispeB(30, 40)],
    ipma: full('ipma', 0, 0, u32(3), u16(1), [2, 1, 0x81], u16(2), [2, 2, 3], u16(3), [0]),
  }));
  // id 1: property 1 (ispe 10x20) with the essential bit; id 2: irot 0xfd -> low two bits 1 -> 90, then ispe 30x40; id 3: no properties (index 0 means none)
  assert.deepEqual(itemsOf(p), [
    { id: 1, type: 'hvc1', primary: false, w: 10, h: 20, rot: 0 },
    { id: 2, type: 'hvc1', primary: true, w: 30, h: 40, rot: 90 },
    { id: 3, type: 'hvc1', primary: false, w: undefined, h: undefined, rot: 0 },
  ]);
  assert.equal(p.checks.find((c) => c.name === 'primary-item')!.message, 'a primary item is declared');
  assert.equal(p.checks.find((c) => c.name === 'primary-item')!.ok, true);
});

test('HEIF: an image with no primary item says so, an iinf entry of version below 2 is skipped, and a property index past the table is ignored', () => {
  const p = probe(heifFile({
    iinf: full('iinf', 0, 0, u16(2), infe0(), infeV(2, 4, 'hvc1')),
    ipco: [ispeB(10, 20)],
    ipma: full('ipma', 0, 0, u32(1), u16(4), [2, 1, 9]),
  }));
  assert.deepEqual(itemsOf(p), [{ id: 4, type: 'hvc1', primary: false, w: 10, h: 20, rot: 0 }]);
  const c = p.checks.find((x) => x.name === 'primary-item')!;
  assert.deepEqual([c.ok, c.message], [false, 'no primary item']);
  assert.equal(p.kind, 'image');
  assert.equal(p.checks.find((x) => x.name === 'moov'), undefined);
  assert.equal(p.checks.find((x) => x.name === 'tracks'), undefined);
  // no ipma at all: items with no properties
  const q = probe(heifFile({ pitm: full('pitm', 0, 0, u16(4)), iinf: full('iinf', 0, 0, u16(1), infeV(2, 4, 'hvc1')), ipco: [ispeB(1, 2)] }));
  assert.deepEqual(itemsOf(q), [{ id: 4, type: 'hvc1', primary: true, w: undefined, h: undefined, rot: 0 }]);
  // the association table stops at the box end even if the count says more
  const r = probe(heifFile({ iinf: full('iinf', 0, 0, u16(1), infeV(2, 4, 'hvc1')), ipco: [ispeB(1, 2)], ipma: full('ipma', 0, 0, u32(50), u16(4), [1, 1]) }));
  assert.deepEqual(itemsOf(r), [{ id: 4, type: 'hvc1', primary: false, w: 1, h: 2, rot: 0 }]);
  // a meta box without iinf is not an image
  assert.equal(probe(cat(ftyp('heic', ['heic']), full('meta', 0, 0, full('pitm', 0, 0, u16(1))), box('mdat', [0]))).kind, 'unknown');
  // ipco carrying a plain ispe at index 1 and irot at index 2, the association lists both for one item
  const both = probe(heifFile({ pitm: full('pitm', 0, 0, u16(1)), iinf: full('iinf', 0, 0, u16(1), infeV(2, 1, 'hvc1')), ipco: [ispeB(640, 480), box('irot', [1])], ipma: full('ipma', 0, 0, u32(1), u16(1), [2, 1, 2]) }));
  assert.deepEqual(itemsOf(both), [{ id: 1, type: 'hvc1', primary: true, w: 640, h: 480, rot: 90 }]);
});

test('kind: video beats audio, audio beats unknown, and a file with only a text track is unknown', () => {
  const t = (h: string, id = 1) => trak(tkhd(id, 1000, 0, 0), mdhd(1000, 1000), h, box('stbl', stsd()));
  assert.equal(probe(file(mvhd(1000, 1000), t('soun', 1), t('vide', 2))).kind, 'video');
  assert.equal(probe(file(mvhd(1000, 1000), t('text', 1), t('soun', 2))).kind, 'audio');
  assert.equal(probe(file(mvhd(1000, 1000), t('text', 1))).kind, 'unknown');
  assert.equal(probe(file(mvhd(1000, 1000))).kind, 'unknown');
  assert.deepEqual(probe(movie()).topLevel, ['ftyp', 'moov', 'mdat']);
});

// ------------------------------------------------------------ pairs and motion photos in depth

test('a live photo pair needs a video and equal identifiers, whatever the case', () => {
  const withId = (id: string | undefined, handler = 'vide') => probe(cat(ftyp('qt  ', ['qt  ']), box('moov', mvhd(1000, 1000), trak(tkhd(1, 1000, 0, 0), mdhd(1000, 1000), handler, box('stbl', stsd())), ...(id ? [mdtaMeta([['com.apple.quicktime.content.identifier', id]])] : [])), box('mdat', [0])));
  assert.equal(isLivePhotoPair(withId('AbC'), 'aBc'), true);
  assert.equal(isLivePhotoPair(withId('AbC'), 'abd'), false);
  assert.equal(isLivePhotoPair(withId(undefined), 'abc'), false);
  assert.equal(isLivePhotoPair(withId('abc'), undefined), false);
  assert.equal(isLivePhotoPair(withId('abc', 'soun'), 'abc'), false);
  assert.equal(isLivePhotoPair(withId(undefined), undefined), false);
});

test('motion photos: XMP forms, attribute and element syntax, both orders, the offset rules, the scan, and what is refused', () => {
  const mp4 = smallMp4();
  const el = jpegWith(`<GCamera:MicroVideo>1</GCamera:MicroVideo><GCamera:MicroVideoOffset>${mp4.length}</GCamera:MicroVideoOffset>`, mp4);
  assert.deepEqual(findMotionPhoto(el), { offset: el.length - mp4.length, length: mp4.length, source: 'xmp-microvideo' });
  const spaced = jpegWith(`<x GCamera:MicroVideo = "1" GCamera:MicroVideoOffset = "${mp4.length}"/>`, mp4);
  assert.equal(findMotionPhoto(spaced)!.source, 'xmp-microvideo');
  // the flag must be 1, and the offset must be positive
  const notFlag = jpegWith(`<x GCamera:MicroVideo="0" GCamera:MicroVideoOffset="${mp4.length}"/>`, mp4);
  assert.equal(findMotionPhoto(notFlag)!.source, 'scan');
  const zero = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="0"/>`, mp4);
  assert.equal(findMotionPhoto(zero)!.source, 'scan');
  const noOffsetAttr = jpegWith(`<x GCamera:MicroVideo="1"/>`, mp4);
  assert.equal(findMotionPhoto(noOffsetAttr)!.source, 'scan');
  // Item:Length before Item:Semantic works as well
  const rev = jpegWith(`<rdf:li Item:Length="${mp4.length}" Item:Mime="video/mp4" Item:Semantic="MotionPhoto"/>`, mp4);
  assert.deepEqual(findMotionPhoto(rev), { offset: rev.length - mp4.length, length: mp4.length, source: 'xmp-container' });
  const spacedItem = jpegWith(`<rdf:li Item:Semantic = "MotionPhoto" Item:Length = "${mp4.length}"/>`, mp4);
  assert.equal(findMotionPhoto(spacedItem)!.source, 'xmp-container');
  // another semantic, a zero length, a tag boundary between the two attributes, and a length with no ftyp behind it
  assert.equal(findMotionPhoto(jpegWith(`<rdf:li Item:Semantic="Primary" Item:Length="${mp4.length}"/>`, mp4))!.source, 'scan');
  assert.equal(findMotionPhoto(jpegWith(`<rdf:li Item:Semantic="MotionPhoto" Item:Length="0"/>`, mp4))!.source, 'scan');
  assert.equal(findMotionPhoto(jpegWith(`<rdf:li Item:Semantic="MotionPhoto"/><rdf:li Item:Length="${mp4.length}"/>`, mp4))!.source, 'scan');
  assert.equal(findMotionPhoto(jpegWith(`<rdf:li Item:Semantic="MotionPhoto" Item:Length="${mp4.length + 1}"/>`, mp4))!.source, 'scan');
  // the first usable one wins: micro-video before the container directory
  const bothForms = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.length}"/><rdf:li Item:Semantic="MotionPhoto" Item:Length="${mp4.length}"/>`, mp4);
  assert.equal(findMotionPhoto(bothForms)!.source, 'xmp-microvideo');
  // the scan: needs a known brand, a size of 16 to 256, and to start past the first 100 bytes
  const brandOnly = (brand: string, size = 24) => jpegWith('<x/>', cat(u32(size), str('ftyp'), str(brand), new Array(Math.max(0, size - 12)).fill(0), box('mdat', [1])));
  for (const b of ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'qt  ', '3gp4', 'dash', 'MSNV']) assert.equal(findMotionPhoto(brandOnly(b))!.source, 'scan', b);
  for (const b of ['heic', 'xxxx', 'ISOM', 'isox']) assert.equal(findMotionPhoto(brandOnly(b)), undefined, b);
  assert.equal(findMotionPhoto(brandOnly('isom', 16))!.source, 'scan');
  assert.equal(findMotionPhoto(brandOnly('isom', 256))!.source, 'scan');
  assert.equal(findMotionPhoto(brandOnly('isom', 15)), undefined);
  assert.equal(findMotionPhoto(brandOnly('isom', 257)), undefined);
  const early = cat([0xff, 0xd8], new Array(90).fill(0x11), cat(u32(24), str('ftypisom'), new Array(12).fill(0)));
  assert.equal(findMotionPhoto(early), undefined);
  const at100 = cat([0xff, 0xd8], new Array(98).fill(0x11), cat(u32(24), str('ftypisom'), new Array(12).fill(0)));
  assert.deepEqual(findMotionPhoto(at100), { offset: 100, length: at100.length - 100, source: 'scan' });
  const at99 = cat([0xff, 0xd8], new Array(97).fill(0x11), cat(u32(24), str('ftypisom'), new Array(12).fill(0)));
  assert.equal(findMotionPhoto(at99), undefined);
  // a four-byte "JPEG" is refused when the markers are wrong, accepted when they are right
  assert.equal(findMotionPhoto(new Uint8Array([0xff, 0xd8, 0, 0])), undefined);
  assert.throws(() => findMotionPhoto(new Uint8Array([0xff, 0xd8, 0])), /not a JPEG/);
  assert.throws(() => findMotionPhoto(new Uint8Array([0xff, 0xd9, 0, 0])), /not a JPEG/);
  assert.throws(() => findMotionPhoto(new Uint8Array([0xfe, 0xd8, 0, 0])), /not a JPEG/);
  // the declared offset must really point at an ftyp with a known brand and room for twelve bytes
  const j = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.length}"/>`, mp4);
  assert.equal(findMotionPhoto(j.subarray(0, j.length))!.offset, j.length - mp4.length);
  const heicBrand = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="24"/>`, cat(u32(24), str('ftypheic'), new Array(12).fill(0)));
  assert.equal(findMotionPhoto(heicBrand), undefined);
  const hugeOffset = jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="99999999999"/>`, mp4);
  assert.equal(findMotionPhoto(hugeOffset)!.source, 'scan');
  const tinyMp4 = cat(u32(12), str('ftypisom'));
  assert.equal(findMotionPhoto(jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="12"/>`, tinyMp4))!.source, 'xmp-microvideo');
  assert.equal(findMotionPhoto(jpegWith(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="11"/>`, tinyMp4)), undefined);
  // only the first 256 KiB of XMP are searched
  const late = cat([0xff, 0xd8], new Array(262_200).fill(0x11), new TextEncoder().encode(`<x GCamera:MicroVideo="1" GCamera:MicroVideoOffset="${mp4.length}"/>`), [0xff, 0xd9], mp4);
  assert.equal(findMotionPhoto(late)!.source, 'scan');
});

// ------------------------------------------------------------ depth limits reach every kind of container

test('the depth limit applies below meta, iinf, stsd and sample entries, not only below plain containers', () => {
  const tooDeep = (d: Uint8Array, maxDepth: number) => assert.throws(() => parseBoxes(d, 0, undefined, { maxDepth, maxBoxes: 1000 }), /nested deeper/);
  const fine = (d: Uint8Array, maxDepth: number) => assert.doesNotThrow(() => parseBoxes(d, 0, undefined, { maxDepth, maxBoxes: 1000 }));
  const hd = full('hdlr', 0, 0, u32(0), str('mdta'), new Array(12).fill(0), [0]);
  const viaMeta = box('moov', box('udta', box('meta', hd)));
  fine(viaMeta, 3);
  tooDeep(viaMeta, 2);
  const viaIinf = box('moov', box('udta', full('iinf', 0, 0, u16(1), full('infe', 2, 0, u16(1), u16(0), str('hvc1'), [0]))));
  fine(viaIinf, 3);
  tooDeep(viaIinf, 2);
  const viaStsd = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsd(visualEntry('avc1', 64, 48))))))); // the entries sit seven deep
  fine(viaStsd, 6);
  tooDeep(viaStsd, 5);
  const viaEntryChild = box('moov', box('trak', box('mdia', box('minf', box('stbl', stsd(visualEntry('avc1', 64, 48, avcC(1, 2, 3)))))))); // avcC at depth eight
  fine(viaEntryChild, 7);
  tooDeep(viaEntryChild, 6);
  const viaIlst = box('moov', box('udta', box('ilst', box('trkn', box('data', [1, 2, 3, 4, 5, 6, 7, 8])))));
  fine(viaIlst, 4);
  tooDeep(viaIlst, 3);
});

test('an unknown sample entry never gets children, a cut uuid box never has any, and a meta atom must fit', () => {
  const stsdOf = (entry: Uint8Array) => parseBoxes(stsd(entry))[0]!.children[0]!;
  assert.deepEqual(stsdOf(box('tx3g', new Array(40).fill(0), box('free', [1, 2, 3, 4]))).children, []);
  assert.deepEqual(stsdOf(box('mett', new Array(40).fill(7), box('free', []))).children, []);
  const cutUuid = parseBoxes(cat(u32(1), str('uuid'), be(40, 8), [1, 2, 3]))[0]!;
  assert.deepEqual([cutUuid.type, cutUuid.truncated, cutUuid.children, cutUuid.headerSize, cutUuid.size], ['uuid', true, [], 16, 19]);
  const cutUuid2 = parseBoxes(cat(u32(40), str('uuid'), [1, 2, 3]))[0]!;
  assert.deepEqual([cutUuid2.truncated, cutUuid2.children], [true, []]);
  const exact = parseBoxes(box('meta', cat(u32(12), str('hdlr'), [0, 0, 0, 0])))[0]!;
  assert.deepEqual(exact.children.map((c) => c.type), ['hdlr']);
});

test('track matrix: the low bytes of each fixed-point entry count, so a slight tilt is not a quarter turn', () => {
  const rot = (a: number, b: number) => {
    const mat = [...u32(a >>> 0), ...u32(b >>> 0), ...fixed(0), ...u32((-b) >>> 0), ...u32(a >>> 0), ...fixed(0), ...u32(0), ...u32(0), ...u32(0x40000000)];
    const moov = box('moov', mvhd(1000, 1000), trak(full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(1000), new Array(8).fill(0), u16(0), u16(0), u16(0), u16(0), mat, fixed(64), fixed(48)), mdhd(1000, 1000), 'vide', box('stbl', stsd())));
    return probe(cat(ftyp('qt  ', ['qt  ']), moov, box('mdat', [0]))).tracks[0]!.rotation;
  };
  assert.equal(rot(0x00010000, 0x00000000), 0);
  assert.equal(rot(0x00000000, 0x00010000), 90);
  // a = 0.0003, b = 1.0 is 90; a = 1.0, b = 0.0003 is 0; the low two bytes decide the sign when the high two are zero
  assert.equal(rot(0x00000100, 0x00000001), 0); // a = 1/256, b = 1/65536: nearly flat, but a > b so 0
  assert.equal(rot(0x00000001, 0x00000100), 90); // a tiny, b larger: 90
  assert.equal(rot(0x0000ffff, 0x00000001), 0);
  assert.equal(rot(0x00000001, 0x0000ffff), 90);
  assert.equal(rot(0x00008000, 0xffff8000), 0); // b = -0.5, a = 0.5: -45 degrees rounds to 0
  assert.equal(rot(0xffff8000, 0x00008000), 90 + 90); // a = -0.5, b = 0.5: 135 degrees rounds to 180
  assert.equal(rot(0xffffff00, 0x00000001), 180); // a = -1/256 (low bytes only), b tiny positive
  assert.equal(rot(0xffffff00, 0xffffffff), 180);
});
