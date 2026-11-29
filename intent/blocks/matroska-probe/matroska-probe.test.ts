import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MatroskaError, codecName, defaultTracks, describe, encode, flatChapters, language2, probe, sizeBytes, writeMatroska } from './index.ts';
import type { WriteSpec } from './index.ts';

const AVCC = Buffer.from([1, 100, 0, 41, 0xff, 0xe1, 0, 0]);
const HVCC = Buffer.from([1, 0x02, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0, 0]);

const base = (o: Partial<WriteSpec> = {}): WriteSpec => ({
  durationSec: 5400.5, title: 'A Film',
  tracks: [
    { number: 1, kind: 'video', codecId: 'V_MPEG4/ISO/AVC', width: 1920, height: 1080, fps: 23.976, codecPrivate: AVCC, language: 'und' },
    { number: 2, kind: 'audio', codecId: 'A_EAC3', language: 'eng', name: 'English 5.1', channels: 6, sampleRate: 48000 },
    { number: 3, kind: 'audio', codecId: 'A_AAC', language: 'fre', default: false, channels: 2, sampleRate: 44100 },
    { number: 4, kind: 'audio', codecId: 'A_AAC', language: 'eng', default: false, commentary: true, channels: 2 },
    { number: 5, kind: 'subtitle', codecId: 'S_TEXT/UTF8', language: 'eng', default: false },
    { number: 6, kind: 'subtitle', codecId: 'S_HDMV/PGS', language: 'fre', default: false, forced: true },
    { number: 7, kind: 'subtitle', codecId: 'S_TEXT/ASS', language: 'eng', default: false, hearingImpaired: true, bcp47: 'en-GB' },
  ],
  ...o,
});

test('EBML header, info and the duration in seconds', () => {
  const p = probe(writeMatroska(base()));
  assert.deepEqual([p.docType, p.isWebm, p.docTypeVersion], ['matroska', false, 4]);
  assert.equal(p.info.title, 'A Film');
  assert.equal(p.info.timecodeScale, 1_000_000);
  assert.equal(p.info.muxingApp, 'twin-mux');
  assert.equal(p.durationSec, 5400.5);
  assert.equal(p.durationEstimated, false);
  assert.deepEqual(p.warnings, []);
  const scaled = probe(writeMatroska(base({ timecodeScale: 100_000, durationSec: 90 })));
  assert.equal(scaled.info.timecodeScale, 100_000);
  assert.equal(scaled.durationSec, 90);
  assert.equal(probe(writeMatroska(base({ docType: 'webm' }))).isWebm, true);
});

test('tracks: kinds, codecs, languages, flags, sizes, rates, layouts', () => {
  const p = probe(writeMatroska(base()));
  assert.deepEqual(p.tracks.map((t) => [t.number, t.kind, t.codec]), [[1, 'video', 'h264'], [2, 'audio', 'eac3'], [3, 'audio', 'aac'], [4, 'audio', 'aac'], [5, 'subtitle', 'srt'], [6, 'subtitle', 'pgs'], [7, 'subtitle', 'ass']]);
  const v = p.tracks[0]!;
  assert.deepEqual([v.width, v.height, v.fps, v.profile, v.level, v.hdr, v.language], [1920, 1080, 23.976, 'high', '4.1', 'sdr', 'und']);
  const a = p.tracks[1]!;
  assert.deepEqual([a.channels, a.layout, a.sampleRate, a.name, a.default, a.language], [6, '5.1', 48000, 'English 5.1', true, 'eng']);
  assert.equal(p.tracks[2]!.default, false);
  assert.equal(p.tracks[3]!.commentary, true);
  assert.deepEqual(p.tracks.slice(4).map((t) => t.subtitleKind), ['text', 'bitmap', 'text']);
  assert.equal(p.tracks[5]!.forced, true);
  assert.equal(p.tracks[6]!.hearingImpaired, true);
  assert.equal(p.tracks[6]!.bcp47, 'en-GB');
  assert.equal(p.tracks[0]!.uid, '5001');
});

test('a track with no language says "eng", as the format does', () => {
  const p = probe(writeMatroska({ tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS' }] }));
  assert.equal(p.tracks[0]!.language, 'eng');
  assert.equal(p.tracks[0]!.layout, 'stereo');
});

test('HDR verdicts: PQ, HLG, Dolby Vision, plain', () => {
  const hdr = (extra: object) => probe(writeMatroska({ tracks: [{ number: 1, kind: 'video', codecId: 'V_MPEGH/ISO/HEVC', width: 3840, height: 2160, codecPrivate: HVCC, ...extra }] })).tracks[0]!;
  assert.equal(hdr({ transfer: 16 }).hdr, 'hdr10');
  assert.equal(hdr({ transfer: 18 }).hdr, 'hlg');
  assert.equal(hdr({ transfer: 16, dolbyVision: true }).hdr, 'dolby-vision');
  assert.equal(hdr({ transfer: 1 }).hdr, 'sdr');
  assert.equal(hdr({}).hdr, 'sdr');
  assert.deepEqual([hdr({}).profile, hdr({}).level], ['main10', 'main 4']);
  assert.equal(hdr({ transfer: 16 }).colour?.bitsPerChannel, 10);
  assert.equal(hdr({ transfer: 16 }).colour?.transfer, 16);
});

test('chapters: nested, languages, hidden, ends, sorted flat list', () => {
  const p = probe(writeMatroska(base({
    chapters: [
      { startMs: 0, titles: [{ text: 'Opening', language: 'eng' }, { text: 'Ouverture', language: 'fre' }], children: [{ startMs: 30_000, titles: [{ text: 'Credits' }] }] },
      { startMs: 600_000, endMs: 1_200_000, titles: [{ text: 'Act 1' }] },
      { startMs: 700_000, titles: [{ text: 'Secret' }], hidden: true },
      { startMs: 3_600_000, titles: [{ text: 'Act 2 – Fin' }] },
    ],
  })));
  assert.equal(p.editions.length, 1);
  assert.equal(p.editions[0]!.default, true);
  assert.deepEqual(p.editions[0]!.chapters[0]!.titles, [{ text: 'Opening', language: 'eng' }, { text: 'Ouverture', language: 'fre' }]);
  const flat = flatChapters(p);
  assert.deepEqual(flat.map((c) => [c.startMs, c.endMs, c.title, c.depth]), [[0, 30_000, 'Opening', 0], [30_000, 600_000, 'Credits', 1], [600_000, 1_200_000, 'Act 1', 0], [3_600_000, 5_400_500, 'Act 2 – Fin', 0]]);
  assert.equal(flatChapters(p, { language: 'fr' })[0]!.title, 'Ouverture');
  assert.equal(flatChapters(p, { language: 'de' })[0]!.title, 'Opening');
  assert.deepEqual(flatChapters(probe(writeMatroska(base()))), []);
});

test('tags and attachments', () => {
  const p = probe(writeMatroska(base({
    tags: [{ name: 'TITLE', value: 'A Film' }, { name: 'DIRECTOR', value: 'Someone' }],
    attachments: [{ name: 'cover.jpg', mediaType: 'image/jpeg', data: Buffer.alloc(1234), description: 'front' }, { name: 'Arial.ttf', mediaType: 'application/x-truetype-font', data: Buffer.alloc(10) }, { name: 'notes.txt', mediaType: 'text/plain', data: Buffer.from('x') }],
  })));
  assert.deepEqual(p.tags.map((t) => [t.name, t.value, t.targetType]), [['TITLE', 'A Film', 50], ['DIRECTOR', 'Someone', 50]]);
  assert.deepEqual(p.attachments.map((a) => [a.name, a.size, a.cover, a.font]), [['cover.jpg', 1234, true, false], ['Arial.ttf', 10, false, true], ['notes.txt', 1, false, false]]);
  assert.equal(p.attachments[0]!.description, 'front');
});

test('the seek head positions point at the elements', () => {
  const buf = writeMatroska(base({ chapters: [{ startMs: 0, titles: [{ text: 'x' }] }] }));
  const p = probe(buf);
  assert.equal(buf.readUInt32BE(p.seek.Tracks!), 0x1654ae6b);
  assert.equal(buf.readUInt32BE(p.seek.Info!), 0x1549a966);
  assert.equal(buf.readUInt32BE(p.seek.Chapters!), 0x1043a770);
  assert.equal(p.seek.Cluster, p.firstCluster);
  assert.equal(buf.readUInt32BE(p.firstCluster!), 0x1f43b675);
});

test('parts after the clusters: a short read says what is missing, a full read has it', () => {
  const full = writeMatroska(base({ trailing: true, chapters: [{ startMs: 0, titles: [{ text: 'One' }] }], tags: [{ name: 'A', value: 'b' }] }));
  const whole = probe(full);
  assert.deepEqual([whole.missing, whole.editions.length, whole.tags.length, whole.needBytes], [[], 1, 1, undefined]);
  const head = full.subarray(0, whole.firstCluster! + 20);
  const part = probe(head, { fileSize: full.length });
  assert.deepEqual(part.missing, ['Chapters', 'Tags']);
  assert.equal(part.editions.length, 0);
  assert.equal(part.tracks.length, 7);
  assert.ok(part.needBytes! > head.length);
  assert.ok(part.needBytes! <= full.length);
  assert.equal(probe(full.subarray(0, part.needBytes!)).editions.length, 1);
});

test('unknown-size segments (live muxes) read to the end of the buffer', () => {
  const p = probe(writeMatroska(base({ unknownSizeSegment: true })));
  assert.equal(p.tracks.length, 7);
  assert.equal(p.durationSec, 5400.5);
});

test('without a duration field, the last cluster gives an estimate', () => {
  const p = probe(writeMatroska({ tracks: base().tracks, clusters: [0, 5000, 10_000, 62_000] }));
  assert.equal(p.durationSec, 62);
  assert.equal(p.durationEstimated, true);
  assert.equal(probe(writeMatroska({ tracks: base().tracks })).durationSec, undefined);
});

test('content compression is reported; a track without a number is skipped with a warning', () => {
  const p = probe(writeMatroska({ tracks: [{ number: 1, kind: 'video', codecId: 'V_VP9', width: 640, height: 360, compressed: true }] }));
  assert.deepEqual([p.tracks[0]!.compressed, p.tracks[0]!.encrypted, p.tracks[0]!.codec], [true, false, 'vp9']);
  const noNum = Buffer.concat([encode({ id: 0x1a45dfa3, children: [{ id: 0x4282, data: Buffer.from('matroska') }] }), Buffer.from([0x18, 0x53, 0x80, 0x67]), sizeBytes(30, 4), encode({ id: 0x1654ae6b, children: [{ id: 0xae, children: [{ id: 0x86, data: Buffer.from('V_AV1') }] }] })]);
  const q = probe(noNum);
  assert.equal(q.tracks.length, 0);
  assert.match(q.warnings.join(), /no number/);
});

test('refusals: not EBML, wrong document type, no segment, empty', () => {
  assert.throws(() => probe(Buffer.from('RIFF....AVI ')), MatroskaError);
  assert.throws(() => probe(Buffer.alloc(0)), MatroskaError);
  assert.throws(() => probe(Buffer.alloc(100)), MatroskaError);
  assert.throws(() => probe(writeMatroska(base()).subarray(0, 30)), /no segment/);
  const odd = encode({ id: 0x1a45dfa3, children: [{ id: 0x4282, data: Buffer.from('video/mp4') }] });
  assert.throws(() => probe(odd), /not matroska or webm/);
});

test('limits: element count and nesting depth stop a hostile file', () => {
  const buf = writeMatroska(base({ chapters: Array.from({ length: 50 }, (_, i) => ({ startMs: i * 1000, titles: [{ text: `c${i}` }] })) }));
  assert.throws(() => probe(buf, { maxElements: 100 }), /more than 100 elements/);
  type N = Parameters<typeof encode>[0];
  let nest: N = { id: 0xb6, children: [{ id: 0x91, data: Buffer.from([0]) }] };
  for (let i = 0; i < 40; i++) nest = { id: 0xb6, children: [nest] };
  const chapters = encode({ id: 0x1043a770, children: [{ id: 0x45b9, children: [nest] }] });
  const seg = Buffer.concat([Buffer.from([0x18, 0x53, 0x80, 0x67]), sizeBytes(chapters.length, 4), chapters]);
  const ebml = encode({ id: 0x1a45dfa3, children: [{ id: 0x4282, data: Buffer.from('matroska') }] });
  const p = probe(Buffer.concat([ebml, seg]));
  assert.match(p.warnings.join(), /nested too deeply/);
});

test('damaged files never crash the reader: 600 random corruptions', () => {
  const good = writeMatroska(base({ chapters: [{ startMs: 0, titles: [{ text: 'a' }], children: [{ startMs: 5, titles: [{ text: 'b' }] }] }], tags: [{ name: 'A', value: 'b' }], attachments: [{ name: 'c.jpg', mediaType: 'image/jpeg', data: Buffer.alloc(50) }], trailing: true }));
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed % n;
  };
  let refused = 0;
  const t0 = Date.now();
  for (let i = 0; i < 600; i++) {
    const b = Buffer.from(good);
    for (let k = 0, n = 1 + rnd(8); k < n; k++) b[rnd(b.length)] = rnd(256);
    const cut = rnd(4) === 0 ? b.subarray(0, rnd(b.length)) : b;
    try {
      const p = probe(cut);
      assert.ok(p.tracks.every((t) => Number.isInteger(t.number)));
    } catch (e) {
      assert.ok(e instanceof MatroskaError, String(e));
      refused++;
    }
  }
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(refused < 600);
});

test('vint sizes: every length from 1 to 8 bytes reads back', () => {
  for (const n of [0, 1, 126, 127, 128, 16_382, 16_383, 2 ** 21, 2 ** 28, 2 ** 35]) {
    const b = sizeBytes(n);
    assert.ok(b.length >= 1 && b.length <= 8);
    assert.equal(b[0]! >> (8 - b.length), 1, `${n} marker`);
  }
  const bigSize = encode({ id: 0x7ba9, data: Buffer.from('T') });
  assert.equal(bigSize.length, 4);
  const wide = Buffer.concat([Buffer.from([0x7b, 0xa9, 0x01, 0, 0, 0, 0, 0, 0, 1]), Buffer.from('T')]);
  const file = Buffer.concat([encode({ id: 0x1a45dfa3, children: [{ id: 0x4282, data: Buffer.from('webm') }] }), Buffer.from([0x18, 0x53, 0x80, 0x67]), sizeBytes(2 + 4 + 8 + 1 + 8, 4), Buffer.from([0x15, 0x49, 0xa9, 0x66, 0x01, 0, 0, 0, 0, 0, 0, 0x0b]), wide]);
  assert.equal(probe(file).info.title, 'T');
});

test('DateUTC counts nanoseconds from 2001-01-01', () => {
  const ns = BigInt(Date.UTC(2020, 5, 15, 12, 30) - Date.UTC(2001, 0, 1)) * 1_000_000n;
  const d = Buffer.alloc(8);
  d.writeBigInt64BE(ns);
  const info = encode({ id: 0x1549a966, children: [{ id: 0x4461, data: d }] });
  const file = Buffer.concat([encode({ id: 0x1a45dfa3, children: [{ id: 0x4282, data: Buffer.from('matroska') }] }), Buffer.from([0x18, 0x53, 0x80, 0x67]), sizeBytes(info.length, 4), info]);
  assert.equal(probe(file).info.date, '2020-06-15T12:30:00.000Z');
});

test('choosing tracks: flags, language preference, forced subtitles, commentary skipped', () => {
  const p = probe(writeMatroska(base()));
  const d = defaultTracks(p);
  assert.deepEqual([d.video?.number, d.audio?.number, d.subtitle?.number], [1, 2, undefined]);
  assert.equal(defaultTracks(p, { audioLanguages: ['fr'] }).audio?.number, 3);
  assert.equal(defaultTracks(p, { audioLanguages: ['de', 'fre'] }).audio?.number, 3);
  assert.equal(defaultTracks(p, { subtitleLanguages: ['en'] }).subtitle?.number, 5);
  assert.equal(defaultTracks(p, { subtitleLanguages: ['en-GB'.slice(0, 2)] }).subtitle?.number, 5);
  assert.equal(defaultTracks(p, { audioLanguages: ['fr'] }).subtitle?.number, 6);
});

test('descriptions, codec names and language codes', () => {
  const p = probe(writeMatroska(base()));
  assert.equal(describe(p.tracks[0]!), 'video h264 high@4.1 1920x1080 23.976fps');
  assert.equal(describe(p.tracks[1]!), 'audio eac3 5.1 48000Hz eng (English 5.1) [default]');
  assert.equal(describe(p.tracks[5]!), 'subtitle pgs fre [forced]');
  assert.equal(codecName('A_DTS/LOSSLESS'), 'dts-ma');
  assert.equal(codecName('A_MPEG/L3'), 'mp3');
  assert.equal(codecName('S_TEXT/WEBVTT'), 'vtt');
  assert.equal(codecName('V_UNKNOWN/THING'), 'unknown');
  assert.equal(language2('fre'), 'fr');
  assert.equal(language2('und'), undefined);
});

// ---------------------------------------------------------------- raw-file helpers for the cases the writer cannot make

type Nd = Parameters<typeof encode>[0];
const el = (id: number, data: Buffer | number[] | string): Nd => ({ id, data: Buffer.isBuffer(data) ? data : typeof data === 'string' ? Buffer.from(data) : Buffer.from(data) });
const mst = (id: number, ...children: Nd[]): Nd => ({ id, children });
const num = (id: number, v: number, len = 1): Nd => {
  const b = Buffer.alloc(len);
  let x = BigInt(v);
  for (let i = len - 1; i >= 0; i--) {
    b[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return el(id, b);
};
const f32 = (id: number, v: number): Nd => {
  const b = Buffer.alloc(4);
  b.writeFloatBE(v);
  return el(id, b);
};
const f64 = (id: number, v: number): Nd => {
  const b = Buffer.alloc(8);
  b.writeDoubleBE(v);
  return el(id, b);
};
const EBML = encode(mst(0x1a45dfa3, el(0x4282, 'matroska'), num(0x4287, 4)));
const SEG = [0x18, 0x53, 0x80, 0x67];
/** An EBML header and a segment with exactly these children. */
const seg = (...kids: (Nd | Buffer)[]): Buffer => {
  const body = Buffer.concat(kids.map((k) => (Buffer.isBuffer(k) ? k : encode(k))));
  return Buffer.concat([EBML, Buffer.from(SEG), sizeBytes(body.length, 4), body]);
};
const tracksOf = (...entries: Nd[]) => mst(0x1654ae6b, ...entries.map((e) => (e.id === 0xae ? e : mst(0xae, e))));
const entry = (...kids: Nd[]): Nd => mst(0xae, num(0xd7, 1), ...kids);
const trackOf = (...kids: Nd[]) => probe(seg(tracksOf(entry(...kids)))).tracks[0]!;
const joined = (p: { warnings: readonly string[] }) => p.warnings.filter((w) => !/no Info element/.test(w)).join('|');

test('a track with every flag, name and language read from raw elements', () => {
  const t = trackOf(num(0x83, 1), num(0xb9, 0), num(0x88, 0), num(0x55aa, 1), num(0x55ab, 1), num(0x55af, 1), num(0x55ae, 1), el(0x536e, 'Main\u0000'), el(0x22b59c, 'GER'), el(0x22b59d, 'de-AT'), el(0x86, 'V_VP8'), el(0x258688, 'VP8 video'), num(0x73c5, 0x0102, 2));
  assert.deepEqual(t, { number: 1, kind: 'video', codecId: 'V_VP8', codec: 'vp8', codecName: 'VP8 video', name: 'Main', language: 'ger', bcp47: 'de-AT', uid: '258', enabled: false, default: false, forced: true, hearingImpaired: true, commentary: true, original: true, compressed: false, encrypted: false, hdr: 'sdr' });
  assert.equal(trackOf(el(0x22b59c, '')).language, 'eng');
  assert.equal(trackOf(num(0xb9, 1), num(0x88, 1), num(0x55aa, 0), num(0x55ab, 0), num(0x55af, 0), num(0x55ae, 0)).enabled, true);
  const flags = trackOf(num(0xb9, 1), num(0x88, 1), num(0x55aa, 0), num(0x55ab, 0), num(0x55af, 0), num(0x55ae, 0));
  assert.deepEqual([flags.default, flags.forced, flags.hearingImpaired, flags.commentary, flags.original], [true, false, false, false, false]);
});

test('track kinds: every TrackType number', () => {
  const kinds = [1, 2, 3, 17, 18, 33, 99].map((n) => trackOf(num(0x83, n), el(0x86, 'X_Y')).kind);
  assert.deepEqual(kinds, ['video', 'audio', 'complex', 'subtitle', 'buttons', 'metadata', 'other']);
  assert.equal(trackOf(el(0x86, 'X_Y')).kind, 'other');
});

test('video: size, display size, interlacing, stereo mode, frame rate, colour, bit depth', () => {
  const t = trackOf(num(0x83, 1), el(0x86, 'V_MPEGH/ISO/HEVC'), num(0x23e383, 41_708_333, 4), mst(0xe0, num(0xb0, 1920, 2), num(0xba, 1080, 2), num(0x54b0, 1920, 2), num(0x54ba, 800, 2), num(0x9a, 1), num(0x53b8, 3),
    mst(0x55b0, num(0x55b2, 10), num(0x55b1, 9), num(0x55b9, 1), num(0x55ba, 16), num(0x55bb, 9), num(0x55bc, 1000, 2), num(0x55bd, 400, 2), mst(0x55d0, num(0x55d1, 1)))));
  assert.deepEqual([t.width, t.height, t.displayWidth, t.displayHeight, t.interlaced, t.stereoMode, t.fps, t.hdr], [1920, 1080, 1920, 800, true, 3, 23.976, 'hdr10']);
  assert.deepEqual(t.colour, { mastering: true, bitsPerChannel: 10, matrix: 9, range: 1, transfer: 16, primaries: 9, maxCll: 1000, maxFall: 400 });
  assert.equal(trackOf(num(0x83, 1), mst(0xe0, num(0x9a, 2))).interlaced, false);
  assert.equal(trackOf(num(0x83, 1), mst(0xe0, num(0x9a, 0))).interlaced, undefined);
  assert.equal(trackOf(num(0x83, 1), mst(0xe0, num(0x9a, 3))).interlaced, undefined);
  assert.deepEqual(trackOf(num(0x83, 1), mst(0xe0, mst(0x55b0, num(0x55b2, 8)))).colour, { mastering: false, bitsPerChannel: 8 });
  assert.equal(trackOf(num(0x83, 1), mst(0xe0, num(0xb0, 640, 2))).colour, undefined);
  // frame rate only for video, and not from a zero duration
  assert.equal(trackOf(num(0x83, 2), num(0x23e383, 40_000_000, 4)).fps, undefined);
  assert.equal(trackOf(num(0x83, 1), num(0x23e383, 0)).fps, undefined);
  assert.equal(trackOf(num(0x83, 1), num(0x23e383, 40_000_000, 4)).fps, 25);
  assert.equal(trackOf(num(0x83, 1), num(0x23e383, 33_333_333, 4)).fps, 30);
  // hdr outside video is not judged
  assert.equal(trackOf(num(0x83, 2)).hdr, undefined);
  assert.equal(trackOf(num(0x83, 2)).colour, undefined);
});

test('Dolby Vision is any of the three configuration box types and nothing else', () => {
  const dv = (type: number) => trackOf(num(0x83, 1), mst(0x41e4, num(0x41e7, type, 4), el(0x41a4, 'x'))).hdr;
  assert.equal(dv(0x64766343), 'dolby-vision');
  assert.equal(dv(0x64767643), 'dolby-vision');
  assert.equal(dv(0x64767743), 'dolby-vision');
  assert.equal(dv(0x64767744), 'sdr');
  assert.equal(dv(0x64766342), 'sdr');
  assert.equal(trackOf(num(0x83, 1), mst(0x41e4, el(0x41a4, 'Dolby Vision'))).hdr, 'sdr');
});

test('audio: sampling and output frequency, channels, layouts, bit depth', () => {
  const a = (...k: Nd[]) => trackOf(num(0x83, 2), mst(0xe1, ...k));
  assert.equal(a(f64(0xb5, 44100)).sampleRate, 44100);
  assert.equal(a(f32(0xb5, 22050)).sampleRate, 22050);
  assert.equal(a(f64(0xb5, 44100), f64(0x78b5, 48000)).sampleRate, 48000);
  assert.equal(a(f64(0x78b5, 48000), f64(0xb5, 44100)).sampleRate, 48000);
  assert.equal(a(f64(0xb5, 44100), f64(0xb5, 96000)).sampleRate, 44100);
  assert.equal(a(el(0xb5, [1, 2, 3])).sampleRate, undefined);
  assert.equal(a(f64(0xb5, Number.NaN)).sampleRate, undefined);
  assert.equal(a(f64(0xb5, Number.POSITIVE_INFINITY)).sampleRate, undefined);
  const layouts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map((c) => a(num(0x9f, c)).layout);
  assert.deepEqual(layouts, ['mono', 'stereo', '2.1', '4.0', '5.0', '5.1', '6.1', '7.1', '9ch', '12ch']);
  assert.equal(a(num(0x9f, 0)).layout, undefined);
  assert.equal(a(num(0x6264, 24)).bitDepth, 24);
  assert.equal(a(num(0x6264, 24)).channels, undefined);
  assert.equal(trackOf(num(0x83, 1), num(0x9f, 6)).layout, undefined);
});

test('content encodings: compression and encryption are told apart', () => {
  const enc = (...k: Nd[]) => trackOf(num(0x83, 1), mst(0x6d80, mst(0x6240, ...k)));
  assert.deepEqual([enc(mst(0x5035, num(0x47e1, 5))).encrypted, enc(mst(0x5035, num(0x47e1, 5))).compressed], [true, false]);
  assert.deepEqual([enc(mst(0x5034, num(0x4254, 3))).encrypted, enc(mst(0x5034, num(0x4254, 3))).compressed], [false, true]);
  assert.deepEqual([enc(num(0x5031, 0)).encrypted, enc(num(0x5031, 0)).compressed], [false, false]);
  const nonEncoding = trackOf(num(0x83, 1), mst(0x6d80, mst(0x5035, num(0x47e1, 5))));
  assert.equal(nonEncoding.encrypted, false);
});

test('H.264 and HEVC profiles and levels from the codec private data', () => {
  const v = (codec: string, cp: number[]) => trackOf(num(0x83, 1), el(0x86, codec), el(0x63a2, cp));
  const avc = (p: number, l: number) => { const t = v('V_MPEG4/ISO/AVC', [1, p, 0, l]); return [t.profile, t.level]; };
  assert.deepEqual(avc(66, 30), ['baseline', '3.0']);
  assert.deepEqual(avc(77, 31), ['main', '3.1']);
  assert.deepEqual(avc(88, 40), ['extended', '4.0']);
  assert.deepEqual(avc(100, 41), ['high', '4.1']);
  assert.deepEqual(avc(110, 51), ['high10', '5.1']);
  assert.deepEqual(avc(122, 52), ['high422', '5.2']);
  assert.deepEqual(avc(244, 62), ['high444', '6.2']);
  assert.deepEqual(avc(44, 9), ['cavlc444', '1b']);
  assert.deepEqual(avc(7, 10), ['7', '1.0']);
  assert.deepEqual(v('V_MPEG4/ISO/AVC', [1, 100, 0]).profile, undefined);
  assert.deepEqual(v('V_MPEG4/ISO/AVC', [2, 100, 0, 41]).profile, undefined);
  assert.deepEqual(v('V_VP9', [1, 100, 0, 41]).profile, undefined);
  const hv = (b1: number, lvl: number, len = 13, first = 1) => { const cp = Array.from({ length: 13 }, () => 0); cp[0] = first; cp[1] = b1; cp[12] = lvl; const t = v('V_MPEGH/ISO/HEVC', cp.slice(0, len)); return [t.profile, t.level]; };
  assert.deepEqual(hv(0x01, 93), ['main', 'main 3.1']);
  assert.deepEqual(hv(0x02, 120), ['main10', 'main 4']);
  assert.deepEqual(hv(0x03, 90), ['main-still', 'main 3']);
  assert.deepEqual(hv(0x04, 150), ['rext', 'main 5']);
  assert.deepEqual(hv(0x05, 153), ['5', 'main 5.1']);
  assert.deepEqual(hv(0x22, 186), ['main10', 'high 6.2']);
  assert.deepEqual(hv(0x02, 120, 12), [undefined, undefined]);
  assert.deepEqual(hv(0x02, 120, 13, 2), [undefined, undefined]);
  // not for audio, whatever the codec private says
  assert.equal(trackOf(num(0x83, 2), el(0x86, 'V_MPEG4/ISO/AVC'), el(0x63a2, [1, 100, 0, 41])).profile, undefined);
  // only the first 4096 bytes of codec private are looked at, so a huge one is still fine
  assert.equal(v('V_MPEG4/ISO/AVC', [1, 100, 0, 41, ...Array.from({ length: 5000 }, () => 0)]).profile, 'high');
});

test('codec names for every family and the fallback', () => {
  const table: [string, string][] = [
    ['V_MPEG4/ISO/AVC', 'h264'], ['V_MPEGH/ISO/HEVC', 'hevc'], ['V_AV1', 'av1'], ['V_VP9', 'vp9'], ['V_VP8', 'vp8'], ['V_MPEG2', 'mpeg2'], ['V_MPEG1', 'mpeg1'], ['V_MPEG4/ISO/ASP', 'mpeg4'], ['V_MPEG4/ISO/SP', 'mpeg4'], ['V_MPEG4/ISO/AP', 'mpeg4'], ['V_MS/VFW/FOURCC', 'vfw'], ['V_THEORA', 'theora'], ['V_REAL/RV40', 'real'],
    ['A_AAC', 'aac'], ['A_AAC/MPEG4/LC', 'aac'], ['A_AC3', 'ac3'], ['A_AC3/BSID9', 'ac3'], ['A_EAC3', 'eac3'], ['A_DTS', 'dts'], ['A_DTS/EXPRESS', 'dts-express'], ['A_DTS/LOSSLESS', 'dts-ma'], ['A_TRUEHD', 'truehd'], ['A_FLAC', 'flac'], ['A_OPUS', 'opus'], ['A_VORBIS', 'vorbis'],
    ['A_MPEG/L3', 'mp3'], ['A_MPEG/L2', 'mp2'], ['A_MPEG/L1', 'mp2'], ['A_PCM/INT/LIT', 'pcm'], ['A_ALAC', 'alac'], ['A_MS/ACM', 'acm'], ['A_WAVPACK4', 'wavpack'], ['A_TTA1', 'tta'],
    ['S_TEXT/UTF8', 'srt'], ['S_TEXT/ASCII', 'srt'], ['S_TEXT/ASS', 'ass'], ['S_ASS', 'ass'], ['S_TEXT/SSA', 'ssa'], ['S_SSA', 'ssa'], ['S_TEXT/WEBVTT', 'vtt'], ['S_HDMV/PGS', 'pgs'], ['S_HDMV/TEXTST', 'textst'], ['S_VOBSUB', 'vobsub'], ['S_DVBSUB', 'dvbsub'], ['S_KATE', 'kate'],
  ];
  for (const [id, name] of table) assert.equal(codecName(id), name, id);
  // the patterns are anchored: near misses fall through to the lower-cased id
  assert.equal(codecName('V_MPEG4/ISO/AVCX'), 'mpeg4');
  assert.equal(codecName('XV_AV1'), 'xv_av1');
  assert.equal(codecName('V_AV1X'), 'av1x');
  assert.equal(codecName('A_AACX'), 'aacx');
  assert.equal(codecName('A_EAC3X'), 'eac3x');
  assert.equal(codecName('A_DTSX'), 'dtsx');
  assert.equal(codecName('A_MPEG/L4'), 'mpeg');
  assert.equal(codecName('S_TEXT/UTF8X'), 'text');
  assert.equal(codecName('S_ASSX'), 'assx');
  assert.equal(codecName('XS_ASS'), 'xs_ass');
  assert.equal(codecName('A_Weird/Thing'), 'weird');
  assert.equal(codecName('S_Foo'), 'foo');
  assert.equal(codecName('Plain'), 'plain');
  assert.equal(codecName(''), '');
  assert.equal(codecName('V_REALX'), 'real');
});

test('two-letter language codes for the common three-letter ones', () => {
  const table: Record<string, string> = { eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh', rus: 'ru', por: 'pt', dut: 'nl', nld: 'nl', swe: 'sv', pol: 'pl', ara: 'ar', hin: 'hi', tur: 'tr', nor: 'no', dan: 'da', fin: 'fi', cze: 'cs', ces: 'cs', heb: 'he', gre: 'el', ell: 'el', hun: 'hu', ukr: 'uk', tha: 'th', vie: 'vi' };
  for (const [k, v] of Object.entries(table)) {
    assert.equal(language2(k), v, k);
    assert.equal(language2(k.toUpperCase()), v, k);
  }
  assert.equal(language2('xxx'), undefined);
  assert.equal(language2(''), undefined);
});

test('a track without a number is dropped with a warning; the others are kept', () => {
  const p = probe(seg(mst(0x1654ae6b, mst(0xae, el(0x86, 'V_AV1')), mst(0xae, num(0xd7, 7), el(0x86, 'A_OPUS')), el(0xec, [0, 0]))));
  assert.deepEqual(p.tracks.map((t) => t.number), [7]);
  assert.match(joined(p), /a track has no number/);
});

test('Info: every field, the scale floor, duration forms and the estimate', () => {
  const info = (...k: Nd[]) => probe(seg(mst(0x1549a966, ...k)));
  const p = info(num(0x2ad7b1, 500_000, 3), f32(0x4489, 2000), el(0x7ba9, 'T\u0001itle'), el(0x4d80, 'mux'), el(0x5741, 'wr'), el(0x73a4, [0xde, 0xad, 0xbe, 0xef]));
  assert.deepEqual(p.info, { timecodeScale: 500_000, title: 'Title', muxingApp: 'mux', writingApp: 'wr', segmentUid: 'deadbeef' });
  assert.equal(p.durationSec, 1);
  assert.equal(p.durationEstimated, false);
  assert.equal(info(num(0x2ad7b1, 0)).info.timecodeScale, 1);
  assert.equal(info().info.timecodeScale, 1_000_000);
  assert.equal(info(f64(0x4489, 0)).durationSec, undefined);
  assert.equal(info(f64(0x4489, -5)).durationSec, undefined);
  assert.equal(info(f64(0x4489, 0)).durationEstimated, true);
  assert.equal(info(el(0x4489, [1, 2, 3])).durationSec, undefined);
  assert.equal(info(f64(0x4489, 3000)).durationSec, 3);
  assert.equal(info(f64(0x4489, 3000)).info.segmentUid, undefined);
  // the segment uid is capped at 64 bytes
  assert.equal(info(el(0x73a4, Buffer.alloc(100, 0xab))).info.segmentUid!.length, 128);
  // a string is capped at 4096 bytes and loses control characters and trailing NULs
  assert.equal(info(el(0x7ba9, Buffer.alloc(5000, 0x41))).info.title!.length, 4096);
  assert.equal(info(el(0x7ba9, 'a\u0000\u0000')).info.title, 'a');
  assert.equal(info(el(0x7ba9, 'a\tb\nc')).info.title, 'a\tb\nc');
  assert.equal(info(el(0x7ba9, 'a\u0008\u000b\u000c\u000e\u001fb')).info.title, 'ab');
});

test('a duration that overflows when scaled is no duration', () => {
  const p = probe(seg(mst(0x1549a966, num(0x2ad7b1, 2 ** 52, 7), f64(0x4489, 1e300))));
  assert.equal(p.durationSec, undefined);
  assert.equal(p.durationEstimated, true);
  const q = probe(seg(mst(0x1549a966, num(0x2ad7b1, 2 ** 52, 7), f64(0x4489, 1e300)), { id: 0x1f43b675, children: [num(0xe7, 4000, 2)] }));
  assert.equal(q.durationSec, (4000 * 2 ** 52) / 1e9);
  assert.equal(q.durationEstimated, true);
  const huge = probe(seg(mst(0x1549a966, num(0x2ad7b1, 255, 7), el(0x4489, Buffer.from([0x7f, 0xef, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])))));
  assert.equal(huge.durationSec, undefined);
});

test('DateUTC: only eight bytes count, and dates before 2001 are negative', () => {
  const d = (n: bigint, len = 8) => { const b = Buffer.alloc(8); b.writeBigInt64BE(n); return probe(seg(mst(0x1549a966, el(0x4461, b.subarray(8 - len))))).info.date; };
  assert.equal(d(0n), '2001-01-01T00:00:00.000Z');
  assert.equal(d(-86_400_000_000_000n), '2000-12-31T00:00:00.000Z');
  assert.equal(d(86_400_000_000_000n), '2001-01-02T00:00:00.000Z');
  assert.equal(d(5n, 4), undefined);
  assert.equal(d(5n, 7), undefined);
});

test('the Info element missing is a warning; a seek head that names it is not', () => {
  assert.match(probe(seg(tracksOf(entry(num(0x83, 1))))).warnings.join(), /^the file has no Info element$/);
  assert.deepEqual(probe(seg(mst(0x1549a966, num(0x2ad7b1, 1000, 2)), tracksOf(entry()))).warnings.filter((w) => /no Info/.test(w)), []);
  const sk = mst(0x114d9b74, mst(0x4dbb, el(0x53ab, [0x15, 0x49, 0xa9, 0x66]), num(0x53ac, 500, 2)));
  assert.deepEqual(probe(seg(sk)).warnings.filter((w) => /no Info/.test(w)), []);
});

test('the seek head: ids, positions, first one wins, unknown ids and incomplete entries ignored', () => {
  const sk = (...s: Nd[]) => probe(seg(mst(0x114d9b74, ...s)));
  const seek = (id: number[], pos: number | undefined, len = 2): Nd => mst(0x4dbb, el(0x53ab, id), ...(pos === undefined ? [] : [num(0x53ac, pos, len)]));
  const p = sk(seek([0x1c, 0x53, 0xbb, 0x6b], 9000), seek([0x19, 0x41, 0xa4, 0x69], 0), seek([0x12, 0x54, 0xc3, 0x67], 7), seek([0x12, 0x54, 0xc3, 0x67], 8), seek([0x16, 0x54, 0xae, 0x6b], undefined), seek([0x00, 0x00, 0x00, 0x01], 5), seek([0x10, 0x43, 0xa7, 0x70], 3), mst(0x4dbb, num(0x53ac, 5)), num(0xec, 0));
  const base = p.seek.Cues! - 9000;
  assert.deepEqual(p.seek, { Cues: base + 9000, Attachments: base, Tags: base + 7, Chapters: base + 3 });
  assert.equal((p.seek as Record<string, number | undefined>).Tracks, undefined);
  assert.equal((p.seek as Record<string, number | undefined>).Info, undefined);
  // an id longer than four bytes is cut to its first four
  assert.equal(sk(seek([0x15, 0x49, 0xa9, 0x66, 0x99], 12)).seek.Info !== undefined, true);
  assert.deepEqual(sk(seek([0x1f, 0x43, 0xb6, 0x75], 1)).missing, []);
  assert.equal(Object.keys(sk(seek([0x1f, 0x43, 0xb6, 0x75], 1)).seek).join(), 'Cluster');
  // positions are relative to the segment's data
  const full = writeMatroska(base0());
  const q = probe(full);
  for (const [name, at] of Object.entries(q.seek)) assert.ok(at > 0 && at < full.length, name);
});

function base0(): WriteSpec {
  return { tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS' }], title: 'x' };
}

test('missing parts: which are named, and how many bytes would hold them', () => {
  const full = writeMatroska({ ...base0(), trailing: true, chapters: [{ startMs: 0, titles: [{ text: 'a' }] }], tags: [{ name: 'A', value: 'b' }], attachments: [{ name: 'a.bin', mediaType: 'x/y', data: Buffer.alloc(30) }] });
  const whole = probe(full);
  const cut = (n: number, fileSize?: number) => probe(full.subarray(0, n), fileSize === undefined ? {} : { fileSize });
  const clusterEnd = whole.firstCluster! + 8;
  const a = cut(clusterEnd);
  assert.deepEqual(a.missing, ['Chapters', 'Tags', 'Attachments']);
  assert.equal(a.needBytes, whole.seek.Attachments! + 1_048_576);
  assert.equal(cut(clusterEnd, 2_000_000).needBytes, whole.seek.Attachments! + 1_048_576);
  assert.equal(cut(clusterEnd, 1_000_000).needBytes, 1_000_000);
  assert.equal(cut(clusterEnd, full.length).needBytes, full.length);
  assert.equal(cut(full.length - 1, full.length).needBytes, full.length);
  assert.equal(cut(full.length, full.length).needBytes, undefined);
  assert.deepEqual(cut(full.length).missing, []);
  // chapters read, tags cut in the middle: tags are still missing, and asked for
  const b = cut(whole.seek.Tags! + 20);
  assert.deepEqual(b.missing, ['Tags', 'Attachments']);
  assert.equal(b.editions.length, 1);
  assert.match(joined(b), /Tags runs past the end/);
  assert.equal(b.needBytes, whole.seek.Attachments! + 1_048_576);
  // a part whose first 16 bytes are in hand is not asked for again; one a byte short is
  const tagsOnly = writeMatroska({ ...base0(), trailing: true, tags: [{ name: 'AAAAAAAAAAAAAAAAAAAAAAAA', value: 'b' }] });
  const tp = probe(tagsOnly);
  const at = tp.seek.Tags!;
  assert.equal(probe(tagsOnly.subarray(0, at + 16)).needBytes, tagsOnly.length);
  assert.equal(probe(tagsOnly.subarray(0, at + 16), { fileSize: tagsOnly.length + 5000 }).needBytes, tagsOnly.length);
  assert.deepEqual(probe(tagsOnly.subarray(0, at + 16)).missing, ['Tags']);
  assert.equal(probe(tagsOnly.subarray(0, at + 15)).needBytes, at + 15 + 1 - 16 + 1_048_576);
  assert.equal(probe(tagsOnly.subarray(0, at)).needBytes, at + 1_048_576);
});

test('seen parts are not missing, and a seek head naming parts of a whole file lists none', () => {
  const p = probe(writeMatroska({ ...base0(), chapters: [{ startMs: 0, titles: [{ text: 'a' }] }], tags: [{ name: 'A', value: 'b' }] }));
  assert.deepEqual(p.missing, []);
  assert.equal(p.needBytes, undefined);
  assert.deepEqual(Object.keys(p.seek), ['Info', 'Tracks', 'Chapters', 'Tags', 'Cluster']);
});

test('clusters: the first one, the last timecode, a cut one, an unknown-size one', () => {
  const cl = (tc: number) => mst(0x1f43b675, num(0xe7, tc, 2));
  const info = mst(0x1549a966, num(0x2ad7b1, 1_000_000, 3));
  const p = probe(seg(info, cl(100), cl(9000), cl(300)));
  assert.equal(p.durationSec, 0.3);
  assert.equal(p.firstCluster, seg(info, cl(1)).length - encode(cl(1)).length);
  assert.equal(p.warnings.length, 0);
  assert.equal(probe(seg(info, cl(0))).durationSec, undefined);
  const bytes = seg(info, cl(5), cl(777));
  const second = bytes.length - encode(cl(1)).length;
  assert.equal(probe(bytes).firstCluster, second - encode(cl(1)).length);
  // a cluster cut short gives nothing past 16 bytes; one cut with more than 16 bytes in hand gives its timecode
  const open = (kids: Nd[]) => Buffer.concat([EBML, Buffer.from(SEG), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), encode(info), Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), ...kids.map((k) => encode(k))]);
  const unk = probe(open([num(0xe7, 4000, 2), mst(0x1654ae6b, mst(0xae, num(0xd7, 1)))]));
  assert.equal(unk.durationSec, 4);
  assert.equal(unk.tracks.length, 0);
  const sizedCut = Buffer.concat([EBML, Buffer.from(SEG), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x41, 0x00]), encode(num(0xe7, 9000, 2)), Buffer.alloc(20)]);
  assert.equal(probe(sizedCut).durationSec, 9);
  const tiny = Buffer.concat([EBML, Buffer.from(SEG), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x41, 0x00]), encode(num(0xe7, 9000, 2)), Buffer.alloc(10)]);
  assert.equal(probe(tiny).durationSec, undefined);
  const sixteen = Buffer.concat([EBML, Buffer.from(SEG), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x41, 0x00]), encode(num(0xe7, 9000, 2)), Buffer.alloc(11)]);
  assert.equal(probe(sixteen).durationSec, undefined);
  // after a cut or unknown-size cluster nothing is read, so a later tracks element is not seen
  const after = Buffer.concat([open([num(0xe7, 1, 1)]), encode(tracksOf(entry(num(0x83, 1))))]);
  assert.equal(probe(after).tracks.length, 0);
});

test('an unknown size is only allowed on a segment or a cluster', () => {
  const unknownTracks = Buffer.concat([EBML, Buffer.from(SEG), sizeBytes(200, 4), Buffer.from([0x16, 0x54, 0xae, 0x6b, 0xff]), encode(mst(0xae, num(0xd7, 1), el(0x86, 'V_AV1'))), encode(mst(0x1043a770, mst(0x45b9, mst(0xb6, num(0x91, 0)))))]);
  const p = probe(unknownTracks);
  assert.match(joined(p), /an unknown size on element 1654ae6b is not allowed there/);
  assert.equal(p.tracks.length, 0);
  assert.equal(p.editions.length, 0);
  // inside a master element too
  const inner = Buffer.concat([Buffer.from([0xae, 0xff]), encode(num(0xd7, 3))]);
  const q = probe(seg(Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b]), sizeBytes(inner.length), inner])));
  assert.match(joined(q), /an unknown size on element ae is not allowed there/);
  assert.equal(q.tracks.length, 0);
});

test('an element that runs past its parent ends that branch with a warning', () => {
  const inner = encode(entry(num(0x83, 1), el(0x86, 'V_AV1')));
  const lying = Buffer.concat([Buffer.from([0xae]), sizeBytes(inner.length + 40), inner.subarray(inner[1]! & 0x80 ? 2 : 3)]);
  const tracks = Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b]), sizeBytes(lying.length), lying]);
  const p = probe(seg(tracks, el(0xec, Buffer.alloc(60))));
  assert.match(joined(p), /element ae at byte \d+ runs past the end of its parent/);
  assert.equal(p.tracks.length, 0);
  // an honest file does not warn, and a file cut in the middle of an element is a truncation, not this
  assert.equal(joined(probe(seg(tracksOf(entry(num(0x83, 1)))))), '');
});

test('damaged element headers: a zero lead byte, a too-long id, a zero size, a size too large to hold', () => {
  const bad = (raw: number[]) => joined(probe(seg(Buffer.from(raw))));
  assert.match(bad([0x00, 0x81, 0x00]), /a damaged element at byte/);
  assert.match(bad([0x07, 0x81, 0x00, 0x00, 0x00, 0x00, 0x00]), /a damaged element/);
  assert.match(bad([0xec, 0x00]), /a damaged element/);
  assert.match(bad([0xec, 0x01, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe]), /a damaged element/);
  assert.equal(bad([0xec, 0x81, 0x00]), '');
  assert.equal(bad([0xec, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00]), '');
  // a four-byte id is fine
  assert.equal(bad([0xec, 0x80, 0x1a, 0x45, 0xdf, 0xa3, 0x80]), '');
  assert.equal(bad([0x1a, 0x45, 0xdf, 0xa3, 0x80]), '');
  assert.equal(bad([0x40, 0x41, 0x80]), '');
  // an element that ends exactly with the buffer is whole; the header cut anywhere gives no warning
  assert.equal(bad([0xec]), '');
  assert.equal(bad([0x1a, 0x45]), '');
  assert.equal(bad([0x1a, 0x45, 0xdf, 0xa3]), '');
  assert.equal(bad([0xec, 0x40]), '');
  assert.equal(bad([0xec, 0x01, 0, 0, 0, 0, 0, 0]), '');
  assert.equal(bad([0xec, 0x01, 0, 0, 0, 0, 0, 0, 0]), '');
  // the data of an element that reads past the end of the buffer is clamped, not read
  assert.match(joined(probe(seg(Buffer.from([0xec, 0x84, 0x00])))), /^ec runs past the end of what was read$/);
});

test('sizes of every width read back through the reader', () => {
  const widths = [[0x81], [0x40, 0x01], [0x20, 0x00, 0x01], [0x10, 0, 0, 0x01], [0x08, 0, 0, 0, 0x01], [0x04, 0, 0, 0, 0, 0x01], [0x02, 0, 0, 0, 0, 0, 0x01], [0x01, 0, 0, 0, 0, 0, 0, 0x01]];
  for (const w of widths) {
    const t = Buffer.concat([Buffer.from([0x7b, 0xa9]), Buffer.from(w), Buffer.from('Z')]);
    const info = Buffer.concat([Buffer.from([0x15, 0x49, 0xa9, 0x66]), sizeBytes(t.length), t]);
    const p = probe(Buffer.concat([EBML, Buffer.from(SEG), sizeBytes(info.length, 4), info]));
    assert.equal(p.info.title, 'Z', `width ${w.length}`);
  }
  // 0x7f is not an unknown size, 0xff is
  const t127 = Buffer.concat([Buffer.from([0xec, 0x40, 0x7f]), Buffer.alloc(0x7f)]);
  assert.equal(probe(seg(t127, tracksOf(entry(num(0x83, 1))))).tracks.length, 1);
  const twoByteOnes = Buffer.concat([Buffer.from([0xec, 0x7f, 0xff]), Buffer.alloc(3)]);
  assert.match(joined(probe(seg(twoByteOnes))), /unknown size on element ec/);
  const notOnes = Buffer.concat([Buffer.from([0xec, 0x7f, 0xfe]), Buffer.alloc(16382)]);
  assert.equal(joined(probe(seg(notOnes, tracksOf(entry(num(0x83, 1)))))), '');
  const eightOnes = Buffer.concat([Buffer.from([0xec, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])]);
  assert.match(joined(probe(seg(eightOnes))), /unknown size/);
  const sevenOnesAndMore = Buffer.concat([Buffer.from([0xec, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe])]);
  assert.match(joined(probe(seg(sevenOnesAndMore))), /damaged|runs past/);
});

test('numbers: widths from one to eight bytes, nine is zero, large values are capped', () => {
  const n = (len: number, bytes: number[]) => trackOf(el(0xd7, Buffer.from([1])), el(0x55bc, Buffer.from(bytes.slice(0, len)))).number;
  assert.equal(probe(seg(tracksOf(mst(0xae, el(0xd7, [1, 0, 0]), el(0x86, 'A_X'))))).tracks[0]!.number, 65536);
  const wide = probe(seg(tracksOf(mst(0xae, el(0xd7, [0, 0, 0, 0, 0, 0, 0, 9]), el(0x86, 'A_X'))))).tracks[0]!.number;
  assert.equal(wide, 9);
  const big = probe(seg(tracksOf(mst(0xae, el(0xd7, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), el(0x86, 'A_X'))))).tracks[0]!.number;
  assert.equal(big, Number.MAX_SAFE_INTEGER);
  const nine = probe(seg(tracksOf(mst(0xae, el(0xd7, [0, 0, 0, 0, 0, 0, 0, 0, 9]), el(0x86, 'A_X'))))).tracks;
  assert.equal(nine.length, 0);
  const empty = probe(seg(tracksOf(mst(0xae, el(0xd7, []), el(0x86, 'A_X'))))).tracks;
  assert.equal(empty.length, 0);
  void n;
  // a track uid is read from up to eight bytes and not truncated by the safe-integer limit
  assert.equal(trackOf(el(0x73c5, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])).uid, '18446744073709551615');
  assert.equal(trackOf(el(0x73c5, [1, 0, 0, 0, 0, 0, 0, 0, 7])).uid, '72057594037927936');
});

test('floats: four or eight bytes only', () => {
  const sr = (b: Buffer) => trackOf(num(0x83, 2), mst(0xe1, el(0xb5, b))).sampleRate;
  assert.equal(sr(Buffer.from([0x47, 0x3b, 0x80, 0x00])), 48000);
  assert.equal(sr(Buffer.from([0x40, 0xe7, 0x70, 0x00, 0, 0, 0, 0])), 48000);
  assert.equal(sr(Buffer.alloc(0)), undefined);
  assert.equal(sr(Buffer.alloc(5)), undefined);
  assert.equal(sr(Buffer.alloc(10)), undefined);
  assert.equal(sr(Buffer.alloc(3)), undefined);
  assert.equal(sr(Buffer.alloc(7)), undefined);
  assert.equal(sr(Buffer.alloc(9)), undefined);
});

test('chapters from raw elements: editions, uids, flags, languages, times in milliseconds', () => {
  const ns = (ms: number) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(ms) * 1_000_000n); return b; };
  const atom = (...k: Nd[]) => mst(0xb6, ...k);
  const disp = (text: string, ...k: Nd[]) => mst(0x80, el(0x85, text), ...k);
  const p = probe(seg(mst(0x1043a770,
    mst(0x45b9, num(0x45bc, 77, 2), num(0x45bd, 1), num(0x45db, 1), num(0x45dd, 1),
      atom(num(0xc4 - 0x73c4 + 0x73c4, 0, 1).id === 0 ? num(0x73c4, 5) : num(0x73c4, 5), el(0x5654, 'intro'), el(0x91, ns(1500)), el(0x92, ns(2500)), num(0x98, 1), num(0x4598, 0), disp('One', el(0x437c, 'FRE')), disp('Two', el(0x437d, 'pt-BR'), el(0x437c, 'por')), disp('Three'), disp('Four', el(0x437c, '')),
        atom(el(0x91, ns(2000)), disp('Child')))),
    mst(0x45b9, atom(el(0x91, ns(0)), disp('B'))))));
  assert.equal(p.editions.length, 2);
  const [e1, e2] = p.editions;
  assert.deepEqual({ ...e1, chapters: undefined }, { uid: '77', hidden: true, default: true, ordered: true, chapters: undefined });
  assert.deepEqual(e2, { hidden: false, default: false, ordered: false, chapters: [{ startMs: 0, titles: [{ text: 'B', language: 'eng' }], hidden: false, enabled: true, children: [] }] });
  assert.deepEqual(e1!.chapters[0], {
    uid: '5', stringUid: 'intro', startMs: 1500, endMs: 2500, hidden: true, enabled: false,
    titles: [{ text: 'One', language: 'fre' }, { text: 'Two', language: 'pt-BR' }, { text: 'Three', language: 'eng' }, { text: 'Four', language: 'eng' }],
    children: [{ startMs: 2000, titles: [{ text: 'Child', language: 'eng' }], hidden: false, enabled: true, children: [] }],
  });
});

test('chapter nesting is cut at the depth limit and edition atoms are capped at 5000', () => {
  const atom = (...k: Nd[]) => mst(0xb6, ...k);
  let nest: Nd = atom(num(0x91, 0));
  for (let i = 0; i < 4; i++) nest = atom(num(0x91, 0), nest);
  const mk = (o: { maxDepth?: number }) => probe(seg(mst(0x1043a770, mst(0x45b9, nest))), o);
  assert.equal(joined(mk({ maxDepth: 10 })), '');
  assert.equal(joined(mk({ maxDepth: 8 })), '');
  assert.match(joined(mk({ maxDepth: 7 })), /nested too deeply/);
  const many = probe(seg(mst(0x1043a770, mst(0x45b9, ...Array.from({ length: 5001 }, (_, i) => atom(num(0x91, i % 200)))))));
  assert.equal(many.editions[0]!.chapters.length, 5000);
});

test('flat chapters: edition choice, ordering, ends, titles by language', () => {
  const ch = (startMs: number, text: string, extra: Partial<{ endMs: number; hidden: boolean; enabled: boolean; children: any[]; titles: any[] }> = {}) => ({ startMs, ...(extra.endMs !== undefined ? { endMs: extra.endMs } : {}), titles: extra.titles ?? [{ text, language: 'eng' }], hidden: extra.hidden ?? false, enabled: extra.enabled ?? true, children: extra.children ?? [] });
  const p = (editions: any[], durationSec?: number): Parameters<typeof flatChapters>[0] => ({ editions, ...(durationSec !== undefined ? { durationSec } : {}) }) as never;
  const ed = (chapters: any[], o: Partial<{ hidden: boolean; default: boolean }> = {}) => ({ hidden: o.hidden ?? false, default: o.default ?? false, ordered: false, chapters });
  const e1 = ed([ch(10, 'a1')]);
  const e2 = ed([ch(20, 'b1')], { default: true });
  const e3 = ed([ch(30, 'c1')], { hidden: true, default: true });
  assert.equal(flatChapters(p([e1, e2]))[0]!.title, 'b1');
  assert.equal(flatChapters(p([e3, e2]))[0]!.title, 'b1');
  assert.equal(flatChapters(p([e3, e1]))[0]!.title, 'a1');
  assert.equal(flatChapters(p([e3]))[0]!.title, 'c1');
  assert.equal(flatChapters(p([e1, e2]), { edition: 0 })[0]!.title, 'a1');
  assert.equal(flatChapters(p([e1, e2]), { edition: 1 })[0]!.title, 'b1');
  assert.deepEqual(flatChapters(p([e1, e2]), { edition: 2 }), []);
  assert.deepEqual(flatChapters(p([])), []);
  // order by start then by depth; hidden and disabled skipped; ends: own, next later start, duration, own start
  const tree = ed([
    ch(5000, 'late'), ch(1000, 'parent', { children: [ch(1000, 'same start child'), ch(1500, 'kid', { endMs: 1800 })] }), ch(3000, 'hidden', { hidden: true }), ch(3500, 'off', { enabled: false }), ch(4000, 'tie'), ch(4000, 'tie2'),
  ]);
  const flat = flatChapters(p([tree], 9.5));
  assert.deepEqual(flat.map((c) => [c.index, c.startMs, c.endMs, c.title, c.depth]), [
    [1, 1000, 1500, 'parent', 0], [2, 1000, 1500, 'same start child', 1], [3, 1500, 1800, 'kid', 1], [4, 4000, 5000, 'tie', 0], [5, 4000, 5000, 'tie2', 0], [6, 5000, 9500, 'late', 0],
  ]);
  assert.equal(flatChapters(p([ed([ch(7, 'x')])]))[0]!.endMs, 7);
  assert.equal(flatChapters(p([ed([ch(7, 'x')])], 0.0004))[0]!.endMs, 0);
  // an earlier-ending later-starting atom does not shorten the previous one
  assert.equal(flatChapters(p([ed([ch(0, 'a'), ch(10, 'b', { endMs: 12 })])], 1))[0]!.endMs, 10);
  // titles: language by exact, by two-letter, falling back to the first, empty when there is none
  const titled = ed([ch(0, '', { titles: [{ text: 'English', language: 'eng' }, { text: 'Deutsch', language: 'GER' }, { text: 'Fran', language: 'fr' }] }), ch(1, '', { titles: [] })]);
  const t = (language?: string) => flatChapters(p([titled]), language === undefined ? {} : { language }).map((c) => c.title);
  assert.deepEqual(t(), ['English', '']);
  assert.deepEqual(t('ger'), ['Deutsch', '']);
  assert.deepEqual(t('DE'), ['Deutsch', '']);
  assert.deepEqual(t('fr'), ['Fran', '']);
  assert.deepEqual(t('es'), ['English', '']);
  assert.deepEqual(t(''), ['English', '']);
});

test('tags: nested names, targets, languages, and what is dropped', () => {
  const st = (name: string, value: string | undefined, ...k: Nd[]) => mst(0x67c8, el(0x45a3, name), ...(value === undefined ? [] : [el(0x4487, value)]), ...k);
  const p = probe(seg(mst(0x1254c367,
    mst(0x7373, mst(0x63c0, num(0x68ca, 30), el(0x63c5, [1, 2])), st('TITLE', 'Song', el(0x447a, 'ENG')), st('ARTIST', 'Who', el(0x447a, 'und'), st('SORT_WITH', 'Who, The', st('DEEP', 'x'))), st('', 'nameless'), st('NOVALUE', undefined, st('CHILD', 'kid'))),
    mst(0x7373, st('PLAIN', 'v')),
    el(0xec, [0, 0]))));
  assert.deepEqual(p.tags, [
    { name: 'TITLE', value: 'Song', language: 'eng', targetType: 30, trackUid: '258' },
    { name: 'ARTIST', value: 'Who', targetType: 30, trackUid: '258' },
    { name: 'ARTIST/SORT_WITH', value: 'Who, The', targetType: 30, trackUid: '258' },
    { name: 'ARTIST/SORT_WITH/DEEP', value: 'x', targetType: 30, trackUid: '258' },
    { name: 'NOVALUE/CHILD', value: 'kid', targetType: 30, trackUid: '258' },
    { name: 'PLAIN', value: 'v' },
  ]);
  assert.deepEqual(probe(seg(mst(0x1254c367, mst(0x7373, mst(0x63c0, num(0x68ca, 0)), st('A', 'b'))))).tags, [{ name: 'A', value: 'b', targetType: 0 }]);
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, mst(0x63c0, num(0x63c5, 0)), st('A', 'b'))))).tags[0]!.trackUid, '0');
  // a tag value may be empty, a tag name is capped at 200 bytes and a value at 4000
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, st('A', ''))))).tags[0]!.value, '');
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, st('N'.repeat(300), 'V'.repeat(5000)))))).tags[0]!.name.length, 200);
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, st('N', 'V'.repeat(5000)))))).tags[0]!.value.length, 4000);
  // not a Tag inside Tags is ignored; a SimpleTag outside a Tag is ignored
  assert.deepEqual(probe(seg(mst(0x1254c367, st('A', 'b')))).tags, []);
  // the list is capped
  const lots = probe(seg(mst(0x1254c367, mst(0x7373, ...Array.from({ length: 2100 }, (_, i) => st(`T${i}`, 'v'))))));
  assert.equal(lots.tags.length, 2000);
});

test('tag nesting stops at the depth limit', () => {
  const st = (name: string, ...k: Nd[]) => mst(0x67c8, el(0x45a3, name), el(0x4487, 'v'), ...k);
  let deep: Nd = st('L6');
  for (let i = 5; i >= 0; i--) deep = st(`L${i}`, deep);
  const p = probe(seg(mst(0x1254c367, mst(0x7373, deep))));
  assert.match(joined(p), /nested too deeply/);
  assert.equal(p.tags.at(-1)!.name.split('/').length, 6);
  assert.equal(p.tags.length, 6);
});

test('attachments: names, types, sizes, covers and fonts', () => {
  const af = (name: string, type: string, size: number, desc?: string): Nd => mst(0x61a7, ...(desc ? [el(0x467e, desc)] : []), el(0x466e, name), el(0x4660, type), el(0x465c, Buffer.alloc(size)), num(0x46ae, 1));
  const p = probe(seg(mst(0x1941a469, af('Cover.JPG', 'IMAGE/JPEG', 5, 'd'), af('poster.png', 'image/png', 0), af('folder.gif', 'image/gif', 1), af('front.webp', 'image/webp', 2), af('back.jpg', 'image/jpeg', 3), af('cover.txt', 'text/plain', 4), af('mycover.jpg', 'image/jpeg', 6),
    af('a.TTF', 'application/octet-stream', 1), af('b.otf', 'x/y', 1), af('c.woff', 'x/y', 1), af('d.woff2', 'x/y', 1), af('e.ttc', 'x/y', 1), af('f.bin', 'application/x-truetype-font', 1), af('g.bin', 'font/otf', 1), af('h.bin', 'application/vnd.ms-opentype', 1), af('i.bin', 'application/font-woff', 1), af('j.ttfx', 'x/y', 1), af('k', 'x/y', 1),
    el(0xec, [0]))));
  assert.deepEqual(p.attachments.map((a) => [a.name, a.mediaType, a.size, a.cover, a.font]), [
    ['Cover.JPG', 'image/jpeg', 5, true, false], ['poster.png', 'image/png', 0, true, false], ['folder.gif', 'image/gif', 1, true, false], ['front.webp', 'image/webp', 2, true, false], ['back.jpg', 'image/jpeg', 3, false, false], ['cover.txt', 'text/plain', 4, false, false], ['mycover.jpg', 'image/jpeg', 6, false, false],
    ['a.TTF', 'application/octet-stream', 1, false, true], ['b.otf', 'x/y', 1, false, true], ['c.woff', 'x/y', 1, false, true], ['d.woff2', 'x/y', 1, false, true], ['e.ttc', 'x/y', 1, false, true], ['f.bin', 'application/x-truetype-font', 1, false, true], ['g.bin', 'font/otf', 1, false, true], ['h.bin', 'application/vnd.ms-opentype', 1, false, true], ['i.bin', 'application/font-woff', 1, false, true], ['j.ttfx', 'x/y', 1, false, false], ['k', 'x/y', 1, false, false],
  ]);
  assert.equal(p.attachments[0]!.description, 'd');
  assert.equal(p.attachments[1]!.description, undefined);
  assert.equal('description' in p.attachments[1]!, false);
  // an element inside Attachments that is not an AttachedFile is ignored; names are capped
  const q = probe(seg(mst(0x1941a469, el(0x466e, 'x'), mst(0x61a7, el(0x466e, 'n'.repeat(400)), el(0x4660, 'm'.repeat(200)), el(0x467e, 'd'.repeat(400))))));
  assert.equal(q.attachments.length, 1);
  assert.deepEqual([q.attachments[0]!.name.length, q.attachments[0]!.mediaType.length, q.attachments[0]!.description!.length, q.attachments[0]!.size], [300, 100, 300, 0]);
  const many = probe(seg(mst(0x1941a469, ...Array.from({ length: 1100 }, () => mst(0x61a7, el(0x466e, 'x'))))));
  assert.equal(many.attachments.length, 1000);
  // a declared file size beyond the buffer is the size the file says it has
  const cutFile = Buffer.concat([Buffer.from([0x19, 0x41, 0xa4, 0x69]), sizeBytes(200), Buffer.from([0x61, 0xa7]), sizeBytes(150), encode(el(0x466e, 'big'))]);
  assert.equal(probe(seg(cutFile)).attachments.length, 0);
});

test('choosing tracks: disabled tracks, preferences, commentary, forced follows the audio language', () => {
  const t = (n: number, kind: 'video' | 'audio' | 'subtitle', o: Record<string, unknown> = {}) => ({ number: n, kind, codecId: 'x', codec: 'x', language: 'eng', enabled: true, default: false, forced: false, hearingImpaired: false, commentary: false, original: false, compressed: false, encrypted: false, ...o });
  const P = (tracks: object[]) => ({ tracks }) as never as Parameters<typeof defaultTracks>[0];
  const n = (x: { number: number } | undefined) => x?.number;
  assert.deepEqual(defaultTracks(P([])), {});
  const d1 = defaultTracks(P([t(1, 'video'), t(2, 'video', { default: true }), t(3, 'video', { default: true, enabled: false }), t(4, 'audio', { enabled: false, default: true }), t(5, 'audio'), t(6, 'audio', { default: true })]));
  assert.deepEqual([n(d1.video), n(d1.audio), n(d1.subtitle)], [2, 6, undefined]);
  const d2 = defaultTracks(P([t(1, 'video'), t(3, 'audio', { enabled: false })]));
  assert.deepEqual([n(d2.video), n(d2.audio)], [1, undefined]);
  assert.equal('audio' in d2, false);
  assert.equal('video' in defaultTracks(P([t(1, 'audio')])), false);
  // the language list is tried in order; a default track of that language beats a non-default one
  const au = [t(1, 'audio', { language: 'eng', default: true }), t(2, 'audio', { language: 'fre' }), t(3, 'audio', { language: 'fre', default: true }), t(4, 'audio', { language: 'ger', bcp47: 'de-AT' }), t(5, 'audio', { language: 'jpn', commentary: true }), t(6, 'audio', { language: 'xyz', bcp47: 'JA-JP' })];
  const a = (langs: string[]) => n(defaultTracks(P(au), { audioLanguages: langs }).audio);
  assert.equal(a(['fr']), 3);
  assert.equal(a(['FRE']), 3);
  assert.equal(a(['de']), 4);
  assert.equal(a(['ja', 'fr']), 6);
  assert.equal(a(['it', 'de']), 4);
  assert.equal(a(['it']), 1);
  assert.equal(a([]), 1);
  assert.equal(a(['xyz']), 6);
  assert.equal(n(defaultTracks(P([t(1, 'audio', { commentary: true, default: true }), t(2, 'audio')])).audio), 2);
  assert.equal(n(defaultTracks(P([t(1, 'audio', { commentary: true })])).audio), undefined);
  assert.equal(n(defaultTracks(P([t(1, 'audio'), t(2, 'audio', { default: true })])).audio), 2);
  assert.equal(n(defaultTracks(P([t(1, 'audio'), t(2, 'audio')])).audio), 1);
  // subtitles: not forced and not commentary first, then forced, never commentary; none unless asked or the forced fallback applies
  const su = [t(1, 'video'), t(2, 'audio', { language: 'fre', default: true }), t(3, 'subtitle', { language: 'fre', forced: true }), t(4, 'subtitle', { language: 'eng', commentary: true }), t(5, 'subtitle', { language: 'eng', forced: true }), t(6, 'subtitle', { language: 'eng' }), t(7, 'subtitle', { language: 'ger', enabled: false })];
  const s = (langs?: string[]) => n(defaultTracks(P(su), langs ? { subtitleLanguages: langs } : {}).subtitle);
  assert.equal(s(), 3);
  assert.equal(s(['en']), 6);
  assert.equal(s(['eng']), 6);
  assert.equal(s(['de']), 3);
  assert.equal(s(['de', 'en']), 6);
  assert.equal(n(defaultTracks(P([t(2, 'audio'), t(5, 'subtitle', { language: 'eng', forced: true })]), { subtitleLanguages: ['en'] }).subtitle), 5);
  assert.equal(n(defaultTracks(P([t(2, 'audio'), t(4, 'subtitle', { language: 'eng', commentary: true, forced: true })]), { subtitleLanguages: ['en'] }).subtitle), undefined);
  assert.equal(n(defaultTracks(P([t(2, 'audio', { language: 'ger' }), t(5, 'subtitle', { language: 'eng', forced: true })])).subtitle), undefined);
  assert.equal(n(defaultTracks(P([t(5, 'subtitle', { language: 'eng', forced: true })])).subtitle), undefined);
  assert.equal(n(defaultTracks(P([t(2, 'audio'), t(5, 'subtitle', { language: 'eng' })])).subtitle), undefined);
  assert.equal(n(defaultTracks(P([t(2, 'audio', { language: 'de' }), t(5, 'subtitle', { language: 'xyz', bcp47: 'de-AT', forced: true })])).subtitle), 5);
});

test('describing a track: every part in order', () => {
  const base = { number: 1, kind: 'video', codecId: 'x', codec: 'hevc', language: 'eng', enabled: true, default: true, forced: false, hearingImpaired: false, commentary: false, original: false, compressed: false, encrypted: false } as const;
  assert.equal(describe({ ...base, profile: 'main10', level: 'main 4', width: 3840, height: 2160, fps: 23.976, hdr: 'hdr10' }), 'video hevc main10@main 4 3840x2160 23.976fps hdr10');
  assert.equal(describe({ ...base, profile: 'high' }), 'video hevc high');
  assert.equal(describe({ ...base, width: 640, height: 0 }), 'video hevc');
  assert.equal(describe({ ...base, width: 0, height: 480 }), 'video hevc');
  assert.equal(describe({ ...base, hdr: 'sdr' }), 'video hevc');
  assert.equal(describe({ ...base, hdr: 'hlg' }), 'video hevc hlg');
  assert.equal(describe({ ...base, name: 'Main', forced: true, hearingImpaired: true, commentary: true }), 'video hevc (Main) [forced] [sdh] [commentary]');
  const au = { ...base, kind: 'audio', codec: 'eac3', layout: '5.1', sampleRate: 47999.6, language: 'eng', name: 'Eng', default: false } as const;
  assert.equal(describe(au), 'audio eac3 5.1 48000Hz eng (Eng)');
  assert.equal(describe({ ...au, bcp47: 'en-GB', default: true, forced: true, hearingImpaired: true, commentary: true }), 'audio eac3 5.1 48000Hz en-GB (Eng) [default] [forced] [sdh] [commentary]');
  assert.equal(describe({ ...au, layout: undefined as never, sampleRate: undefined as never, name: undefined as never }), 'audio eac3 eng');
  assert.equal(describe({ ...au, sampleRate: 0 }), 'audio eac3 5.1 eng (Eng)');
});

test('the writer: sizes, ids, unknown sizes and the flags it writes', () => {
  const sz = (n: number, len?: number) => [...sizeBytes(n, len)];
  assert.deepEqual(sz(0), [0x80]);
  assert.deepEqual(sz(1), [0x81]);
  assert.deepEqual(sz(125), [0xfd]);
  assert.deepEqual(sz(126), [0xfe]);
  assert.deepEqual(sz(127), [0x40, 0x7f]);
  assert.deepEqual(sz(16381), [0x7f, 0xfd]);
  assert.deepEqual(sz(16382), [0x7f, 0xfe]);
  assert.deepEqual(sz(16383), [0x20, 0x3f, 0xff]);
  assert.deepEqual(sz(5, 4), [0x10, 0, 0, 5]);
  assert.deepEqual(sz(5, 0), [0x85]);
  assert.deepEqual(sz(2 ** 28, 1), [0x08, 0x10, 0, 0, 0]);
  assert.equal(sz(2 ** 35).length, 6);
  assert.equal(sz(2 ** 49).length, 8);
  assert.deepEqual(sz(1, 8), [0x01, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual([...encode({ id: 0x81, data: Buffer.from('a') })], [0x81, 0x81, 0x61]);
  assert.deepEqual([...encode({ id: 0x4282, data: Buffer.from('a') })], [0x42, 0x82, 0x81, 0x61]);
  assert.deepEqual([...encode({ id: 0x2ad7b1, data: Buffer.from('a') })], [0x2a, 0xd7, 0xb1, 0x81, 0x61]);
  assert.deepEqual([...encode({ id: 0x1a45dfa3, data: Buffer.from('a') })], [0x1a, 0x45, 0xdf, 0xa3, 0x81, 0x61]);
  assert.deepEqual([...encode({ id: 0xff, data: Buffer.alloc(0) })], [0xff, 0x80]);
  assert.deepEqual([...encode({ id: 0xffff, data: Buffer.alloc(0) })], [0xff, 0xff, 0x80]);
  assert.deepEqual([...encode({ id: 0xffffff, data: Buffer.alloc(0) })], [0xff, 0xff, 0xff, 0x80]);
  assert.deepEqual([...encode({ id: 0x100, data: Buffer.alloc(0) })], [0x01, 0x00, 0x80]);
  assert.deepEqual([...encode({ id: 0x10000, data: Buffer.alloc(0) })], [0x01, 0x00, 0x00, 0x80]);
  assert.deepEqual([...encode({ id: 0x1000000, data: Buffer.alloc(0) })], [0x01, 0x00, 0x00, 0x00, 0x80]);
  assert.deepEqual([...encode({ id: 0xec, children: [{ id: 0xed, data: Buffer.from([7]) }] })], [0xec, 0x83, 0xed, 0x81, 7]);
  assert.deepEqual([...encode({ id: 0x18538067, children: [] }, { unknownSize: true })], [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
});

test('the writer: what a written file says about each track and chapter', () => {
  const spec: WriteSpec = {
    docType: 'webm', timecodeScale: 1000, durationSec: 2, muxingApp: 'm', writingApp: 'w', title: 'T',
    tracks: [
      { number: 3, kind: 'video', codecId: 'V_VP9', width: 8, height: 6, fps: 50, transfer: 18, dolbyVision: true, compressed: true, language: 'fre', bcp47: 'fr-FR', name: 'N', forced: true, hearingImpaired: true, commentary: true, default: false },
      { number: 4, kind: 'audio', codecId: 'A_OPUS', sampleRate: 12000.5, channels: 3 },
      { number: 5, kind: 'subtitle', codecId: 'S_TEXT/UTF8' },
      { number: 6, kind: 'video', codecId: 'V_AV1' },
    ],
    chapters: [{ startMs: 5, endMs: 9, hidden: true, titles: [{ text: 'a' }, { text: 'b', language: 'ger' }], children: [{ startMs: 6, titles: [] }] }],
    tags: [{ name: 'A', value: 'b', targetType: 70 }, { name: 'C', value: 'd' }],
    attachments: [{ name: 'a.txt', mediaType: 'text/plain', data: Buffer.from('hello') }, { name: 'b.txt', mediaType: 'text/plain', data: Buffer.alloc(0), description: 'dd' }],
    clusters: [3, 7],
  };
  const p = probe(writeMatroska(spec));
  assert.equal(p.docType, 'webm');
  assert.equal(p.isWebm, true);
  assert.equal(p.info.timecodeScale, 1000);
  assert.deepEqual([p.info.title, p.info.muxingApp, p.info.writingApp, p.durationSec], ['T', 'm', 'w', 2]);
  const [v, a, s, v2] = p.tracks;
  assert.deepEqual([v!.uid, v!.hdr, v!.compressed, v!.language, v!.bcp47, v!.name, v!.forced, v!.hearingImpaired, v!.commentary, v!.default, v!.fps, v!.width, v!.height, v!.colour?.bitsPerChannel], ['5003', 'dolby-vision', true, 'fre', 'fr-FR', 'N', true, true, true, false, 50, 8, 6, 10]);
  assert.deepEqual([a!.sampleRate, a!.channels, a!.layout, a!.language, a!.default], [12000.5, 3, '2.1', 'eng', true]);
  assert.deepEqual([s!.kind, s!.subtitleKind], ['subtitle', 'text']);
  assert.deepEqual([v2!.width, v2!.height], [0, 0]);
  const ed = p.editions[0]!;
  assert.deepEqual([ed.uid, ed.default, ed.hidden, ed.ordered], ['1', true, false, false]);
  assert.deepEqual(ed.chapters[0], { uid: '1005', startMs: 5, endMs: 9, hidden: true, enabled: true, titles: [{ text: 'a', language: 'eng' }, { text: 'b', language: 'ger' }], children: [{ uid: '1006', startMs: 6, titles: [], hidden: false, enabled: true, children: [] }] });
  assert.deepEqual(p.tags, [{ name: 'A', value: 'b', targetType: 70 }, { name: 'C', value: 'd', targetType: 70 }]);
  assert.deepEqual(p.attachments.map((x) => [x.name, x.size, x.description]), [['a.txt', 5, undefined], ['b.txt', 0, 'dd']]);
  assert.equal(probe(writeMatroska({ ...spec, clusters: [] })).seek.Cluster, undefined);
  assert.equal(probe(writeMatroska({ ...spec, trailing: true })).seek.Cluster! < probe(writeMatroska({ ...spec, trailing: true })).seek.Chapters!, true);
  assert.equal(probe(writeMatroska({ ...spec })).seek.Cluster! > probe(writeMatroska({ ...spec })).seek.Attachments!, true);
  const noDuration = probe(writeMatroska({ tracks: spec.tracks, timecodeScale: 1000 }));
  assert.equal(noDuration.durationSec, undefined);
  assert.equal(probe(writeMatroska({ tracks: spec.tracks, tags: [] })).tags.length, 0);
  assert.equal(probe(writeMatroska({ tracks: spec.tracks, attachments: [] })).attachments.length, 0);
  assert.equal(probe(writeMatroska({ tracks: spec.tracks, title: '' })).info.title, undefined);
  assert.equal(probe(writeMatroska({ tracks: spec.tracks })).docType, 'matroska');
  assert.equal(probe(writeMatroska({ tracks: spec.tracks })).info.muxingApp, 'twin-mux');
  assert.equal(probe(writeMatroska({ tracks: spec.tracks })).info.writingApp, 'twin-mux');
  assert.equal(probe(writeMatroska({ tracks: [{ number: 1, kind: 'video', codecId: 'V_AV1', fps: 24 }], durationSec: 0.5 })).tracks[0]!.fps, 24);
  assert.equal(probe(writeMatroska({ tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS', sampleRate: 0, channels: 0 }] })).tracks[0]!.sampleRate, 0);
});

test('the EBML header: document type, case, version, and a header that is not first', () => {
  const doc = (t: string) => Buffer.concat([encode(mst(0x1a45dfa3, el(0x4282, t))), Buffer.from(SEG), sizeBytes(0, 4)]);
  assert.equal(probe(doc('WebM')).docType, 'webm');
  assert.equal(probe(doc('matroska\u0000')).docType, 'matroska');
  assert.throws(() => probe(doc('x'.repeat(40))), /"xxxxxxxxxxxxxxxxxxxx", not matroska or webm/);
  assert.equal(probe(Buffer.concat([encode(mst(0x1a45dfa3, el(0x4282, 'matroska'))), Buffer.from(SEG), sizeBytes(0, 4)])).docTypeVersion, undefined);
  assert.equal(probe(Buffer.concat([encode(mst(0x1a45dfa3, num(0x4287, 2))), Buffer.from(SEG), sizeBytes(0, 4)])).docType, 'matroska');
  assert.throws(() => probe(Buffer.concat([encode(el(0xec, [0])), EBML])), /no EBML header/);
  // elements between the header and the segment are skipped
  assert.equal(probe(Buffer.concat([EBML, encode(el(0xec, [0, 0])), Buffer.from(SEG), sizeBytes(0, 4)])).tracks.length, 0);
  assert.throws(() => probe(Buffer.concat([EBML, Buffer.from([0x00, 0x00])])), /no segment/);
  assert.throws(() => probe(EBML), /no segment/);
  assert.throws(() => probe(Buffer.concat([EBML, Buffer.from([0xec, 0x80])])), /no segment/);
  // a segment that is declared smaller than what follows is cut where it says
  const sm = Buffer.concat([EBML, Buffer.from(SEG), sizeBytes(0, 1), encode(tracksOf(entry(num(0x83, 1))))]);
  assert.equal(probe(sm).tracks.length, 0);
});

test('the element limit is exact', () => {
  const buf = seg(el(0xec, [0]));
  assert.equal(joined(probe(buf, { maxElements: 4 })), '');
  assert.throws(() => probe(buf, { maxElements: 3 }), /more than 3 elements/);
});

test('warnings stop at thirty', () => {
  const bad = Buffer.concat(Array.from({ length: 40 }, () => encode(mst(0x1654ae6b, mst(0xae, el(0x86, 'A_X'))))));
  const p = probe(seg(bad));
  assert.equal(p.warnings.length, 30);
});

test('a read that stops at a damaged element keeps what came before it', () => {
  const p = probe(seg(tracksOf(entry(num(0x83, 1))), Buffer.from([0x00, 0x81, 0x00]), mst(0x1254c367, mst(0x7373, mst(0x67c8, el(0x45a3, 'a'), el(0x4487, 'b'))))));
  assert.equal(p.tracks.length, 1);
  assert.equal(p.tags.length, 0);
  assert.match(joined(p), /a damaged element at byte/);
});

// ---------------------------------------------------------------- second pass: boundaries, defaults, and elements that are not the one expected

test('codec patterns are anchored on both ends', () => {
  const table: [string, string][] = [
    ['V_MPEG4/ISO/AVC', 'h264'], ['V_MPEGH/ISO/HEVC', 'hevc'], ['V_AV1', 'av1'], ['V_VP9', 'vp9'], ['V_VP8', 'vp8'], ['V_MPEG2', 'mpeg2'], ['V_MPEG1', 'mpeg1'], ['V_MPEG4/ISO/ASP', 'mpeg4'], ['V_MPEG4/ISO/SP', 'mpeg4'], ['V_MPEG4/ISO/AP', 'mpeg4'], ['V_MS/VFW/FOURCC', 'vfw'], ['V_THEORA', 'theora'],
    ['A_EAC3', 'eac3'], ['A_DTS', 'dts'], ['A_DTS/EXPRESS', 'dts-express'], ['A_DTS/LOSSLESS', 'dts-ma'], ['A_TRUEHD', 'truehd'], ['A_FLAC', 'flac'], ['A_OPUS', 'opus'], ['A_VORBIS', 'vorbis'], ['A_MPEG/L3', 'mp3'], ['A_MPEG/L1', 'mp2'], ['A_MPEG/L2', 'mp2'], ['A_ALAC', 'alac'], ['A_MS/ACM', 'acm'], ['A_WAVPACK4', 'wavpack'], ['A_TTA1', 'tta'],
    ['S_TEXT/UTF8', 'srt'], ['S_TEXT/ASCII', 'srt'], ['S_TEXT/ASS', 'ass'], ['S_ASS', 'ass'], ['S_TEXT/SSA', 'ssa'], ['S_SSA', 'ssa'], ['S_TEXT/WEBVTT', 'vtt'], ['S_HDMV/PGS', 'pgs'], ['S_HDMV/TEXTST', 'textst'], ['S_VOBSUB', 'vobsub'], ['S_DVBSUB', 'dvbsub'], ['S_KATE', 'kate'],
  ];
  for (const [id, name] of table) {
    assert.equal(codecName(id), name, id);
    // (the three MPEG-4 part 2 names end the same way whether or not the pattern is anchored: the fallback gives mpeg4 too)
    if (!/^V_MPEG4\/ISO\/(?:ASP|SP|AP)$/.test(id)) assert.notEqual(codecName(`${id}X`), name, `${id}X`);
    assert.notEqual(codecName(`X${id}`), name, `X${id}`);
  }
  // the ones that are prefixes on purpose
  assert.equal(codecName('V_REAL/RV10'), 'real');
  assert.equal(codecName('V_REALX'), 'real');
  assert.notEqual(codecName('XV_REAL/RV10'), 'real');
  assert.equal(codecName('A_PCM/FLOAT/IEEE'), 'pcm');
  assert.notEqual(codecName('XA_PCM/INT'), 'pcm');
  assert.equal(codecName('A_AAC/MPEG2/LC'), 'aac');
  assert.equal(codecName('A_AC3/BSID10'), 'ac3');
  assert.notEqual(codecName('XA_AAC'), 'aac');
  assert.notEqual(codecName('XA_AAC/MPEG4'), 'aac');
  assert.notEqual(codecName('XA_AC3'), 'ac3');
  assert.notEqual(codecName('XA_AC3/BSID9'), 'ac3');
  assert.notEqual(codecName('A_AACX'), 'aac');
  assert.notEqual(codecName('A_AC3X'), 'ac3');
});

test('bitmap subtitles are told from text ones for every codec', () => {
  const kind = (codec: string) => trackOf(num(0x83, 17), el(0x86, codec)).subtitleKind;
  assert.deepEqual(['S_HDMV/PGS', 'S_VOBSUB', 'S_DVBSUB'].map(kind), ['bitmap', 'bitmap', 'bitmap']);
  assert.deepEqual(['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA', 'S_TEXT/WEBVTT', 'S_HDMV/TEXTST', 'S_KATE', 'S_UNKNOWN'].map(kind), ['text', 'text', 'text', 'text', 'text', 'text', 'text']);
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'S_HDMV/PGS')).subtitleKind, undefined);
});

test('a track with nothing in it has the format defaults', () => {
  assert.deepEqual(trackOf(), { number: 1, kind: 'other', codecId: '', codec: '', language: 'eng', enabled: true, default: true, forced: false, hearingImpaired: false, commentary: false, original: false, compressed: false, encrypted: false });
  assert.equal(probe(seg(tracksOf(entry(num(0x83, 1))))).info.timecodeScale, 1_000_000);
});

test('profile data is only read for the codec it belongs to', () => {
  const cp = [1, 0x02, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 120, 0, 0];
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'V_VP9'), el(0x63a2, cp)).profile, undefined);
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'V_AV1'), el(0x63a2, cp)).level, undefined);
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'V_MPEGH/ISO/HEVC'), el(0x63a2, cp)).profile, 'main10');
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'V_MPEG4/ISO/AVC'), el(0x63a2, cp)).profile, '2');
  assert.equal(trackOf(num(0x83, 1), el(0x86, 'V_MPEG4/ISO/AVC'), el(0x63a2, cp)).level, '0.0');
});

test('a damaged header inside a master element is a warning that names the byte', () => {
  const inside = (raw: number[]) => probe(seg(Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b]), sizeBytes(raw.length), Buffer.from(raw)]), el(0xec, [0])));
  const p = inside([0x00, 0x81, 0x00]);
  assert.equal(joined(p), 'a damaged element at byte 33');
  assert.equal(inside([0xae, 0x00]).warnings.some((w) => /^a damaged element at byte \d+$/.test(w)), true);
  assert.equal(joined(probe(seg(mst(0x1549a966, num(0x2ad7b1, 5))))), '');
  // an id of five bytes is damage too, even when a size follows
  assert.match(joined(probe(seg(Buffer.from([0x08, 0x11, 0x22, 0x33, 0x44, 0x81, 0x00])))), /a damaged element at byte/);
  assert.match(joined(inside([0x08, 0x11, 0x22, 0x33, 0x44, 0x81, 0x00])), /a damaged element at byte/);
});

test('an unknown size is allowed on a segment or a cluster wherever the reader meets one', () => {
  const unknown = (id: number[]) => Buffer.from([...id, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const within = (id: number[]) => { const inner = unknown(id); return Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b]), sizeBytes(inner.length), inner]); };
  assert.equal(joined(probe(seg(within([0x1f, 0x43, 0xb6, 0x75]), el(0xec, [0])))), '');
  assert.equal(joined(probe(seg(within([0x18, 0x53, 0x80, 0x67]), el(0xec, [0])))), '');
  assert.match(joined(probe(seg(within([0x1a, 0x45, 0xdf, 0xa3]), el(0xec, [0])))), /unknown size on element 1a45dfa3/);
});

test('the search for the segment spends exactly the elements it reads', () => {
  const noSegment = encode(mst(0x1a45dfa3, el(0x4282, 'matroska'), num(0x4287, 4)));
  assert.throws(() => probe(noSegment, { maxElements: 2 }), /no segment/);
  assert.throws(() => probe(noSegment, { maxElements: 1 }), /more than 1 elements/);
});

test('a date is only read from DateUTC, and the earliest representable one is far in the past', () => {
  const info = (...k: Nd[]) => probe(seg(mst(0x1549a966, ...k))).info.date;
  assert.equal(info(el(0xec, Buffer.alloc(8))), undefined);
  assert.equal(info(el(0x7ba9, Buffer.alloc(8, 0x41))), undefined);
  const min = Buffer.alloc(8);
  min[0] = 0x80;
  assert.equal(info(el(0x4461, min)), new Date(Number(-(2n ** 63n) / 1_000_000n) + Date.UTC(2001, 0, 1)).toISOString());
  const max = Buffer.alloc(8, 0xff);
  max[0] = 0x7f;
  assert.equal(info(el(0x4461, max)), new Date(Number((2n ** 63n - 1n) / 1_000_000n) + Date.UTC(2001, 0, 1)).toISOString());
});

test('elements of the wrong kind inside a track, colour, audio or chapter are not mistaken for the right ones', () => {
  const stray = (n = 8) => el(0xec, Buffer.from([0x40, 0xe7, 0x70, 0x00, 0x00, 0x00, 0x00, 0x00].slice(0, n)));
  const colour = trackOf(num(0x83, 1), mst(0xe0, mst(0x55b0, num(0x55b2, 8), stray())));
  assert.equal(colour.colour!.mastering, false);
  const a = trackOf(num(0x83, 2), mst(0xe1, stray(8), stray(4), num(0x9f, 2)));
  assert.deepEqual([a.sampleRate, a.bitDepth, a.channels], [undefined, undefined, 2]);
  assert.equal(trackOf(num(0x83, 1), mst(0xe1, num(0x9f, 6))).layout, undefined);
  assert.equal(trackOf(num(0x83, 1), mst(0xe1, num(0x9f, 6))).channels, 6);
  // content encodings must sit inside a ContentEncoding
  assert.equal(trackOf(num(0x83, 1), mst(0x6d80, mst(0xec, mst(0x5035, num(0x47e1, 5))))).encrypted, false);
  assert.equal(trackOf(num(0x83, 1), mst(0x6d80, mst(0xec, mst(0x5034, num(0x4254, 3))))).compressed, false);
  // only a BlockAddIDType says what the mapping is
  assert.equal(trackOf(num(0x83, 1), mst(0x41e4, el(0xec, [0x64, 0x76, 0x63, 0x43]))).hdr, 'sdr');
  // other top-level children are not tracks, editions, tags or seeks, even when their bytes parse as one
  const track = encode(entry(num(0x83, 1), el(0x86, 'V_AV1')));
  assert.equal(probe(seg(mst(0x1654ae6b, el(0xec, track)))).tracks.length, 0);
  assert.equal(probe(seg(mst(0x1654ae6b, el(0xec, track.subarray(track[1]! & 0x80 ? 2 : 2))))).tracks.length, 0);
  const edition = encode(num(0x45bc, 5));
  assert.equal(probe(seg(mst(0x1043a770, el(0xec, edition)))).editions.length, 0);
  const tagBody = Buffer.concat([encode(el(0x45a3, 'N')), encode(el(0x4487, 'V'))]);
  assert.equal(probe(seg(mst(0x1254c367, el(0xec, encode(mst(0x67c8, ...[el(0x45a3, 'N'), el(0x4487, 'V')])))))).tags.length, 0);
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, el(0xec, tagBody))))).tags.length, 0);
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, mst(0x67c8, el(0x45a3, 'P'), el(0x4487, 'v'), el(0xec, tagBody)))))).tags.map((t) => t.name).join(), 'P');
  assert.equal(probe(seg(mst(0x1254c367, mst(0x7373, mst(0x63c0, el(0xec, [5]), num(0x68ca, 30)), mst(0x67c8, el(0x45a3, 'P'), el(0x4487, 'v')))))).tags[0]!.trackUid, undefined);
  const seekBody = Buffer.concat([encode(el(0x53ab, [0x16, 0x54, 0xae, 0x6b])), encode(num(0x53ac, 9))]);
  assert.deepEqual(probe(seg(mst(0x114d9b74, el(0xec, seekBody)))).seek, {});
  assert.deepEqual(probe(seg(mst(0x114d9b74, mst(0x4dbb, el(0x53ab, [0x16, 0x54, 0xae, 0x6b]), el(0xec, [0, 9]))))).seek, {});
});

test('chapter flags, a display with no string, and elements inside chapters that are not chapters', () => {
  const atom = (...k: Nd[]) => mst(0xb6, ...k);
  const ch = (...k: Nd[]) => probe(seg(mst(0x1043a770, mst(0x45b9, ...k)))).editions[0]!;
  const e = ch(num(0x45bd, 0), num(0x45db, 0), num(0x45dd, 0), atom(num(0x91, 0), num(0x98, 0), num(0x4598, 1), mst(0x80, el(0x437c, 'eng')), el(0xec, encode(atom(num(0x91, 5))))));
  assert.deepEqual([e.hidden, e.default, e.ordered], [false, false, false]);
  assert.deepEqual(e.chapters[0], { startMs: 0, hidden: false, enabled: true, titles: [{ text: '', language: 'eng' }], children: [] });
  const withVoid = ch(el(0xec, encode(atom(num(0x91, 5)))), atom(num(0x91, 0)));
  assert.equal(withVoid.chapters.length, 1);
  const disp = ch(atom(mst(0x80, el(0x85, 'T'), el(0xec, encode(el(0x437c, 'ger'))))));
  assert.equal(disp.chapters[0]!.titles[0]!.language, 'eng');
  // the display of a chapter nested as deep as the limit allows is cut, and says so
  const shallow = probe(seg(mst(0x1043a770, mst(0x45b9, atom(num(0x91, 0), mst(0x80, el(0x85, 'T')))))), { maxDepth: 4 });
  assert.match(joined(shallow), /nested too deeply/);
  assert.deepEqual(shallow.editions[0]!.chapters[0]!.titles, [{ text: '', language: 'eng' }]);
  const fits = probe(seg(mst(0x1043a770, mst(0x45b9, atom(num(0x91, 0), mst(0x80, el(0x85, 'T')))))), { maxDepth: 5 });
  assert.equal(joined(fits), '');
  assert.equal(fits.editions[0]!.chapters[0]!.titles[0]!.text, 'T');
});

test('tags with no name, attachments with no fields', () => {
  const st = (...k: Nd[]) => mst(0x67c8, ...k);
  assert.deepEqual(probe(seg(mst(0x1254c367, mst(0x7373, st(el(0x4487, 'orphan')))))).tags, []);
  assert.deepEqual(probe(seg(mst(0x1254c367, mst(0x7373, st(el(0x45a3, 'N'), el(0x4487, 'v'), st(el(0x4487, 'child-without-name'))))))).tags, [{ name: 'N', value: 'v' }]);
  assert.deepEqual(probe(seg(mst(0x1941a469, mst(0x61a7, num(0x46ae, 1))))).attachments, [{ name: '', mediaType: '', size: 0, cover: false, font: false }]);
});

test('a cut Cues element is not a warning; a cut Tracks element is', () => {
  const cues = Buffer.concat([Buffer.from([0x1c, 0x53, 0xbb, 0x6b]), sizeBytes(500)]);
  assert.equal(joined(probe(seg(mst(0x1549a966, num(0x2ad7b1, 5)), cues))), '');
  const tracks = Buffer.concat([Buffer.from([0x16, 0x54, 0xae, 0x6b]), sizeBytes(500)]);
  assert.match(joined(probe(seg(mst(0x1549a966, num(0x2ad7b1, 5)), tracks))), /Tracks runs past the end of what was read/);
  const unknown = Buffer.concat([Buffer.from([0xec]), sizeBytes(500)]);
  assert.match(joined(probe(seg(unknown))), /^ec runs past/);
});

test('a cluster with exactly sixteen bytes of data in hand gives no timecode, one more does', () => {
  const head = (extra: number) => Buffer.concat([EBML, Buffer.from(SEG), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x1f, 0x43, 0xb6, 0x75, 0x41, 0x00]), encode(num(0xe7, 9000, 2)), Buffer.alloc(extra)]);
  assert.equal(probe(head(12)).durationSec, undefined);
  assert.equal(probe(head(13)).durationSec, 9);
});

test('a cluster without a timecode leaves the last one standing', () => {
  const cl = (...k: Nd[]) => mst(0x1f43b675, ...k);
  const p = probe(seg(mst(0x1549a966, num(0x2ad7b1, 1_000_000, 3)), cl(num(0xe7, 100, 2)), cl(el(0xec, [0])), cl()));
  assert.equal(p.durationSec, 0.1);
  assert.equal(p.durationEstimated, true);
  assert.equal('firstCluster' in probe(seg(mst(0x1549a966, num(0x2ad7b1, 5)))), false);
});

test('Info and Tracks are listed as missing when the seek head names them and the buffer stops short', () => {
  const full = writeMatroska(base0());
  const whole = probe(full);
  const head = full.subarray(0, whole.seek.Info!);
  const p = probe(head);
  assert.deepEqual(p.missing, ['Info', 'Tracks']);
  assert.equal(p.needBytes, whole.seek.Tracks! + 1_048_576);
  assert.deepEqual(probe(head, { fileSize: full.length }).needBytes, full.length);
  // a seek head that points beyond a file that is all here asks for nothing more
  const sk = mst(0x114d9b74, mst(0x4dbb, el(0x53ab, [0x10, 0x43, 0xa7, 0x70]), num(0x53ac, 5_000_000, 4)));
  const f = seg(sk, mst(0x1549a966, num(0x2ad7b1, 5)));
  const q = probe(f, { fileSize: f.length });
  assert.deepEqual(q.missing, ['Chapters']);
  assert.equal(q.needBytes, undefined);
  assert.equal(probe(f).needBytes, f.length - f.length + (probe(f).seek.Chapters! + 1_048_576));
  assert.equal(probe(f, { fileSize: f.length + 1 }).needBytes, f.length + 1);
});

test('flat chapters sort by start, then by depth, whatever order the tree is walked in', () => {
  const ch = (startMs: number, text: string, children: any[] = []) => ({ startMs, titles: [{ text, language: 'eng' }], hidden: false, enabled: true, children });
  const tree = [ch(100, 'B', [ch(1000, 'C')]), ch(200, 'B2', [ch(300, 'X', [ch(1000, 'D')])]), ch(1000, 'A')];
  const flat = flatChapters({ editions: [{ hidden: false, default: true, ordered: false, chapters: tree }] } as never);
  assert.deepEqual(flat.map((c) => c.title), ['B', 'B2', 'X', 'A', 'C', 'D']);
  assert.deepEqual(flat.map((c) => c.depth), [0, 0, 1, 0, 1, 2]);
});

test('a preferred subtitle language is met by a forced track when that is all there is', () => {
  const t = (n: number, kind: string, o: Record<string, unknown> = {}) => ({ number: n, kind, codecId: 'x', codec: 'x', language: 'eng', enabled: true, default: false, forced: false, hearingImpaired: false, commentary: false, original: false, compressed: false, encrypted: false, ...o });
  const P = { tracks: [t(1, 'audio', { language: 'ger' }), t(2, 'subtitle', { forced: true }), t(3, 'subtitle', { forced: true, commentary: true, language: 'fre' })] } as never as Parameters<typeof defaultTracks>[0];
  assert.equal(defaultTracks(P, { subtitleLanguages: ['en'] }).subtitle?.number, 2);
  assert.equal(defaultTracks(P, { subtitleLanguages: ['fr'] }).subtitle, undefined);
});

test('the writer: a sizeBytes at the top of its range, no stray elements, and every seek position right', () => {
  assert.equal(sizeBytes(2 ** 57).length, 8);
  assert.equal(sizeBytes(2 ** 49).length, 8);
  const count = (buf: Buffer, needle: number[]) => { let n = 0; for (let i = buf.indexOf(Buffer.from(needle)); i >= 0; i = buf.indexOf(Buffer.from(needle), i + 1)) n++; return n; };
  const bare = writeMatroska({ tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS' }], clusters: [] });
  assert.equal(count(bare, [0x4d, 0xbb]), 2);
  assert.equal(count(bare, [0x44, 0x89]), 0);
  assert.equal(count(writeMatroska({ tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS' }], durationSec: 1 }), [0x44, 0x89]), 1);
  // the audio track has no video element, and a video track has no audio one
  const p = probe(writeMatroska({ tracks: [{ number: 1, kind: 'audio', codecId: 'A_OPUS', channels: 2 }, { number: 2, kind: 'video', codecId: 'V_AV1', width: 4, height: 2 }, { number: 3, kind: 'subtitle', codecId: 'S_TEXT/UTF8' }] }));
  assert.deepEqual([p.tracks[0]!.width, p.tracks[0]!.height, p.tracks[1]!.channels, p.tracks[1]!.sampleRate, p.tracks[2]!.width, p.tracks[2]!.channels], [undefined, undefined, undefined, undefined, undefined, undefined]);
  // with no clusters, parts written after the (absent) clusters are still found where the seek head says
  const t = writeMatroska({ ...base0(), clusters: [], trailing: true, tags: [{ name: 'A', value: 'b' }], chapters: [{ startMs: 0, titles: [{ text: 'x' }] }] });
  const q = probe(t);
  assert.equal(t.readUInt32BE(q.seek.Tags!), 0x1254c367);
  assert.equal(t.readUInt32BE(q.seek.Chapters!), 0x1043a770);
  assert.equal(q.seek.Cluster, undefined);
  assert.deepEqual(q.missing, []);
  // the attachment uids count up from 9000
  const a = writeMatroska({ ...base0(), attachments: [{ name: 'a', mediaType: 'x/y', data: Buffer.alloc(1) }, { name: 'b', mediaType: 'x/y', data: Buffer.alloc(1) }] });
  assert.equal(a.includes(Buffer.from([0x46, 0xae, 0x82, 0x23, 0x28])), true);
  assert.equal(a.includes(Buffer.from([0x46, 0xae, 0x82, 0x23, 0x29])), true);
});

test('cover art is an image whose name starts like a cover; absent fields are absent', () => {
  const af = (name: string, type: string): Nd => mst(0x61a7, el(0x466e, name), el(0x4660, type), el(0x465c, [1]));
  const p = probe(seg(mst(0x1941a469, af('cover.jpg', 'application/image/x'), af('myfolder.jpg', 'image/jpeg'), af('myfront.jpg', 'image/jpeg'), af('myposter.jpg', 'image/jpeg'), af('Folder.JPG', 'image/jpeg'), af('FRONT.png', 'image/png'), af('Poster.png', 'image/png'))));
  assert.deepEqual(p.attachments.map((a) => a.cover), [false, false, false, false, true, true, true]);
  const bare = probe(seg(mst(0x1549a966, num(0x2ad7b1, 5))));
  assert.equal('docTypeVersion' in probe(Buffer.concat([encode(mst(0x1a45dfa3, el(0x4282, 'matroska'))), Buffer.from(SEG), sizeBytes(0, 4)])), false);
  assert.equal(bare.docTypeVersion, 4);
  assert.equal('durationSec' in bare, false);
  assert.equal('firstCluster' in bare, false);
  assert.equal('needBytes' in bare, false);
  assert.equal(probe(writeMatroska({ tracks: base().tracks, durationSec: 3 })).docTypeVersion, 4);
});
