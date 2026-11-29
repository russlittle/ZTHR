import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Malformed, TagError, Unsupported, applyWrite, buildVorbisComment, commonTags, detect, editFields, formatGain, formatPeak, id3Genre, makePicture, parseGain, parsePeak, parseVorbisComment, planWrite, playbackGain, readTags, sniffImage } from './index.ts';

// ---------------------------------------------------------------- fixtures, built here by hand and not with the code under test

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const jpeg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
const AUDIO = Buffer.from(Array.from({ length: 300 }, (_, i) => (i === 0 ? 0xff : i === 1 ? 0xfb : (i * 7 + 3) & 255)));

const syncsafe = (n: number) => Buffer.from([(n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127]);
const be = (n: number) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const le = (n: number) => Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);

function frame(v: 3 | 4, id: string, data: Buffer, flags = 0): Buffer {
  return Buffer.concat([Buffer.from(id, 'latin1'), v === 4 ? syncsafe(data.length) : be(data.length), Buffer.from([flags >> 8, flags & 255]), data]);
}
const txt = (enc: number, s: string) => Buffer.concat([Buffer.from([enc]), enc === 1 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]) : enc === 3 ? Buffer.from(s, 'utf8') : Buffer.from(s, 'latin1')]);
function tag(v: 3 | 4, frames: Buffer[], o: { padding?: number; flags?: number } = {}): Buffer {
  const body = Buffer.concat([...frames, Buffer.alloc(o.padding ?? 0)]);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([v, 0, o.flags ?? 0]), syncsafe(body.length), body]);
}
const apic = (mime: string, type: number, desc: string, data: Buffer) => Buffer.concat([Buffer.from([0]), Buffer.from(mime, 'latin1'), Buffer.from([0, type]), Buffer.from(desc, 'latin1'), Buffer.from([0]), data]);
/** The unsynchronisation scheme, written out independently: a zero goes after every FF that is followed by E0 or more, or by zero. */
const unsyncBytes = (b: Buffer) => Buffer.from([...b].flatMap((x, i, a) => (x === 0xff && (i + 1 === a.length || a[i + 1]! >= 0xe0 || a[i + 1] === 0) ? [0xff, 0x00] : [x])));

function streaminfo(rate: number, ch: number, bps: number, total: number): Buffer {
  const v = (BigInt(rate) << 44n) | (BigInt(ch - 1) << 41n) | (BigInt(bps - 1) << 36n) | BigInt(total);
  const b = Buffer.alloc(34);
  b.writeUInt16BE(4096, 0);
  b.writeUInt16BE(4096, 2);
  b.writeBigUInt64BE(v, 10);
  return b;
}
const fblock = (last: boolean, type: number, data: Buffer) => Buffer.concat([Buffer.from([(last ? 0x80 : 0) | type, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255]), data]);
function flac(o: { comments?: string[]; padding?: number; extra?: Buffer[]; picture?: Buffer; total?: number } = {}): Buffer {
  const blocks: Buffer[] = [fblock(false, 0, streaminfo(44100, 2, 16, o.total ?? 441000))];
  const vc = Buffer.concat([le(5), Buffer.from('flacV'), le((o.comments ?? []).length), ...(o.comments ?? []).flatMap((c) => [le(Buffer.byteLength(c)), Buffer.from(c)])]);
  blocks.push(fblock(false, 4, vc));
  for (const e of o.extra ?? []) blocks.push(e);
  if (o.picture) blocks.push(fblock(false, 6, o.picture));
  blocks.push(fblock(true, 1, Buffer.alloc(o.padding ?? 0)));
  return Buffer.concat([Buffer.from('fLaC'), ...blocks, AUDIO]);
}
const flacPic = (type: number, mime: string, desc: string, data: Buffer) => Buffer.concat([be(type), be(mime.length), Buffer.from(mime), be(desc.length), Buffer.from(desc), be(1), be(1), be(24), be(0), be(data.length), data]);

const atom = (type: string, ...p: Buffer[]) => {
  const body = Buffer.concat(p);
  return Buffer.concat([be(8 + body.length), Buffer.from(type, 'latin1'), body]);
};
const adata = (type: number, payload: Buffer) => atom('data', be(type), be(0), payload);
const item = (name: string, ...d: Buffer[]) => atom(name, ...d);
const freeform = (key: string, value: string) => atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from(key)), adata(1, Buffer.from(value)));
const MARK = Buffer.from('<<<the audio samples>>>');
function mp4(o: { moovFirst: boolean; ilst?: Buffer[]; withMeta?: boolean }): Buffer {
  const ftyp = atom('ftyp', Buffer.from('M4A '), be(0), Buffer.from('M4A isom'));
  const mvhd = atom('mvhd', Buffer.from([0, 0, 0, 0]), be(0), be(0), be(1000), be(61_500), Buffer.alloc(80));
  const build = (off: number) => atom('moov', mvhd, atom('trak', atom('mdia', atom('minf', atom('stbl', atom('stco', be(0), be(1), be(off)))))), ...(o.withMeta === false ? [] : [atom('udta', atom('meta', be(0), atom('hdlr', be(0), be(0), Buffer.from('mdir'), Buffer.alloc(13)), atom('ilst', ...(o.ilst ?? []))))]));
  const mdat = atom('mdat', MARK);
  if (o.moovFirst) {
    const size = build(0).length;
    return Buffer.concat([ftyp, build(ftyp.length + size + 8), mdat]);
  }
  return Buffer.concat([ftyp, mdat, build(ftyp.length + 8)]);
}
function chunkOffset(file: Buffer): number {
  const i = file.indexOf('stco');
  return file.readUInt32BE(i + 12);
}

// ---------------------------------------------------------------- ID3

test('ID3v2.4: a hand-built tag reads back, with the syncsafe sizes', () => {
  const hex = '494433040000000000' + '0c' + '54495432' + '00000002' + '0000' + '0341';
  const file = Buffer.concat([Buffer.from(hex, 'hex'), AUDIO]);
  const r = readTags(file);
  assert.deepEqual([r.format, r.version, r.fields], ['id3', 'ID3v2.4', { TITLE: ['A'] }]);
  const sizes = Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'x'.repeat(200)))])]);
  assert.deepEqual(readTags(Buffer.concat([sizes, AUDIO])).fields.TITLE, ['x'.repeat(200)], 'a frame of 201 bytes has a size that needs two syncsafe bytes');
  assert.deepEqual([...syncsafe(257)], [0, 0, 2, 1]);
  assert.throws(() => readTags(Buffer.from('ID3\x04\x00\x00\x00\x00\x80\x00')), Malformed, 'a size with a high bit is not syncsafe');
});

test('ID3v2.3: encodings, multi-value text, track pairs, dates, genres and comments', () => {
  const t = tag(3, [
    frame(3, 'TIT2', txt(1, 'Café – 日本')),
    frame(3, 'TPE1', Buffer.concat([txt(0, 'Alice'), Buffer.from([0]), Buffer.from('Bob')])),
    frame(3, 'TALB', txt(0, 'The Album')),
    frame(3, 'TRCK', txt(0, '3/12')),
    frame(3, 'TPOS', txt(0, '1/2')),
    frame(3, 'TYER', txt(0, '2020')),
    frame(3, 'TDAT', txt(0, '1705')),
    frame(3, 'TCON', txt(0, '(17)Rock')),
    frame(3, 'COMM', Buffer.concat([Buffer.from([0]), Buffer.from('eng'), Buffer.from([0]), Buffer.from('nice')])),
    frame(3, 'COMM', Buffer.concat([Buffer.from([0]), Buffer.from('eng'), Buffer.from('iTunNORM'), Buffer.from([0]), Buffer.from('ignored')])),
    frame(3, 'TXXX', Buffer.concat([Buffer.from([0]), Buffer.from('REPLAYGAIN_TRACK_GAIN'), Buffer.from([0]), Buffer.from('-6.54 dB')])),
    frame(3, 'TXXX', Buffer.concat([Buffer.from([0]), Buffer.from('MusicBrainz Album Id'), Buffer.from([0]), Buffer.from('abc-123')])),
    frame(3, 'UFID', Buffer.concat([Buffer.from('http://musicbrainz.org'), Buffer.from([0]), Buffer.from('rec-1')])),
  ], { padding: 100 });
  const r = readTags(Buffer.concat([t, AUDIO]));
  assert.deepEqual(r.fields, {
    TITLE: ['Café – 日本'], ARTIST: ['Alice', 'Bob'], ALBUM: ['The Album'], TRACKNUMBER: ['3'], TRACKTOTAL: ['12'], DISCNUMBER: ['1'], DISCTOTAL: ['2'],
    DATE: ['2020-05-17'], GENRE: ['Rock'], COMMENT: ['nice'], REPLAYGAIN_TRACK_GAIN: ['-6.54 dB'], MUSICBRAINZ_ALBUMID: ['abc-123'], MUSICBRAINZ_TRACKID: ['rec-1'],
  });
  const c = commonTags(r.fields);
  assert.deepEqual([c.title, c.artists, c.track, c.disc, c.year, c.genres, c.replayGain, c.musicbrainz], ['Café – 日本', ['Alice', 'Bob'], { no: 3, of: 12 }, { no: 1, of: 2 }, 2020, ['Rock'], { trackGain: -6.54 }, { albumid: 'abc-123', trackid: 'rec-1' }]);
});

test('ID3v2.2 frames and ID3v1 trailers are read', () => {
  const f22 = (id: string, d: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([0, (d.length >> 8) & 255, d.length & 255]), d]);
  const body = Buffer.concat([f22('TT2', txt(0, 'Old Title')), f22('TP1', txt(0, 'Old Artist')), f22('PIC', Buffer.concat([Buffer.from([0]), Buffer.from('PNG'), Buffer.from([3]), Buffer.from([0]), PNG]))]);
  const file = Buffer.concat([Buffer.from('ID3'), Buffer.from([2, 0, 0]), syncsafe(body.length), body, AUDIO]);
  const r = readTags(file);
  assert.deepEqual([r.version, r.fields.TITLE, r.fields.ARTIST, r.pictures.map((p) => [p.type, p.mime, p.data.length])], ['ID3v2.2', ['Old Title'], ['Old Artist'], [[3, 'image/png', PNG.length]]]);
  assert.throws(() => applyWrite(file, { set: { TITLE: 'x' } }), Unsupported);
  const v1 = Buffer.alloc(128);
  v1.write('TAG', 0);
  v1.write('Song', 3);
  v1.write('Singer', 33);
  v1.write('Record', 63);
  v1.write('1999', 93);
  v1[125] = 0;
  v1[126] = 7;
  v1[127] = 17;
  const only = readTags(Buffer.concat([AUDIO, v1]));
  assert.deepEqual([only.version, only.fields], ['ID3v1', { TITLE: ['Song'], ARTIST: ['Singer'], ALBUM: ['Record'], DATE: ['1999'], TRACKNUMBER: ['7'], GENRE: ['Rock'] }]);
  const both = readTags(Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'v2 title'))]), AUDIO, v1]));
  assert.deepEqual([both.fields.TITLE, both.fields.ARTIST], [['v2 title'], ['Singer']], 'v2 wins, v1 fills what v2 lacks');
});

test('unsynchronisation is undone, so a JPEG cover with FF bytes comes out whole', () => {
  const img = jpeg(64, 32);
  const body = Buffer.concat([frame(3, 'TIT2', txt(0, 'T')), frame(3, 'APIC', apic('image/jpeg', 3, 'front', img))]);
  const raw = unsyncBytes(body);
  assert.ok(raw.length > body.length, 'the fixture really had bytes to protect');
  const file = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0x80]), syncsafe(raw.length), raw, AUDIO]);
  const r = readTags(file);
  assert.equal(r.fields.TITLE?.[0], 'T');
  assert.deepEqual([r.pictures.length, r.pictures[0]!.description, Buffer.from(r.pictures[0]!.data).equals(img)], [1, 'front', true]);
  assert.deepEqual(sniffImage(r.pictures[0]!.data), { mime: 'image/jpeg', width: 64, height: 32 });
});

test('writing ID3 keeps unmanaged frames, keeps the audio where it was when the tag fits, and grows it when not', () => {
  const priv = frame(4, 'PRIV', Buffer.concat([Buffer.from('owner@example.test'), Buffer.from([0, 1, 2, 3, 0xff, 0xfe])]));
  const popm = frame(4, 'POPM', Buffer.concat([Buffer.from('me@example.test'), Buffer.from([0, 196, 0, 0, 0, 5])]));
  const original = Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'Old')), priv, popm], { padding: 500 }), AUDIO]);
  const out = applyWrite(original, { set: { TITLE: 'A much better title', ARTIST: ['One', 'Two'], 'TRACKNUMBER': '4', TRACKTOTAL: '9' } });
  assert.equal(out.length, original.length, 'it fit in the padding');
  assert.ok(out.subarray(out.length - AUDIO.length).equals(AUDIO));
  assert.ok(out.includes(priv) && out.includes(popm), 'frames not managed here are byte for byte the same');
  const r = readTags(out);
  assert.deepEqual([r.fields.TITLE, r.fields.ARTIST, r.fields.TRACKNUMBER, r.fields.TRACKTOTAL], [['A much better title'], ['One', 'Two'], ['4'], ['9']]);
  const big = applyWrite(out, { set: { COMMENT: 'c'.repeat(3000) } });
  assert.ok(big.length > out.length);
  assert.ok(big.subarray(big.length - AUDIO.length).equals(AUDIO), 'the audio is untouched at the end');
  assert.equal(readTags(big).fields.COMMENT?.[0]?.length, 3000);
  assert.ok(big.includes(priv));
  const removed = applyWrite(big, { remove: ['comment', 'artist'] });
  assert.deepEqual([readTags(removed).fields.COMMENT, readTags(removed).fields.ARTIST], [undefined, undefined]);
  const fresh = applyWrite(AUDIO, { set: { TITLE: 'On a file with no tag' } });
  assert.deepEqual([detect(fresh), readTags(fresh).version, fresh.subarray(fresh.length - AUDIO.length).equals(AUDIO)], ['id3', 'ID3v2.4', true]);
  assert.deepEqual(applyWrite(out, { set: { TITLE: '' } }).includes('Old'), false);
});

test('an ID3v2.3 file stays v2.3 and non-Latin text is written as UTF-16 it can read back', () => {
  const original = Buffer.concat([tag(3, [frame(3, 'TIT2', txt(0, 'Old'))], { padding: 300 }), AUDIO]);
  const out = applyWrite(original, { set: { TITLE: '日本語', ALBUM: 'Plain', DATE: '2021-03-04', COMMENT: 'über', LYRICS: 'la la' } });
  const r = readTags(out);
  assert.deepEqual([r.version, r.fields.TITLE, r.fields.ALBUM, r.fields.DATE, r.fields.COMMENT, r.fields.LYRICS], ['ID3v2.3', ['日本語'], ['Plain'], ['2021-03-04'], ['über'], ['la la']]);
  assert.ok(out.includes(Buffer.from('TYER')) && out.includes(Buffer.from('TDAT')) && !out.includes(Buffer.from('TDRC')), 'v2.3 has no TDRC');
});

test('pictures: added, replaced and removed by type, and a wrong or broken image is refused', () => {
  const front = makePicture(jpeg(64, 32), { type: 3, description: 'front' });
  const back = makePicture(PNG, { type: 4 });
  let f = applyWrite(AUDIO, { pictures: { add: [front, back] } });
  assert.deepEqual(readTags(f).pictures.map((p) => [p.type, p.mime, p.description]), [[3, 'image/jpeg', 'front'], [4, 'image/png', '']]);
  f = applyWrite(f, { pictures: { removeTypes: [4] } });
  assert.deepEqual(readTags(f).pictures.map((p) => p.type), [3]);
  f = applyWrite(f, { pictures: { replace: [back] } });
  assert.deepEqual(readTags(f).pictures.map((p) => p.type), [4]);
  f = applyWrite(f, { pictures: { removeAll: true } });
  assert.equal(readTags(f).pictures.length, 0);
  assert.throws(() => makePicture(PNG, { mime: 'image/jpeg' }), /says image\/jpeg but is image\/png/);
  assert.throws(() => makePicture(Buffer.from('not an image')), /not a JPEG/);
  assert.throws(() => makePicture(Buffer.alloc(0)), /1 byte/);
  assert.throws(() => makePicture(PNG, { type: 21 }), /0 to 20/);
  assert.throws(() => applyWrite(AUDIO, { pictures: { add: [{ type: 3, mime: 'image/png', description: '', data: Buffer.from('junk') }] } }), TagError);
});

// ---------------------------------------------------------------- FLAC and Vorbis comments

test('Vorbis comments: names are case-insensitive, repeated, and the codec round-trips', () => {
  const b = buildVorbisComment('vendor 1.0', { TITLE: ['Song'], ARTIST: ['A', 'B'], DATE: ['2020'] });
  assert.deepEqual(parseVorbisComment(b), { vendor: 'vendor 1.0', fields: { TITLE: ['Song'], ARTIST: ['A', 'B'], DATE: ['2020'] } });
  const odd = Buffer.concat([le(1), Buffer.from('v'), le(3), le(9), Buffer.from('title=abc'), le(5), Buffer.from('nokey'), le(8), Buffer.from('=novalue')]);
  assert.deepEqual(parseVorbisComment(odd).fields, { TITLE: ['abc'] }, 'entries without a valid name are skipped');
  assert.throws(() => parseVorbisComment(Buffer.concat([le(100), Buffer.from('v')])), Malformed);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(2_000_000)])), /too many/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(1), le(50), Buffer.from('x=y')])), Malformed);
});

test('FLAC: tags, duration and cover art are read from the metadata blocks', () => {
  const file = flac({ comments: ['TITLE=Song', 'artist=Someone', 'ARTIST=Else', 'TRACKNUMBER=3/12', 'YEAR=1999', 'REPLAYGAIN_TRACK_GAIN=-6.54 dB', 'REPLAYGAIN_TRACK_PEAK=0.988553'], padding: 64, picture: flacPic(3, 'image/png', 'cover', PNG) });
  const r = readTags(file);
  assert.equal(r.format, 'flac');
  assert.deepEqual(r.audio, { sampleRate: 44100, channels: 2, bitsPerSample: 16, durationSec: 10 });
  assert.deepEqual(r.fields, { TITLE: ['Song'], ARTIST: ['Someone', 'Else'], TRACKNUMBER: ['3'], TRACKTOTAL: ['12'], DATE: ['1999'], REPLAYGAIN_TRACK_GAIN: ['-6.54 dB'], REPLAYGAIN_TRACK_PEAK: ['0.988553'] });
  assert.deepEqual(r.pictures.map((p) => [p.type, p.mime, p.description, p.data.length]), [[3, 'image/png', 'cover', PNG.length]]);
  assert.equal(detect(Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'x'))]), file])), 'flac', 'an ID3 tag in front of FLAC is skipped');
  assert.equal(readTags(Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'x'))]), file])).fields.TITLE?.[0], 'Song');
});

test('FLAC writes go into the padding so the audio does not move, and grow the file only when they must', () => {
  const original = flac({ comments: ['TITLE=Old'], padding: 4000, extra: [fblock(false, 3, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))] });
  const small = applyWrite(original, { set: { TITLE: 'New title', ARTIST: 'Someone' } });
  assert.equal(small.length, original.length, 'same size: it used the padding');
  assert.ok(small.subarray(small.length - AUDIO.length).equals(AUDIO));
  assert.ok(small.includes(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])), 'the seek table block is kept');
  assert.deepEqual([readTags(small).fields.TITLE, readTags(small).fields.ARTIST, readTags(small).audio.durationSec], [['New title'], ['Someone'], 10]);
  const bigJpeg = Buffer.concat([jpeg(64, 32), Buffer.alloc(6000, 0x55)]);
  const withArt = applyWrite(small, { pictures: { add: [makePicture(bigJpeg)] } });
  assert.ok(withArt.length > small.length, 'a cover does not fit in 4000 bytes of padding with the rest');
  assert.deepEqual(readTags(withArt).pictures.map((p) => [p.mime, p.data.length]), [['image/jpeg', bigJpeg.length]]);
  assert.ok(withArt.subarray(withArt.length - AUDIO.length).equals(AUDIO));
  const trimmed = applyWrite(withArt, { pictures: { removeAll: true }, remove: ['ARTIST'] });
  assert.equal(readTags(trimmed).pictures.length, 0);
  assert.equal(readTags(trimmed).fields.ARTIST, undefined);
  const last = trimmed.subarray(4);
  assert.ok((last[0]! & 0x7f) === 0, 'STREAMINFO is still first');
  assert.throws(() => applyWrite(original, { set: { 'BAD=NAME': 'x' } }), /bad field name/);
  assert.throws(() => applyWrite(original, { set: { TITLE: 'a\u0000b' } }), /NUL/);
});

// ---------------------------------------------------------------- MP4

const text = (name: string, s: string) => item(name, adata(1, Buffer.from(s)));
const ILST = [text('©nam', 'Song'), text('©ART', 'Artist'), text('©alb', 'Album'), text('aART', 'Album Artist'), text('©day', '2020-05-17'), item('trkn', adata(0, Buffer.from([0, 0, 0, 3, 0, 12, 0, 0]))), item('disk', adata(0, Buffer.from([0, 0, 0, 1, 0, 2]))), item('tmpo', adata(21, Buffer.from([0, 120]))), item('gnre', adata(0, Buffer.from([0, 18]))), item('cpil', adata(21, Buffer.from([1]))), freeform('REPLAYGAIN_TRACK_GAIN', '-6.54 dB'), freeform('MusicBrainz Track Id', 'trk-1'), item('covr', adata(14, PNG))];

test('MP4: iTunes atoms are read: text, pairs, tempo, genre numbers, freeform, cover and duration', () => {
  const r = readTags(mp4({ moovFirst: true, ilst: ILST }));
  assert.equal(r.format, 'mp4');
  assert.equal(r.audio.durationSec, 61.5);
  assert.deepEqual(r.fields, { TITLE: ['Song'], ARTIST: ['Artist'], ALBUM: ['Album'], ALBUMARTIST: ['Album Artist'], DATE: ['2020-05-17'], TRACKNUMBER: ['3'], TRACKTOTAL: ['12'], DISCNUMBER: ['1'], DISCTOTAL: ['2'], BPM: ['120'], GENRE: ['Rock'], REPLAYGAIN_TRACK_GAIN: ['-6.54 dB'], MUSICBRAINZ_TRACKID: ['trk-1'] });
  assert.deepEqual(r.pictures.map((p) => [p.mime, p.data.length]), [['image/png', PNG.length]]);
});

test('MP4 writes keep unknown atoms and fix the chunk offsets when the header moves the audio', () => {
  for (const moovFirst of [true, false]) {
    const original = mp4({ moovFirst, ilst: ILST });
    assert.ok(original.subarray(chunkOffset(original), chunkOffset(original) + MARK.length).equals(MARK), 'fixture: the offset points at the audio');
    const out = applyWrite(original, { set: { TITLE: 'A much longer title than before, to move things', COMPOSER: 'Composer', MUSICBRAINZ_ALBUMID: 'alb-9' }, remove: ['ALBUMARTIST'], pictures: { removeAll: true } });
    const r = readTags(out);
    assert.deepEqual([r.fields.TITLE, r.fields.COMPOSER, r.fields.MUSICBRAINZ_ALBUMID, r.fields.ALBUMARTIST, r.fields.TRACKNUMBER, r.fields.REPLAYGAIN_TRACK_GAIN, r.pictures.length, r.audio.durationSec], [['A much longer title than before, to move things'], ['Composer'], ['alb-9'], undefined, ['3'], ['-6.54 dB'], 0, 61.5]);
    assert.ok(out.subarray(chunkOffset(out), chunkOffset(out) + MARK.length).equals(MARK), `chunk offset still points at the audio (moov ${moovFirst ? 'first' : 'last'})`);
    assert.ok(out.includes(item('cpil', adata(21, Buffer.from([1])))), 'an atom this block does not manage is kept byte for byte');
    assert.equal(moovFirst ? out.length !== original.length : true, true);
  }
});

test('MP4 with no tag area gets one, and a cover is stored with the right type', () => {
  const bare = mp4({ moovFirst: true, withMeta: false });
  assert.deepEqual(readTags(bare).fields, {});
  const out = applyWrite(bare, { set: { TITLE: 'Fresh', TRACKNUMBER: '2', TRACKTOTAL: '8' }, pictures: { add: [makePicture(jpeg(64, 32))] } });
  const r = readTags(out);
  assert.deepEqual([r.fields.TITLE, r.fields.TRACKNUMBER, r.fields.TRACKTOTAL, r.pictures[0]!.mime], [['Fresh'], ['2'], ['8'], 'image/jpeg']);
  assert.ok(out.subarray(chunkOffset(out), chunkOffset(out) + MARK.length).equals(MARK));
});

// ---------------------------------------------------------------- the rest

test('ReplayGain text is parsed and written in its usual form, and the playback gain respects peaks', () => {
  assert.deepEqual(['-6.54 dB', '+3.2dB', '−6.54', '0', 'loud'].map(parseGain), [-6.54, 3.2, -6.54, 0, undefined]);
  assert.equal(parseGain('999 dB'), undefined);
  assert.deepEqual([parsePeak('0.988553'), parsePeak('-1'), parsePeak('x')], [0.988553, undefined, undefined]);
  assert.deepEqual([formatGain(-6.5), formatGain(3), formatPeak(0.5)], ['-6.50 dB', '3.00 dB', '0.500000']);
  const f = { REPLAYGAIN_TRACK_GAIN: ['-6.00 dB'], REPLAYGAIN_ALBUM_GAIN: ['-3.00 dB'], REPLAYGAIN_TRACK_PEAK: ['0.9'], REPLAYGAIN_ALBUM_PEAK: ['0.5'] };
  const t = playbackGain(f);
  assert.deepEqual([t.source, t.db, t.clipped], ['track', -6, false]);
  assert.ok(Math.abs(t.linear - 10 ** (-6 / 20)) < 1e-12);
  assert.equal(playbackGain(f, { mode: 'album' }).db, -3);
  const loud = playbackGain({ REPLAYGAIN_TRACK_GAIN: ['+6.00 dB'], REPLAYGAIN_TRACK_PEAK: ['0.9'] });
  assert.deepEqual([loud.clipped, Math.round(loud.linear * 1e6) / 1e6], [true, Math.round((1 / 0.9) * 1e6) / 1e6]);
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['+6.00 dB'], REPLAYGAIN_TRACK_PEAK: ['0.9'] }, { preventClipping: false }).clipped, false);
  assert.deepEqual([playbackGain({}).source, playbackGain({}, { fallbackDb: -8, preampDb: 2 }).db], ['none', -6]);
  assert.equal(playbackGain({ REPLAYGAIN_ALBUM_GAIN: ['-3.00 dB'] }).source, 'album', 'a track with only album gain uses it');
});

test('images are recognised by their bytes, with their size', () => {
  assert.deepEqual(sniffImage(PNG), { mime: 'image/png', width: 1, height: 1 });
  assert.deepEqual(sniffImage(jpeg(640, 480)), { mime: 'image/jpeg', width: 640, height: 480 });
  assert.deepEqual(sniffImage(Buffer.concat([Buffer.from('GIF89a'), Buffer.from([10, 0, 20, 0])])), { mime: 'image/gif', width: 10, height: 20 });
  const webp = Buffer.concat([Buffer.from('RIFF'), le(22), Buffer.from('WEBPVP8X'), le(10), Buffer.from([0, 0, 0, 0]), Buffer.from([99, 0, 0]), Buffer.from([49, 0, 0]), Buffer.alloc(4)]);
  assert.deepEqual(sniffImage(webp), { mime: 'image/webp', width: 100, height: 50 });
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0x00])), undefined);
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), undefined, 'SVG is not accepted as cover art');
  assert.equal(sniffImage(Buffer.alloc(0)), undefined);
});

test('genres from ID3 numbers and parentheses', () => {
  assert.deepEqual(id3Genre('(17)'), ['Rock']);
  assert.deepEqual(id3Genre('(17)(13)'), ['Rock', 'Pop']);
  assert.deepEqual(id3Genre('(17)Hard Rock Revival'), ['Rock', 'Hard Rock Revival']);
  assert.deepEqual(id3Genre('13'), ['Pop']);
  assert.deepEqual(id3Genre('(RX)'), ['Remix']);
  assert.deepEqual(id3Genre('Shoegaze'), ['Shoegaze']);
  assert.deepEqual(id3Genre('(250)'), ['(250)']);
});

test('a plan says what a write would do before it does it', () => {
  const original = Buffer.concat([tag(4, [frame(4, 'TIT2', txt(3, 'Old'))], { padding: 500 }), AUDIO]);
  const p = planWrite(original, { set: { TITLE: 'New', ARTIST: 'Someone' }, remove: ['ALBUM'] });
  assert.deepEqual([p.format, p.inPlace, p.bytesBefore, p.bytesAfter, p.fieldsChanged, p.picturesBefore, p.picturesAfter], ['id3', true, original.length, original.length, ['ARTIST', 'TITLE'], 0, 0]);
  const q = planWrite(original, { pictures: { add: [makePicture(jpeg(640, 480))] } });
  assert.deepEqual([q.picturesAfter, q.fieldsChanged], [1, []]);
  const f = planWrite(flac({ comments: ['TITLE=Old'], padding: 20 }), { set: { COMMENT: 'x'.repeat(100) } });
  assert.deepEqual([f.format, f.inPlace], ['flac', false]);
});

test('truncated and hostile files fail with a clear error, not a crash or a wild read', () => {
  const good = flac({ comments: ['TITLE=x'], padding: 10 });
  for (let n = 4; n < 60; n += 7) assert.throws(() => readTags(good.subarray(0, n)), Malformed, `cut at ${n}`);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x80, 0xff, 0xff, 0xff]), Buffer.alloc(8)])), Malformed, 'a block claiming 16 MiB');
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), fblock(true, 1, Buffer.alloc(34))])), /STREAMINFO/);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), syncsafe(5000), Buffer.alloc(20)])), /runs past/);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('ID3'), Buffer.from([9, 0, 0]), syncsafe(10), Buffer.alloc(20)])), Unsupported);
  const lying = Buffer.concat([tag(4, [Buffer.concat([Buffer.from('TIT2'), syncsafe(9000), Buffer.from([0, 0]), txt(3, 'abc')])]), AUDIO]);
  assert.deepEqual(readTags(lying).fields, {}, 'a frame that claims more than the tag holds ends the parse');
  const m = mp4({ moovFirst: true, ilst: ILST });
  const bad = Buffer.from(m);
  bad.writeUInt32BE(0x7fffffff, 20 + 8);
  assert.throws(() => readTags(bad), Malformed);
  assert.throws(() => readTags(m.subarray(0, 30)), Malformed);
  let deep = atom('free');
  for (let i = 0; i < 30; i++) deep = atom('trak', deep);
  assert.throws(() => applyWrite(Buffer.concat([atom('ftyp', Buffer.from('M4A '), be(0)), atom('moov', deep), atom('mdat', MARK)]), { set: { TITLE: 'x' } }), /nested too deeply/);
  assert.throws(() => readTags(Buffer.from('OggS\u0000\u0002')), /Ogg/);
  assert.throws(() => readTags(Buffer.from('random bytes that are not audio')), Unsupported);
  assert.throws(() => applyWrite(Buffer.from('OggS....'), { set: { TITLE: 'x' } }), /cannot be written/);
  assert.equal(detect(Buffer.alloc(0)), 'unknown');
  assert.throws(() => applyWrite(AUDIO, { set: { ['a'.repeat(65)]: 'x' } }), /bad field name/);
});

test('UTF-16 big-endian text of odd length reads as a clear result, not a RangeError', () => {
  for (const v of [3, 4] as const) {
    // encoding 2 (UTF-16BE, no BOM), "AB" and then one stray byte
    const be16 = Buffer.concat([Buffer.from([2, 0, 0x41, 0, 0x42]), Buffer.from([0x00])]);
    const r = readTags(Buffer.concat([tag(v, [frame(v, 'TIT2', be16)]), AUDIO]));
    assert.deepEqual(r.fields.TITLE, ['AB'], `v2.${v}: the stray byte is dropped`);
    // encoding 1 with a big-endian BOM and the same stray byte
    const bom = Buffer.concat([Buffer.from([1, 0xfe, 0xff, 0, 0x43, 0, 0x44]), Buffer.from([0x00])]);
    assert.deepEqual(readTags(Buffer.concat([tag(v, [frame(v, 'TPE1', bom)]), AUDIO])).fields.ARTIST, ['CD'], `v2.${v}: BOM form`);
    // an odd-length body with nothing else in it
    assert.deepEqual(readTags(Buffer.concat([tag(v, [frame(v, 'TALB', Buffer.from([2, 0x41]))]), AUDIO])).fields, {}, `v2.${v}: one byte of UTF-16 is no text`);
  }
});

test('an unknown text encoding is a Malformed error, never a crash', () => {
  assert.throws(() => readTags(Buffer.concat([tag(4, [frame(4, 'TIT2', Buffer.from([9, 0x41]))]), AUDIO])), /unknown text encoding 9/);
});

test('a tag that would grow past the 64 MiB the reader accepts is refused on writing, not written with a wrapped size', () => {
  const big = Buffer.concat([PNG.subarray(0, 24), Buffer.alloc(16 * 1024 * 1024 - 24)]);
  assert.equal(big.length, 16 * 1024 * 1024);
  const pic = makePicture(big);
  assert.throws(() => applyWrite(AUDIO, { pictures: { add: [pic, pic, pic, pic] } }), /larger than 64 MiB/);
  // three of them still fit and read back
  const out = applyWrite(AUDIO, { pictures: { add: [pic, pic, pic] } });
  assert.equal(readTags(out).pictures.length, 3);
});

// ---------------------------------------------------------------- ReplayGain, field model and pictures: boundaries

test('parseGain and parsePeak: the exact forms accepted, the limits, and nothing around them', () => {
  assert.equal(parseGain(undefined), undefined);
  assert.equal(parseGain('12'), 12);
  assert.equal(parseGain('100'), 100);
  assert.equal(parseGain('-100.0 dB'), -100);
  assert.equal(parseGain('100.01'), undefined);
  assert.equal(parseGain('+3.2dB'), 3.2);
  assert.equal(parseGain('  −6.54  DB '), -6.54);
  for (const bad of ['x6', '6x', '6 dB x', '', 'dB', '--6', '6.', '.5', '1 2', '6 dBx']) assert.equal(parseGain(bad), undefined, bad);
  assert.equal(parsePeak(undefined), undefined);
  assert.equal(parsePeak('0'), 0);
  assert.equal(parsePeak('12'), 12);
  assert.equal(parsePeak('12.5'), 12.5);
  assert.equal(parsePeak(' 0.5 '), 0.5);
  assert.equal(parsePeak('99.999999'), 99.999999);
  for (const bad of ['100', '100.0', '-1', 'x1', '1x', '1.', '.5', '1.2.3', '', 'NaN', '1e2']) assert.equal(parsePeak(bad), undefined, bad);
  assert.equal(formatGain(-6.5), '-6.50 dB');
  assert.equal(formatPeak(0.5), '0.500000');
});

test('playbackGain: album and track order, fallbacks, pre-amp, and clipping only when the peak would be exceeded', () => {
  const f = { REPLAYGAIN_TRACK_GAIN: ['-6 dB'], REPLAYGAIN_TRACK_PEAK: ['0.5'], REPLAYGAIN_ALBUM_GAIN: ['+6.02 dB'], REPLAYGAIN_ALBUM_PEAK: ['0.9'] };
  const t = playbackGain(f);
  assert.deepEqual([t.source, t.db, t.clipped], ['track', -6, false]);
  const a = playbackGain(f, { mode: 'album' });
  assert.equal(a.source, 'album');
  assert.equal(a.clipped, true, 'the album gain of +6 dB on a 0.9 peak would clip');
  assert.ok(Math.abs(a.linear - 1 / 0.9) < 1e-12, 'held at 1 / peak, so the album peak (not the track peak) is what limits it');
  assert.equal(a.db, Math.round(20 * Math.log10(1 / 0.9) * 100) / 100);
  assert.equal(playbackGain(f, { mode: 'album', preventClipping: false }).clipped, false);
  // album mode falls back to the track values, and track mode to the album values
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['-3 dB'] }, { mode: 'album' }).source, 'track');
  assert.equal(playbackGain({ REPLAYGAIN_ALBUM_GAIN: ['-3 dB'] }).source, 'album');
  assert.deepEqual(playbackGain({}), { db: 0, linear: 1, clipped: false, source: 'none' });
  assert.equal(playbackGain({}, { fallbackDb: -4, preampDb: -2 }).db, -6);
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['-4 dB'] }, { preampDb: 1 }).db, -3);
  // a peak of exactly 1 at 0 dB is not "over" so it is not clipped; a zero peak never clips
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['0 dB'], REPLAYGAIN_TRACK_PEAK: ['1'] }).clipped, false);
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['20 dB'], REPLAYGAIN_TRACK_PEAK: ['0'] }).clipped, false);
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['20 dB'] }).clipped, false, 'no peak, no limit');
  assert.equal(playbackGain({ REPLAYGAIN_TRACK_GAIN: ['0.1 dB'], REPLAYGAIN_TRACK_PEAK: ['1'] }).clipped, true);
});

test('commonTags: every field, the alternatives, and an empty set that has no stray keys', () => {
  assert.deepEqual(commonTags({}), { artists: [], composers: [], genres: [], track: {}, disc: {}, musicbrainz: {}, replayGain: {} });
  const all = commonTags({
    TITLE: ['T'], ARTIST: ['A', 'B'], ALBUM: ['Al'], ALBUMARTIST: ['AA'], COMPOSER: ['C'], GENRE: ['G', 'H'], TRACKNUMBER: ['2'], TRACKTOTAL: ['9'], DISCNUMBER: ['1'], DISCTOTAL: ['3'],
    DATE: ['2020-05'], COMMENT: ['cm'], LYRICS: ['ly'], BPM: ['128'], ISRC: ['US123'], MUSICBRAINZ_TRACKID: ['t1'], MUSICBRAINZ_EMPTY: [''], REPLAYGAIN_TRACK_GAIN: ['-1 dB'], REPLAYGAIN_TRACK_PEAK: ['0.5'], REPLAYGAIN_ALBUM_GAIN: ['-2 dB'], REPLAYGAIN_ALBUM_PEAK: ['0.6'],
  });
  assert.deepEqual(all, {
    title: 'T', artists: ['A', 'B'], album: 'Al', albumArtist: 'AA', composers: ['C'], genres: ['G', 'H'], track: { no: 2, of: 9 }, disc: { no: 1, of: 3 }, date: '2020-05', year: 2020,
    comment: 'cm', lyrics: 'ly', bpm: 128, isrc: 'US123', musicbrainz: { trackid: 't1' }, replayGain: { trackGain: -1, trackPeak: 0.5, albumGain: -2, albumPeak: 0.6 },
  });
  assert.deepEqual(commonTags({ TOTALTRACKS: ['10'], TOTALDISCS: ['2'], YEAR: ['1999'] }), { artists: [], composers: [], genres: [], track: { of: 10 }, disc: { of: 2 }, date: '1999', year: 1999, musicbrainz: {}, replayGain: {} });
  // a total inside the number wins over the separate field; zero, negative and fractional totals are ignored
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3/12'], TRACKTOTAL: ['99'] }).track, { no: 3, of: 12 });
  for (const bad of ['0', '-4', '2.5', 'x', '']) assert.deepEqual(commonTags({ TRACKNUMBER: ['1'], TRACKTOTAL: [bad], DISCNUMBER: ['1'], DISCTOTAL: [bad] }).track, { no: 1 }, bad);
  assert.deepEqual(commonTags({ DISCNUMBER: ['1'], DISCTOTAL: ['0'] }).disc, { no: 1 });
  assert.deepEqual(commonTags({ DISCNUMBER: ['2/5'], DISCTOTAL: ['9'] }).disc, { no: 2, of: 5 });
  assert.deepEqual(commonTags({ TRACKNUMBER: [' 3 / 12 '] }).track, { no: 3, of: 12 });
  assert.deepEqual(commonTags({ TRACKNUMBER: ['/12'] }).track, { of: 12 });
  assert.deepEqual(commonTags({ TRACKNUMBER: ['x'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3/x'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['0'] }).track, { no: 0 });
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3/0'] }).track, { no: 3, of: 0 });
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3 x'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['x 3'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3 / x'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3/12 x'] }).track, {});
  assert.deepEqual(commonTags({ TRACKNUMBER: ['3/123456'] }).track, { no: 3, of: 123456 });
  assert.deepEqual(commonTags({ TRACKNUMBER: ['12'] }).track, { no: 12 });
  // year needs four digits at the start of the date
  assert.equal(commonTags({ DATE: ['20'] }).year, undefined);
  assert.equal(commonTags({ DATE: ['x2020'] }).year, undefined);
  assert.equal(commonTags({ DATE: ['2020-05-17'] }).year, 2020);
  assert.equal(commonTags({ DATE: [''] }).year, undefined);
  // BPM must be positive and numeric
  for (const bad of ['0', '-5', 'fast', '']) assert.equal('bpm' in commonTags({ BPM: [bad] }), false, bad);
  assert.equal(commonTags({ BPM: ['0.5'] }).bpm, 0.5);
  assert.equal(commonTags({ DATE: ['2001'], YEAR: ['1999'] }).date, '2001', 'DATE before YEAR');
});

test('editFields: set, replace, remove, empty values, names and NULs', () => {
  const base = { TITLE: ['a'], ARTIST: ['x', 'y'] };
  const before = JSON.stringify(base);
  assert.deepEqual(editFields(base, { set: { title: 'b', album: ['c', '', 'd'], genre: '', comment: [] }, remove: ['artist', 'nothing'] }), { TITLE: ['b'], ALBUM: ['c', 'd'] });
  assert.equal(JSON.stringify(base), before, 'the input is not changed');
  assert.deepEqual(editFields(base, {}), base);
  assert.notEqual(editFields(base, {}).ARTIST, base.ARTIST, 'values are copied');
  assert.deepEqual(editFields(base, { set: { TITLE: '' } }), { ARTIST: ['x', 'y'] });
  assert.deepEqual(editFields(base, { set: { TITLE: ['', ''] } }), { ARTIST: ['x', 'y'] });
  assert.deepEqual(editFields(base, { set: { TITLE: 'q' }, remove: ['TITLE'] }), { ARTIST: ['x', 'y'], TITLE: ['q'] }, 'removal is done before setting');
  assert.throws(() => editFields(base, { set: { TITLE: 'a\u0000b' } }), /TITLE contains a NUL/);
  assert.throws(() => editFields(base, { set: { TITLE: ['ok', 'a\u0000b'] } }), TagError);
  const long = 'N'.repeat(60) + '=';
  assert.throws(() => editFields(base, { remove: [long] }), (e: Error) => e instanceof TagError && e.message === `bad field name ${JSON.stringify('N'.repeat(40))}`);
  for (const bad of ['', 'a=b', 'a\nb', 'é', 'x'.repeat(65), '~']) assert.throws(() => editFields(base, { set: { [bad]: 'v' } }), /bad field name/, JSON.stringify(bad));
  assert.deepEqual(Object.keys(editFields({}, { set: { ['x'.repeat(64)]: 'v', ' ': 'sp', '}': 'b', '<': 'lt', '>': 'gt' } })).length, 5);
});

// ---------------------------------------------------------------- image sniffing and pictures

const png = (w: number, h: number, total = 33) => {
  const b = Buffer.alloc(Math.max(total, 24));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b.subarray(0, total);
};
const gif = (w: number, h: number, sig = 'GIF89a') => {
  const b = Buffer.alloc(10);
  b.write(sig, 0, 'latin1');
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
};
const webp = (kind: string, fill: (b: Buffer) => void, total = 30) => {
  const b = Buffer.alloc(total);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(total - 8, 4);
  b.write('WEBP', 8, 'latin1');
  b.write(kind, 12, 'latin1');
  fill(b);
  return b;
};
const seg = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
const sof = (marker: number, w: number, h: number) => seg(marker, Buffer.from([8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]));
const SOI = Buffer.from([0xff, 0xd8]);

test('sniffImage: PNG, GIF, WebP in its three forms, and JPEG with its markers, with their sizes and the shortest valid lengths', () => {
  assert.deepEqual(sniffImage(png(640, 480)), { mime: 'image/png', width: 640, height: 480 });
  assert.deepEqual(sniffImage(png(1, 2, 24)), { mime: 'image/png', width: 1, height: 2 }, 'the shortest PNG header');
  assert.equal(sniffImage(png(1, 2, 23)), undefined);
  const noIhdr = png(5, 5);
  noIhdr.write('IDAT', 12, 'latin1');
  assert.equal(sniffImage(noIhdr), undefined);
  const badSig = png(5, 5);
  badSig[1] = 0x51;
  assert.equal(sniffImage(badSig), undefined);
  assert.deepEqual(sniffImage(gif(300, 200)), { mime: 'image/gif', width: 300, height: 200 });
  assert.deepEqual(sniffImage(gif(3, 4, 'GIF87a')), { mime: 'image/gif', width: 3, height: 4 });
  assert.equal(sniffImage(gif(3, 4, 'GIF88a')), undefined);
  assert.equal(sniffImage(Buffer.concat([Buffer.from('x'), gif(3, 4)]).subarray(0, 10)), undefined, 'GIF must start the data');
  assert.equal(sniffImage(Buffer.concat([gif(3, 4), Buffer.from('zz')]).subarray(0, 11)) !== undefined, true, 'trailing data after the header is fine');
  assert.equal(sniffImage(gif(3, 4).subarray(0, 9)), undefined);
  assert.equal(sniffImage(Buffer.concat([Buffer.from('GIF89a'), Buffer.from('zzzz')]).subarray(0, 6)), undefined);
  assert.deepEqual(sniffImage(webp('VP8X', (b) => { b[24] = 0x03; b[25] = 0x02; b[26] = 0x01; b[27] = 0x06; b[28] = 0x05; b[29] = 0x04; })), { mime: 'image/webp', width: 1 + 0x010203, height: 1 + 0x040506 });
  assert.deepEqual(sniffImage(webp('VP8 ', (b) => { b.writeUInt16LE(0x4000 | 321, 26); b.writeUInt16LE(0x8000 | 123, 28); })), { mime: 'image/webp', width: 321, height: 123 });
  const vp8l = webp('VP8L', (b) => b.writeUInt32LE(99 | (49 << 14), 21));
  assert.deepEqual(sniffImage(vp8l), { mime: 'image/webp', width: 100, height: 50 });
  assert.equal(sniffImage(webp('VP8?', () => undefined)), undefined, 'an unknown WebP chunk');
  assert.equal(sniffImage(webp('VP8X', () => undefined, 29)), undefined, 'too short for a WebP header');
  const notWebp = webp('VP8X', () => undefined);
  notWebp.write('WEBX', 8, 'latin1');
  assert.equal(sniffImage(notWebp), undefined);
  const notRiff = webp('VP8X', () => undefined);
  notRiff.write('RIFX', 0, 'latin1');
  assert.equal(sniffImage(notRiff), undefined);
  // JPEG
  assert.deepEqual(sniffImage(Buffer.concat([SOI, sof(0xc0, 640, 480)])), { mime: 'image/jpeg', width: 640, height: 480 });
  assert.deepEqual(sniffImage(Buffer.concat([SOI, sof(0xc2, 10, 20)])), { mime: 'image/jpeg', width: 10, height: 20 }, 'progressive');
  assert.deepEqual(sniffImage(Buffer.concat([SOI, sof(0xcf, 10, 20)])), { mime: 'image/jpeg', width: 10, height: 20 });
  assert.deepEqual(sniffImage(Buffer.concat([SOI, seg(0xe0, Buffer.alloc(14)), seg(0xc4, Buffer.alloc(20)), sof(0xc1, 7, 8)])), { mime: 'image/jpeg', width: 7, height: 8 }, 'a DHT (c4) segment is not a frame header');
  for (const notSof of [0xc4, 0xc8, 0xcc]) assert.equal(sniffImage(Buffer.concat([SOI, sof(notSof, 7, 8)])), undefined, notSof.toString(16));
  assert.equal(sniffImage(Buffer.concat([SOI, sof(0xbf, 7, 8)])), undefined, 'bf is below the frame markers');
  assert.equal(sniffImage(Buffer.concat([SOI, sof(0xd0, 7, 8)])), undefined, 'd0 is above them');
  assert.deepEqual(sniffImage(Buffer.concat([SOI, Buffer.from([0xff, 0xff, 0xff]), sof(0xc0, 5, 6)])), { mime: 'image/jpeg', width: 5, height: 6 }, 'fill bytes');
  assert.deepEqual(sniffImage(Buffer.concat([SOI, Buffer.from([0xff, 0xd0, 0xff, 0xd7, 0xff, 0x01, 0xff, 0xd8]), sof(0xc0, 5, 6)])), { mime: 'image/jpeg', width: 5, height: 6 }, 'standalone markers carry no length');
  assert.equal(sniffImage(Buffer.concat([SOI, Buffer.from([0x00, 0x00]), sof(0xc0, 5, 6)])), undefined, 'a byte that is not a marker');
  assert.equal(sniffImage(Buffer.concat([SOI, Buffer.from([0xff, 0xe0, 0x00, 0x01, 0, 0])])), undefined, 'a segment length under 2');
  assert.equal(sniffImage(Buffer.concat([SOI, Buffer.from([0xff, 0xe0, 0x00, 0x02]), sof(0xc0, 5, 6)])) !== undefined, true, 'a segment of length 2 is empty and legal');
  const f = sof(0xc0, 5, 6);
  assert.equal(sniffImage(Buffer.concat([SOI, f.subarray(0, 8)])), undefined, 'frame header cut short');
  assert.deepEqual(sniffImage(Buffer.concat([SOI, f.subarray(0, 9)])), { mime: 'image/jpeg', width: 5, height: 6 }, 'the least that holds the sizes');
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff])), undefined);
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), undefined);
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xff])), undefined, 'fill bytes to the end');
  assert.equal(sniffImage(Buffer.from([0x00, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 5, 1, 1, 0x11, 0])), undefined);
  assert.equal(sniffImage(Buffer.from([0xff, 0xd9, 0xff, 0xc0, 0, 11, 8, 0, 6, 0, 5, 1, 1, 0x11, 0])), undefined);
  assert.equal(sniffImage(Buffer.from('not an image at all, only text')), undefined);
  assert.equal(sniffImage(new Uint8Array(0)), undefined);
  // a view into a larger buffer is read from its own start
  const big = Buffer.concat([Buffer.alloc(5), png(9, 8)]);
  assert.deepEqual(sniffImage(new Uint8Array(big.buffer, big.byteOffset + 5, 33)), { mime: 'image/png', width: 9, height: 8 });
});

test('makePicture: sizes, types and the claimed mime are all checked', () => {
  const p = makePicture(png(4, 4), { description: 'd' });
  assert.deepEqual([p.type, p.mime, p.description], [3, 'image/png', 'd']);
  assert.equal(makePicture(png(4, 4)).description, '');
  for (const type of [0, 20, 7]) assert.equal(makePicture(png(4, 4), { type }).type, type);
  for (const type of [-1, 21, 1.5, Number.NaN]) assert.throws(() => makePicture(png(4, 4), { type }), /a picture type is 0 to 20/, String(type));
  assert.throws(() => makePicture(png(0, 4)), /the image has no size/);
  assert.throws(() => makePicture(png(4, 0)), /the image has no size/);
  assert.throws(() => makePicture(png(0, 0)), /the image has no size/);
  assert.equal(makePicture(png(1, 1)).data.length, 33);
  assert.throws(() => makePicture(new Uint8Array(0)), /1 byte to 16 MiB/);
  assert.throws(() => makePicture(Buffer.from('plain text')), /not a JPEG, PNG, GIF or WebP/);
  assert.throws(() => makePicture(png(4, 4), { mime: 'image/jpeg' }), /says image\/jpeg but is image\/png/);
  assert.equal(makePicture(png(4, 4), { mime: 'image/png' }).mime, 'image/png');
  const max = Buffer.alloc(16 * 1024 * 1024);
  png(2, 2).copy(max);
  assert.equal(makePicture(max).data.length, 16 * 1024 * 1024, 'exactly 16 MiB is allowed');
  assert.throws(() => makePicture(Buffer.concat([max, Buffer.from([0])])), /1 byte to 16 MiB/);
});

// ---------------------------------------------------------------- Vorbis comments, genres

const GENRE_LIST = 'Blues|Classic Rock|Country|Dance|Disco|Funk|Grunge|Hip-Hop|Jazz|Metal|New Age|Oldies|Other|Pop|R&B|Rap|Reggae|Rock|Techno|Industrial|Alternative|Ska|Death Metal|Pranks|Soundtrack|Euro-Techno|Ambient|Trip-Hop|Vocal|Jazz+Funk|Fusion|Trance|Classical|Instrumental|Acid|House|Game|Sound Clip|Gospel|Noise|Alternative Rock|Bass|Soul|Punk|Space|Meditative|Instrumental Pop|Instrumental Rock|Ethnic|Gothic|Darkwave|Techno-Industrial|Electronic|Pop-Folk|Eurodance|Dream|Southern Rock|Comedy|Cult|Gangsta|Top 40|Christian Rap|Pop/Funk|Jungle|Native American|Cabaret|New Wave|Psychedelic|Rave|Showtunes|Trailer|Lo-Fi|Tribal|Acid Punk|Acid Jazz|Polka|Retro|Musical|Rock & Roll|Hard Rock'.split('|');

test('the 80 ID3v1 genres are the standard list, by number, in parentheses, in ID3v1 and in MP4 gnre', () => {
  assert.equal(GENRE_LIST.length, 80);
  GENRE_LIST.forEach((name, i) => {
    assert.deepEqual(id3Genre(String(i)), [name], `number ${i}`);
    assert.deepEqual(id3Genre(`(${i})`), [name], `(${i})`);
  });
  assert.deepEqual(id3Genre('80'), ['80'], 'past the list a bare number stays what it is');
  assert.deepEqual(id3Genre('(80)'), ['(80)']);
  const v1 = Buffer.alloc(128);
  v1.write('TAG', 0);
  GENRE_LIST.forEach((name, i) => {
    v1[127] = i;
    assert.deepEqual(readTags(Buffer.concat([AUDIO, v1])).fields.GENRE, [name], `ID3v1 genre byte ${i}`);
  });
  v1[127] = 80;
  assert.equal(readTags(Buffer.concat([AUDIO, v1])).fields.GENRE, undefined);
  v1[127] = 255;
  assert.equal(readTags(Buffer.concat([AUDIO, v1])).fields.GENRE, undefined);
  GENRE_LIST.forEach((name, i) => {
    const gnre = Buffer.from([0, i + 1]);
    const file = mp4({ moovFirst: true, ilst: [item('gnre', adata(0, gnre))] });
    assert.deepEqual(readTags(file).fields.GENRE, [name], `MP4 gnre ${i + 1}`);
  });
  const none = mp4({ moovFirst: true, ilst: [item('gnre', adata(0, Buffer.from([0, 0])))] });
  assert.equal(readTags(none).fields.GENRE, undefined);
  assert.equal(readTags(mp4({ moovFirst: true, ilst: [item('gnre', adata(0, Buffer.from([0, 81])))] })).fields.GENRE, undefined);
  assert.equal(readTags(mp4({ moovFirst: true, ilst: [item('gnre', adata(0, Buffer.from([5])))] })).fields.GENRE, undefined, 'one byte is not a genre number');
});

test('id3Genre: numbers, RX and CR, text, doubled parentheses, duplicates and look-alikes', () => {
  assert.deepEqual(id3Genre('(RX)'), ['Remix']);
  assert.deepEqual(id3Genre('(CR)'), ['Cover']);
  assert.deepEqual(id3Genre('(17)Rock'), ['Rock']);
  assert.deepEqual(id3Genre('(4)(5)Free text'), ['Disco', 'Funk', 'Free text']);
  assert.deepEqual(id3Genre('(RX)(CR)(13)'), ['Remix', 'Cover', 'Pop']);
  assert.deepEqual(id3Genre('(255)'), ['(255)']);
  assert.deepEqual(id3Genre('(17)(17)'), ['Rock'], 'repeats are dropped');
  assert.deepEqual(id3Genre('((Not a number)'), ['(Not a number)']);
  assert.deepEqual(id3Genre('a((b'), ['a((b'], 'only a leading doubled parenthesis is unescaped');
  assert.deepEqual(id3Genre('x(17)'), ['x(17)'], 'a number in the middle is not a genre code');
  assert.deepEqual(id3Genre('(17'), ['(17']);
  assert.deepEqual(id3Genre('(1234)'), ['(1234)']);
  assert.deepEqual(id3Genre('(rx)'), ['(rx)']);
  assert.deepEqual(id3Genre('17x'), ['17x']);
  assert.deepEqual(id3Genre('x17'), ['x17']);
  assert.deepEqual(id3Genre('999'), ['999']);
  assert.deepEqual(id3Genre('Trip-Hop'), ['Trip-Hop']);
  assert.deepEqual(id3Genre(''), []);
  assert.deepEqual(id3Genre('(17)(RX)Fusion'), ['Rock', 'Remix', 'Fusion']);
});

test('Vorbis comments: limits, names, and what each damaged piece says', () => {
  const vc = (vendor: string, ...entries: Buffer[]) => Buffer.concat([le(Buffer.byteLength(vendor)), Buffer.from(vendor), le(entries.length), ...entries.flatMap((e) => [le(e.length), e])]);
  const E = (s: string) => Buffer.from(s, 'utf8');
  assert.deepEqual(parseVorbisComment(vc('v', E('A=1'), E('a=2'), E('B=x=y'))), { vendor: 'v', fields: { A: ['1', '2'], B: ['x=y'] } });
  assert.deepEqual(parseVorbisComment(vc('é日', E('T=é'))).vendor, 'é日');
  assert.deepEqual(parseVorbisComment(vc('v', E('T=é日'))).fields, { T: ['é日'] });
  // names: an empty name, an '=' only, and characters outside 0x20-0x7d are skipped; others are kept
  assert.deepEqual(parseVorbisComment(vc('v', E('=x'), E('~a=1'), E('a~=2'), E('é=3'), E('no equals'), E('a b=4'), E('}=5'), E('~=6'), E(' =7'), E('x=8'), E('\u0019=9'))).fields, { 'A B': ['4'], '}': ['5'], ' ': ['7'], X: ['8'] });
  assert.deepEqual(parseVorbisComment(vc('v', E('a=b'))).fields, { A: ['b'] }, 'a one-letter name');
  assert.deepEqual(parseVorbisComment(vc('v', E('a='))).fields, { A: [''] });
  // the damage messages
  assert.throws(() => parseVorbisComment(Buffer.alloc(3)), /the vendor length runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(50), Buffer.from('short')])), /the vendor string runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(1), Buffer.from('v'), Buffer.alloc(3)])), /the comment count runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(2), le(3), Buffer.from('A=1')])), /a comment length runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(1), le(99), Buffer.from('A=1')])), /a comment runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(1), le(3), Buffer.from('A=1')]).subarray(0, 10)), /a comment length runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(1)])), /a comment length runs past/);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0xffffffff)])), Malformed);
  // 100000 comments is the most; one more is refused before they are read
  const many = (n: number) => Buffer.concat([le(0), le(n), Buffer.concat(Array.from({ length: n }, () => Buffer.from([2, 0, 0, 0, 0x41, 0x3d])))]);
  assert.equal(parseVorbisComment(many(100_000)).fields.A!.length, 100_000);
  assert.throws(() => parseVorbisComment(Buffer.concat([le(0), le(100_001)])), /too many comments/);
  // the builder gives back what the parser reads
  const built = buildVorbisComment('vé', { A: ['1', '2'], B: ['é'] });
  assert.deepEqual(built, vc('vé', E('A=1'), E('A=2'), E('B=é')));
  assert.deepEqual(parseVorbisComment(built), { vendor: 'vé', fields: { A: ['1', '2'], B: ['é'] } });
});

// ---------------------------------------------------------------- ID3 reading in detail

/** A reader of the frames in a written tag, independent of the code under test: [id, flags, data]. */
function rawFrames(file: Buffer): { id: string; flags: number; data: Buffer }[] {
  const v = file[3]!;
  const size = ((file[6]! << 21) | (file[7]! << 14) | (file[8]! << 7) | file[9]!) >>> 0;
  const body = file.subarray(10, 10 + size);
  const out: { id: string; flags: number; data: Buffer }[] = [];
  for (let o = 0; o + 10 <= body.length && body[o] !== 0; ) {
    const n = v === 4 ? (body[o + 4]! << 21) | (body[o + 5]! << 14) | (body[o + 6]! << 7) | body[o + 7]! : body.readUInt32BE(o + 4);
    out.push({ id: body.toString('latin1', o, o + 4), flags: body.readUInt16BE(o + 8), data: body.subarray(o + 10, o + 10 + n) });
    o += 10 + n;
  }
  return out;
}
const f22 = (id: string, d: Buffer) => Buffer.concat([Buffer.from(id), Buffer.from([(d.length >> 16) & 255, (d.length >> 8) & 255, d.length & 255]), d]);
const tag22 = (...frames: Buffer[]) => {
  const body = Buffer.concat(frames);
  return Buffer.concat([Buffer.from('ID3'), Buffer.from([2, 0, 0]), syncsafe(body.length), body, AUDIO]);
};
const withAudio = (t: Buffer) => Buffer.concat([t, AUDIO]);
const cstr = (enc: number, s: string) => Buffer.concat([Buffer.from([enc]), enc === 1 ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]) : enc === 2 ? Buffer.from(s, 'utf16le').swap16() : enc === 3 ? Buffer.from(s, 'utf8') : Buffer.from(s, 'latin1')]);
const NUL = (enc: number) => (enc === 1 || enc === 2 ? Buffer.from([0, 0]) : Buffer.from([0]));

test('ID3 header: versions, revision, sizes, footer, extended header and the checks on each', () => {
  const only = (v: number, flags = 0, extra = Buffer.alloc(0)) => Buffer.concat([Buffer.from('ID3'), Buffer.from([v, 0, flags]), syncsafe(extra.length), extra]);
  assert.equal(readTags(only(4)).version, 'ID3v2.4', 'a header and nothing else is a tag with no frames');
  assert.equal(readTags(only(3)).version, 'ID3v2.3');
  for (const v of [0, 1, 5, 9]) assert.throws(() => readTags(Buffer.concat([only(v), Buffer.alloc(8)])), (e: Error) => e instanceof Unsupported && e.message === `ID3v2.${v} is not supported`, `v${v}`);
  const rev = only(3);
  rev[4] = 0xff;
  assert.throws(() => readTags(Buffer.concat([rev, AUDIO])), Unsupported);
  // the sizes: a high bit in a size that must be syncsafe is refused, in the tag and in v2.4 frames
  for (let k = 0; k < 4; k++) {
    const bad = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 0]), AUDIO]);
    bad[6 + k] = 0x80;
    assert.throws(() => readTags(bad), /syncsafe/, `tag size byte ${k}`);
    const hdr = tag(4, [Buffer.concat([Buffer.from('TIT2'), Buffer.from([0, 0, 0, 0]), Buffer.from([0, 0]), txt(0, 'x')])]);
    hdr[10 + 4 + k] = 0x80;
    assert.throws(() => readTags(Buffer.concat([hdr, AUDIO])), /syncsafe/, `frame size byte ${k}`);
  }
  // 64 MiB is the most a tag may claim, and a claim of exactly that is refused only for the data it lacks
  const claim = (n: number) => Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), syncsafe(n), Buffer.alloc(16)]);
  assert.throws(() => readTags(claim(64 * 1024 * 1024 + 1)), /larger than 64 MiB/);
  assert.throws(() => readTags(claim(64 * 1024 * 1024)), /ID3 tag runs past/);
  assert.throws(() => readTags(claim(100)), /ID3 tag runs past/);
  // extended headers
  const ext3 = Buffer.concat([Buffer.from([0, 0, 0, 6, 0, 0, 0, 0, 0, 0]), frame(3, 'TIT2', txt(0, 'after ext'))]);
  assert.deepEqual(readTags(Buffer.concat([tag(3, [ext3], { flags: 0x40 }), AUDIO])).fields.TITLE, ['after ext']);
  const ext4 = Buffer.concat([Buffer.from([0, 0, 0, 6, 1, 0]), frame(4, 'TIT2', txt(0, 'after ext4'))]);
  assert.deepEqual(readTags(Buffer.concat([tag(4, [ext4], { flags: 0x40 }), AUDIO])).fields.TITLE, ['after ext4']);
  assert.deepEqual(readTags(Buffer.concat([tag(4, [Buffer.from([0, 0, 0, 6, 1, 0])], { flags: 0x40 }), AUDIO])).fields, {}, 'an extended header that fills the tag exactly');
  assert.throws(() => readTags(Buffer.concat([tag(3, [Buffer.from([0, 0, 0, 7, 0, 0, 0, 0, 0, 0])], { flags: 0x40 }), AUDIO])), /extended header runs past the tag/);
  assert.throws(() => readTags(Buffer.concat([tag(4, [Buffer.from([0, 0, 0, 11, 1, 0, 0, 0, 0, 0])], { flags: 0x40 }), AUDIO])), /extended header runs past the tag/);
  assert.throws(() => readTags(Buffer.concat([tag(4, [Buffer.from([0, 0, 0, 7, 1, 0])], { flags: 0x40 }), AUDIO])), /extended header runs past the tag/);
  // v2.2 tags with a bit set that means something only in later versions
  const odd22 = tag22(f22('TT2', cstr(0, 'x')));
  odd22[5] = 0x40;
  assert.deepEqual(readTags(odd22).fields.TITLE, ['x'], 'the 0x40 header flag means an extended header only in v2.3 and v2.4');
});

test('ID3 frames: ids, sizes, padding, flags, opaque frames, unsynchronisation, data length indicators', () => {
  const ok = (v: 3 | 4, frames: Buffer[], flags = 0) => readTags(Buffer.concat([tag(v, frames, { flags }), AUDIO]));
  // a frame id that is not upper-case letters and digits ends the parse, before or after other characters
  for (const id of ['tIT2', 'TI?2', 'TIT-', 'ti12']) {
    assert.deepEqual(ok(4, [frame(4, id, txt(0, 'no')), frame(4, 'TPE1', txt(0, 'after'))]).fields, {}, id);
  }
  // sizes: v2.3 sizes are plain, so one of 200 bytes (not syncsafe) reads whole
  const long = 'L'.repeat(200);
  assert.deepEqual(ok(3, [frame(3, 'TIT2', txt(0, long))]).fields.TITLE, [long]);
  assert.deepEqual(ok(4, [frame(4, 'TIT2', txt(0, long))]).fields.TITLE, [long]);
  // padding after the frames ends the parse; a frame that runs past the end is ignored with the rest
  assert.deepEqual(ok(3, [frame(3, 'TIT2', txt(0, 'a')), Buffer.alloc(30), frame(3, 'TPE1', txt(0, 'hidden'))]).fields, { TITLE: ['a'] });
  // a frame whose header is the last thing in the tag is fine; a zero-size frame is nothing
  assert.deepEqual(ok(3, [frame(3, 'TIT2', txt(0, 'a')), Buffer.concat([Buffer.from('TPE1'), be(0), Buffer.from([0, 0])])]).fields, { TITLE: ['a'] });
  assert.deepEqual(ok(3, [frame(3, 'TIT2', txt(0, 'a')), Buffer.concat([Buffer.from('TPE1'), be(1), Buffer.from([0, 0])])]).fields, { TITLE: ['a'] }, 'a header with its data missing');
  // v2.2: a tag that is one frame of a single byte of text
  assert.deepEqual(readTags(tag22(f22('TT2', Buffer.from([0])))).fields, {}, 'one byte is an empty text');
  assert.deepEqual(readTags(tag22(f22('TT2', cstr(0, 'x')))).fields.TITLE, ['x']);
  // flags: v2.3 compression (0x80) and encryption (0x40) leave a frame unread but kept; the same bits in 2.4 mean something else
  const opaqueFile = (v: 3 | 4, flags: number) => Buffer.concat([tag(v, [frame(v, 'TIT2', txt(0, 'secret'), flags), frame(v, 'TPE1', txt(0, 'visible'))]), AUDIO]);
  for (const [v, flags] of [[3, 0x0080], [3, 0x0040], [3, 0x00c0], [4, 0x0008], [4, 0x0004], [4, 0x000c]] as const) {
    const file = opaqueFile(v, flags);
    assert.deepEqual(readTags(file).fields, { ARTIST: ['visible'] }, `v2.${v} flags ${flags.toString(16)}: not read`);
    const written = rawFrames(applyWrite(file, { set: { ALBUM: 'x' } }));
    const kept = written.find((f) => f.id === 'TIT2')!;
    assert.ok(kept, `v2.${v} flags ${flags.toString(16)}: kept on write`);
    assert.deepEqual([kept.flags, [...kept.data]], [flags, [...txt(0, 'secret')]], 'with its flags and bytes as they were');
    assert.equal(written.filter((f) => f.id === 'TPE1').length, 1);
  }
  for (const [v, flags] of [[3, 0x000c], [3, 0x0020], [4, 0x00c0], [4, 0x0040], [3, 0x2000]] as const) assert.deepEqual(readTags(opaqueFile(v, flags)).fields.TITLE, ['secret'], `v2.${v} flags ${flags.toString(16)} do not make a frame opaque`);
  // grouping/alter flags: unmanaged frames keep the preservation bits and lose the rest; managed ones are rebuilt with none
  const priv3 = Buffer.concat([tag(3, [frame(3, 'PRIV', Buffer.from('own\0data'), 0xe020), frame(3, 'TIT2', txt(0, 'x'), 0x0020)]), AUDIO]);
  const w3 = rawFrames(applyWrite(priv3, { set: { ALBUM: 'a' } }));
  assert.deepEqual(w3.map((f) => [f.id, f.flags]), [['TIT2', 0], ['TALB', 0], ['PRIV', 0xe000]], 'v2.3: managed frames rebuilt with no flags, PRIV keeps only 0xe000');
  const priv4 = Buffer.concat([tag(4, [frame(4, 'PRIV', Buffer.from('own\0data'), 0x7f41)]), AUDIO]);
  assert.deepEqual(rawFrames(applyWrite(priv4, { set: { ALBUM: 'a' } })).map((f) => [f.id, f.flags]), [['TALB', 0], ['PRIV', 0x7000]], 'v2.4 keeps 0x7000');
  // unsynchronisation: per frame (flag 0x0002) and for the whole v2.4 tag (header flag 0x80) both undo FF 00; neither leaves the bytes alone
  const pic = Buffer.from([0x01, 0xff, 0x00, 0xe0, 0x02, 0xff, 0x00]);
  const apicOf = (v: 3 | 4, data: Buffer, fl = 0) => frame(v, 'APIC', apic('image/png', 3, 'd', data), fl);
  const picOf = (file: Buffer) => [...readTags(file).pictures[0]!.data];
  assert.deepEqual(picOf(Buffer.concat([tag(4, [apicOf(4, pic)]), AUDIO])), [...pic], 'no flag: left as it is');
  const un = unsyncBytes(apic('image/png', 3, 'd', pic));
  assert.ok(un.length > apic('image/png', 3, 'd', pic).length);
  assert.deepEqual(picOf(Buffer.concat([tag(4, [frame(4, 'APIC', un, 0x0002)]), AUDIO])), [...pic], 'frame flag');
  assert.deepEqual(picOf(Buffer.concat([tag(4, [frame(4, 'APIC', un)], { flags: 0x80 }), AUDIO])), [...pic], 'tag flag on v2.4 acts per frame');
  assert.deepEqual(picOf(Buffer.concat([tag(3, [apicOf(3, pic)], { flags: 0 }), AUDIO])), [...pic], 'v2.3 without the flag');
  assert.deepEqual(picOf(Buffer.concat([tag(3, [unsyncBytes(apicOf(3, pic))], { flags: 0x80 }), AUDIO])), [...pic], 'v2.3 whole-tag unsynchronisation');
  // a v2.4 data length indicator (flag 0x0001) is four bytes ahead of the data
  const body = apic('image/png', 3, 'd', pic);
  assert.deepEqual(picOf(Buffer.concat([tag(4, [frame(4, 'APIC', Buffer.concat([syncsafe(body.length), body]), 0x0001)]), AUDIO])), [...pic]);
  // unsynchronisation must not eat FF 00 at the very end, nor swallow a following byte
  assert.deepEqual(rawFrames(applyWrite(Buffer.concat([tag(4, [frame(4, 'PRIV', Buffer.from([1, 0xff, 0, 2]), 0x0002)]), AUDIO]), { set: { ALBUM: 'a' } })).find((f) => f.id === 'PRIV')!.data.length > 0, true);
});

test('ID3v2.2 frame names map onto the same fields as their 2.3 names', () => {
  const r = readTags(tag22(
    f22('TT2', cstr(0, 'Title')), f22('TP1', cstr(0, 'Artist')), f22('TAL', cstr(0, 'Album')), f22('TP2', cstr(0, 'AlbArtist')), f22('TRK', cstr(0, '3/9')), f22('TPA', cstr(0, '1/2')),
    f22('TYE', cstr(0, '2020')), f22('TDA', cstr(0, '1705')), f22('TCO', cstr(0, '(17)')), f22('TCM', cstr(0, 'Composer')), f22('COM', Buffer.concat([cstr(0, 'x').subarray(0, 1), Buffer.from('eng'), Buffer.from([0]), Buffer.from('Comment')])),
    f22('ULT', Buffer.concat([Buffer.from([0]), Buffer.from('eng'), Buffer.from([0]), Buffer.from('Lyrics')])), f22('TXX', Buffer.concat([Buffer.from([0]), Buffer.from('REPLAYGAIN_TRACK_GAIN'), Buffer.from([0]), Buffer.from('-3 dB')])),
    f22('TBP', cstr(0, '120')), f22('TRC', cstr(0, 'USX')), f22('UFI', Buffer.concat([Buffer.from('http://musicbrainz.org'), Buffer.from([0]), Buffer.from('mbid-1')])),
    f22('PIC', Buffer.concat([Buffer.from([0]), Buffer.from('JPG'), Buffer.from([4]), Buffer.from('back'), Buffer.from([0]), jpeg(2, 2)])),
  ));
  assert.deepEqual(r.fields, {
    TITLE: ['Title'], ARTIST: ['Artist'], ALBUM: ['Album'], ALBUMARTIST: ['AlbArtist'], TRACKNUMBER: ['3'], TRACKTOTAL: ['9'], DISCNUMBER: ['1'], DISCTOTAL: ['2'], DATE: ['2020-05-17'], GENRE: ['Rock'], COMPOSER: ['Composer'],
    COMMENT: ['Comment'], LYRICS: ['Lyrics'], REPLAYGAIN_TRACK_GAIN: ['-3 dB'], BPM: ['120'], ISRC: ['USX'], MUSICBRAINZ_TRACKID: ['mbid-1'],
  });
  assert.deepEqual(r.pictures.map((p) => [p.type, p.mime, p.description]), [[4, 'image/jpeg', 'back']]);
  const pic = (fmt: string) => readTags(tag22(f22('PIC', Buffer.concat([Buffer.from([0]), Buffer.from(fmt), Buffer.from([3, 0]), PNG])))).pictures[0]!.mime;
  assert.deepEqual([pic('PNG'), pic('png'), pic('JPG'), pic('jpg'), pic('GIF')], ['image/png', 'image/png', 'image/jpeg', 'image/jpeg', 'GIF']);
});

test('ID3 text frames: encodings, multiple values, dates, track pairs and the other frame kinds', () => {
  const read = (...frames: Buffer[]) => readTags(Buffer.concat([tag(4, frames), AUDIO]));
  const t4 = (id: string, enc: number, s: string) => frame(4, id, cstr(enc, s));
  // the four encodings, with terminators and several values
  for (const enc of [0, 1, 2, 3]) {
    assert.deepEqual(read(t4('TIT2', enc, 'Plain')).fields.TITLE, ['Plain'], `enc ${enc}`);
    assert.deepEqual(read(t4('TPE1', enc, 'A\u0000B\u0000')).fields.ARTIST, ['A', 'B'], `enc ${enc}: a trailing terminator adds no value`);
  }
  assert.deepEqual(read(t4('TIT2', 3, 'é日\u{1f3b5}')).fields.TITLE, ['é日\u{1f3b5}']);
  assert.deepEqual(read(t4('TIT2', 1, 'é日')).fields.TITLE, ['é日']);
  assert.deepEqual(read(t4('TIT2', 2, 'é日')).fields.TITLE, ['é日']);
  assert.deepEqual(read(t4('TIT2', 0, 'é')).fields.TITLE, ['é'], 'Latin-1');
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.concat([Buffer.from([1, 0xfe, 0xff]), Buffer.from('日é', 'utf16le').swap16()]))).fields.TITLE, ['日é'], 'UTF-16 with a big-endian BOM');
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.concat([Buffer.from([1]), Buffer.from('日é', 'utf16le')]))).fields.TITLE, ['日é'], 'UTF-16 with no BOM is little-endian');
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from('ab', 'utf16le')]))).fields.TITLE, ['ab']);
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.from([1, 0xff, 0xfe]))).fields, {}, 'a BOM and no text');
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.from([1, 0xff]))).fields, {}, 'a lone byte is no text');
  assert.deepEqual(read(t4('TIT2', 0, '\u0000a')).fields.TITLE, ['', 'a'], 'a leading empty value is kept');
  assert.deepEqual(read(t4('TIT2', 0, '\u0000\u0000')).fields, {}, 'only terminators');
  // BOMs of the wrong kind are not mistaken: FF FE is not taken off a UTF-16BE (enc 2) string
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.concat([Buffer.from([2]), Buffer.from('ab', 'utf16le').swap16()]))).fields.TITLE, ['ab']);
  // genres, track and disc pairs
  assert.deepEqual(read(t4('TCON', 0, '(17)(RX)Funk')).fields.GENRE, ['Rock', 'Remix', 'Funk']);
  assert.deepEqual(read(frame(4, 'TCON', cstr(0, 'Rock\u0000Blues'))).fields.GENRE, ['Rock', 'Blues']);
  const pairs = (v: string) => read(t4('TRCK', 0, v)).fields;
  assert.deepEqual(pairs('3/12'), { TRACKNUMBER: ['3'], TRACKTOTAL: ['12'] });
  assert.deepEqual(pairs('3 / 12'), { TRACKNUMBER: ['3'], TRACKTOTAL: ['12'] });
  assert.deepEqual(pairs('13/120'), { TRACKNUMBER: ['13'], TRACKTOTAL: ['120'] });
  for (const odd of ['3', 'x3/12', '3/12x', '3/x', ' 3/12', '3x/12']) assert.deepEqual(pairs(odd), { TRACKNUMBER: [odd] }, odd);
  assert.deepEqual(read(t4('TPOS', 0, '2/3')).fields, { DISCNUMBER: ['2'], DISCTOTAL: ['3'] });
  // dates
  const date = (...frames: Buffer[]) => read(...frames).fields.DATE;
  assert.deepEqual(date(t4('TDRC', 0, '2021-02-03')), ['2021-02-03']);
  assert.deepEqual(date(t4('TYER', 0, '2020')), ['2020']);
  assert.deepEqual(date(t4('TYER', 0, '2020'), t4('TDAT', 0, '1705')), ['2020-05-17'], 'TDAT is DDMM');
  assert.deepEqual(date(t4('TDAT', 0, '1705'), t4('TYER', 0, '2020')), ['2020-05-17'], 'in either order');
  assert.deepEqual(date(t4('TYER', 0, '2020'), t4('TDAT', 0, '17')), ['2020'], 'a TDAT that is not four digits');
  assert.deepEqual(date(t4('TYER', 0, '2020'), t4('TDAT', 0, '17055')), ['2020'], 'one with more than four');
  assert.deepEqual(date(t4('TYER', 0, '2020'), t4('TDAT', 0, 'x1705')), ['2020'], 'one with a stray first character');
  assert.deepEqual(date(t4('TYER', 0, '202'), t4('TDAT', 0, '1705')), ['202'], 'a TYER that is not a year');
  assert.deepEqual(date(t4('TYER', 0, '20201'), t4('TDAT', 0, '1705')), ['20201']);
  assert.deepEqual(date(t4('TYER', 0, 'x2020'), t4('TDAT', 0, '1705')), ['x2020']);
  assert.deepEqual(date(t4('TDAT', 0, '1705')), undefined, 'a day with no year');
  assert.deepEqual(date(t4('TYER', 0, '1999'), t4('TDRC', 0, '2001')), ['2001'], 'TDRC beats TYER wherever it is');
  assert.deepEqual(date(t4('TDRC', 0, '2001'), t4('TYER', 0, '1999')), ['2001']);
  assert.deepEqual(date(t4('TDRL', 0, '2005')), ['2005'], 'the release date when nothing else gives one');
  assert.deepEqual(date(t4('TDRC', 0, '2001'), t4('TDRL', 0, '2005')), ['2001'], 'but not as well as the recording date');
  assert.deepEqual(date(t4('TDRC', 0, '2001\u00002002')), ['2001'], 'one value only');
  assert.deepEqual(read(t4('TBPM', 0, '128')).fields, { BPM: ['128'] });
  // TXXX
  const txxx = (enc: number, desc: string, val: string) => frame(4, 'TXXX', Buffer.concat([cstr(enc, desc), NUL(enc), enc === 1 ? cstr(enc, val).subarray(1) : enc === 2 ? cstr(enc, val).subarray(1) : cstr(enc, val).subarray(1)]));
  assert.deepEqual(read(txxx(0, 'Foo Bar', 'v')).fields, { FOO_BAR: ['v'] });
  assert.deepEqual(read(txxx(3, 'replaygain_track_gain', '-1 dB')).fields, { REPLAYGAIN_TRACK_GAIN: ['-1 dB'] });
  for (const [k, name] of Object.entries({ MUSICBRAINZ_TRACKID: 'MusicBrainz Track Id', MUSICBRAINZ_ALBUMID: 'MusicBrainz Album Id', MUSICBRAINZ_ARTISTID: 'MusicBrainz Artist Id', MUSICBRAINZ_ALBUMARTISTID: 'MusicBrainz Album Artist Id', MUSICBRAINZ_RELEASEGROUPID: 'MusicBrainz Release Group Id', MUSICBRAINZ_RELEASETRACKID: 'MusicBrainz Release Track Id', MUSICBRAINZ_WORKID: 'MusicBrainz Work Id' })) {
    assert.deepEqual(read(txxx(0, name, 'id')).fields, { [k]: ['id'] }, name);
    assert.deepEqual(read(txxx(0, name.toLowerCase(), 'id')).fields, { [k]: ['id'] }, name + ' lower');
  }
  assert.deepEqual(read(txxx(1, 'Näme', 'v')).fields, {}, 'a name with characters outside A-Z 0-9 _ is not a field');
  assert.deepEqual(read(txxx(0, 'foo-bar', 'v')).fields, {});
  assert.deepEqual(read(txxx(0, 'a'.repeat(64), 'v')).fields, { ['A'.repeat(64)]: ['v'] });
  assert.deepEqual(read(txxx(0, 'a'.repeat(65), 'v')).fields, {});
  assert.deepEqual(read(txxx(0, '', 'v')).fields, {}, 'an empty name');
  assert.deepEqual(read(txxx(0, 'k', 'one\u0000two')).fields, { K: ['one'] }, 'the first value only');
  assert.deepEqual(read(txxx(0, 'k', '')).fields, {}, 'an empty value');
  // COMM and USLT
  const lang = Buffer.from('eng');
  const comm = (id: string, enc: number, desc: string, text: string) => frame(4, id, Buffer.concat([Buffer.from([enc]), lang, cstr(enc, desc).subarray(1), NUL(enc), cstr(enc, text).subarray(1)]));
  assert.deepEqual(read(comm('COMM', 0, '', 'Hello')).fields, { COMMENT: ['Hello'] });
  assert.deepEqual(read(comm('COMM', 1, '', 'Héllo')).fields, { COMMENT: ['Héllo'] });
  assert.deepEqual(read(comm('COMM', 3, '', 'Héllo')).fields, { COMMENT: ['Héllo'] });
  assert.deepEqual(read(comm('COMM', 0, 'iTunNORM', ' 00000000')).fields, {}, 'a comment with a description is software data, not a comment');
  assert.deepEqual(read(comm('USLT', 0, 'desc', 'Words')).fields, { LYRICS: ['Words'] }, 'lyrics keep their description out of the text');
  assert.deepEqual(read(comm('USLT', 1, '', 'Wörds')).fields, { LYRICS: ['Wörds'] });
  // UFID
  const ufid = (owner: string, id: string) => frame(4, 'UFID', Buffer.concat([Buffer.from(owner, 'latin1'), Buffer.from([0]), Buffer.from(id, 'latin1')]));
  assert.deepEqual(read(ufid('http://musicbrainz.org', 'abc')).fields, { MUSICBRAINZ_TRACKID: ['abc'] });
  assert.deepEqual(read(ufid('http://other.example', 'abc')).fields, {});
  assert.deepEqual(read(ufid('', 'abc')).fields, {});
  assert.deepEqual(read(frame(4, 'UFID', Buffer.from('http://musicbrainz.org'))).fields, {}, 'no terminator');
  // APIC
  const apicF = (mime: string, type: number, desc: string, data: Buffer, enc = 0) => frame(4, 'APIC', Buffer.concat([Buffer.from([enc]), Buffer.from(mime, 'latin1'), Buffer.from([0, type]), cstr(enc, desc).subarray(1), NUL(enc), data]));
  const p1 = read(apicF('image/jpg', 4, 'back cover', PNG)).pictures[0]!;
  assert.deepEqual([p1.type, p1.mime, p1.description, p1.data.length], [4, 'image/jpeg', 'back cover', PNG.length]);
  assert.equal(read(apicF('image/jpeg', 3, 'é', PNG, 3)).pictures[0]!.description, 'é');
  assert.equal(read(apicF('image/png', 3, 'é日', PNG, 1)).pictures[0]!.description, 'é日');
  assert.equal(read(apicF('image/png', 3, 'é日', PNG, 2)).pictures[0]!.description, 'é日');
  assert.deepEqual(read(apicF('image/png', 3, 'd', Buffer.alloc(0))).pictures, [], 'a picture with no data');
  assert.deepEqual(read(frame(4, 'APIC', Buffer.concat([Buffer.from([0]), Buffer.from('image/png')]))).pictures, [], 'no mime terminator');
  assert.deepEqual(read(frame(4, 'APIC', Buffer.concat([Buffer.from([0, 0]), Buffer.from([3]), Buffer.from('d'), Buffer.from([0]), PNG]))).pictures.length, 1, 'an empty mime is allowed');
  assert.deepEqual(read(frame(4, 'APIC', Buffer.from([0, 0x69, 0x6d, 0, 3, 0]))).pictures, []);
  // a picture whose encoding byte is nonsense is dropped without losing the rest of the tag
  const good = read(frame(4, 'APIC', Buffer.concat([Buffer.from([9]), Buffer.from('image/png'), Buffer.from([0, 3]), Buffer.from('d'), Buffer.from([0]), PNG])), t4('TIT2', 0, 'kept'));
  assert.deepEqual([good.pictures.length, good.fields.TITLE], [0, ['kept']]);
  // an empty frame and an unknown one add nothing
  assert.deepEqual(read(frame(4, 'TIT2', Buffer.alloc(0)), frame(4, 'WXXX', Buffer.from([0, 65]))).fields, {});
});

// ---------------------------------------------------------------- ID3v1 and ID3 writing in detail

test('ID3v1: field widths, padding, the 1.1 track byte and the 128-byte minimum', () => {
  const v1 = (o: { title?: string; artist?: string; album?: string; year?: string; comment?: string; track?: number; genre?: number } = {}) => {
    const b = Buffer.alloc(128);
    b.write('TAG', 0, 'latin1');
    b.write(o.title ?? '', 3, 'latin1');
    b.write(o.artist ?? '', 33, 'latin1');
    b.write(o.album ?? '', 63, 'latin1');
    b.write(o.year ?? '', 93, 'latin1');
    b.write(o.comment ?? '', 97, 'latin1');
    if (o.track !== undefined) {
      b[125] = 0;
      b[126] = o.track;
    }
    b[127] = o.genre ?? 255;
    return b;
  };
  assert.deepEqual(readTags(v1({ title: 'My Song  ', artist: 'The  Band', album: 'A B C', year: '1999', comment: 'two words here', track: 5, genre: 13 })).fields, { TITLE: ['My Song'], ARTIST: ['The  Band'], ALBUM: ['A B C'], DATE: ['1999'], TRACKNUMBER: ['5'], COMMENT: ['two words here'], GENRE: ['Pop'] });
  assert.deepEqual(readTags(v1({ title: 'T' })).fields, { TITLE: ['T'] }, 'a bare 128-byte file with only the trailer');
  assert.equal(readTags(v1({ title: 'T' })).version, 'ID3v1');
  assert.deepEqual(readTags(v1({ title: 'x'.repeat(30), comment: 'c'.repeat(28), track: 9 })).fields, { TITLE: ['x'.repeat(30)], COMMENT: ['c'.repeat(28)], TRACKNUMBER: ['9'] });
  // without the track byte pair the comment is the full 30 bytes
  assert.equal(readTags(v1({ comment: 'c'.repeat(30) })).fields.COMMENT![0], 'c'.repeat(30));
  assert.equal(readTags(v1({ comment: 'c'.repeat(30) })).fields.TRACKNUMBER, undefined);
  const noTrack = v1({ comment: 'hello' });
  noTrack[125] = 0;
  noTrack[126] = 0;
  assert.deepEqual(readTags(noTrack).fields, { COMMENT: ['hello'] }, 'a zero track number is none');
  const spaces = v1({ title: '   ' });
  assert.deepEqual(readTags(spaces).fields, {}, 'blank fields are left out');
  assert.equal(readTags(Buffer.concat([AUDIO, v1({ title: 'tail' })])).fields.TITLE![0], 'tail');
  // too short to hold a trailer: not ID3v1
  assert.throws(() => readTags(Buffer.concat([AUDIO.subarray(2, 130 - 3 - 128 + 2), Buffer.from('TAG')])), Unsupported);
});

test('writing ID3: each field in the frame, encoding and order it belongs in, for 2.4 and for 2.3', () => {
  const edit = {
    set: {
      TITLE: 'Title', ARTIST: ['A', 'B'], TRACKNUMBER: '3', TRACKTOTAL: '12', DISCNUMBER: '1', DISCTOTAL: '2', DATE: '2020-05-17', COMMENT: 'cm', LYRICS: 'ly', GENRE: 'Rock', BPM: '120',
      MUSICBRAINZ_TRACKID: 'mb-1', MUSICBRAINZ_ALBUMID: 'mb-2', REPLAYGAIN_TRACK_GAIN: '-3.00 dB', CUSTOM_THING: 'x',
    },
  };
  const f4 = rawFrames(applyWrite(AUDIO, edit));
  const get = (fs: typeof f4, id: string, n = 0) => fs.filter((f) => f.id === id)[n]!;
  assert.deepEqual([...get(f4, 'TIT2').data], [0, ...Buffer.from('Title')]);
  assert.deepEqual([...get(f4, 'TPE1').data], [0, ...Buffer.from('A\u0000B')]);
  assert.deepEqual([...get(f4, 'TRCK').data], [0, ...Buffer.from('3/12')]);
  assert.deepEqual([...get(f4, 'TPOS').data], [0, ...Buffer.from('1/2')]);
  assert.deepEqual([...get(f4, 'TDRC').data], [0, ...Buffer.from('2020-05-17')]);
  assert.equal(f4.some((f) => f.id === 'TYER' || f.id === 'TDAT'), false);
  assert.deepEqual([...get(f4, 'TCON').data], [0, ...Buffer.from('Rock')]);
  assert.deepEqual([...get(f4, 'TBPM').data], [0, ...Buffer.from('120')]);
  assert.deepEqual([...get(f4, 'COMM').data], [0, ...Buffer.from('eng'), 0, ...Buffer.from('cm')]);
  assert.deepEqual([...get(f4, 'USLT').data], [0, ...Buffer.from('eng'), 0, ...Buffer.from('ly')]);
  assert.deepEqual([...get(f4, 'UFID').data], [...Buffer.from('http://musicbrainz.org'), 0, ...Buffer.from('mb-1')]);
  const tx = f4.filter((f) => f.id === 'TXXX').map((f) => f.data.toString('latin1').slice(1).replace('\u0000', '|'));
  assert.deepEqual(tx.sort(), ['CUSTOM_THING|x', 'MusicBrainz Album Id|mb-2', 'REPLAYGAIN_TRACK_GAIN|-3.00 dB']);
  assert.equal(f4.some((f) => ['TRCK', 'TPOS'].includes(f.id) && f.data.toString('latin1').includes('undefined')), false);
  assert.deepEqual(f4.map((f) => f.id).filter((id) => id !== 'TXXX'), ['TIT2', 'TPE1', 'TBPM', 'TCON', 'TRCK', 'TPOS', 'TDRC', 'COMM', 'USLT', 'UFID'], 'the order the frames are written in');
  // a total inside the number is not added twice; a total with no number writes no pair at all
  assert.deepEqual([...get(rawFrames(applyWrite(AUDIO, { set: { TRACKNUMBER: '3/12', TRACKTOTAL: '99' } })), 'TRCK').data], [0, ...Buffer.from('3/12')]);
  assert.deepEqual([...get(rawFrames(applyWrite(AUDIO, { set: { TRACKNUMBER: '3' } })), 'TRCK').data], [0, ...Buffer.from('3')]);
  assert.equal(rawFrames(applyWrite(AUDIO, { set: { TRACKTOTAL: '12', DISCTOTAL: '2' } })).some((f) => f.id === 'TRCK' || f.id === 'TPOS'), false);
  assert.deepEqual([...get(rawFrames(applyWrite(AUDIO, { set: { DISCNUMBER: '1' } })), 'TPOS').data], [0, ...Buffer.from('1')]);
  assert.equal(rawFrames(applyWrite(AUDIO, { set: { YEAR: '1999' } })).length, 0, 'YEAR is not written on its own');
  // non-Latin-1 text: UTF-8 in 2.4, UTF-16 with a BOM in 2.3
  const jp = { set: { TITLE: '日本', COMMENT: '日本', LYRICS: 'é日', CUSTOM: '日', MUSICBRAINZ_ARTISTID: 'é' } };
  const j4 = rawFrames(applyWrite(AUDIO, jp));
  assert.deepEqual([...get(j4, 'TIT2').data], [3, ...Buffer.from('日本')]);
  assert.deepEqual([...get(j4, 'COMM').data], [3, ...Buffer.from('eng'), 0, ...Buffer.from('日本')]);
  assert.deepEqual([...get(j4, 'USLT').data], [3, ...Buffer.from('eng'), 0, ...Buffer.from('é日')]);
  assert.ok(j4.some((f) => f.id === 'TXXX' && f.data[0] === 3 && f.data.includes(Buffer.from('日'))));
  const v3 = Buffer.concat([tag(3, [frame(3, 'TIT2', txt(0, 'seed'))]), AUDIO]);
  const j3 = rawFrames(applyWrite(v3, { ...jp, set: { ...jp.set, DATE: '2020-05-17' } }));
  const u16 = (s: string) => [0xff, 0xfe, ...Buffer.from(s, 'utf16le')];
  assert.deepEqual([...get(j3, 'TIT2').data], [1, ...u16('日本')]);
  assert.deepEqual([...get(j3, 'COMM').data], [1, ...Buffer.from('eng'), 0xff, 0xfe, 0, 0, ...u16('日本')]);
  assert.deepEqual([...get(j3, 'USLT').data], [1, ...Buffer.from('eng'), 0xff, 0xfe, 0, 0, ...u16('é日')]);
  const txj = j3.filter((f) => f.id === 'TXXX').map((f) => f.data).find((d) => d.includes(Buffer.from('日', 'utf16le')))!;
  assert.deepEqual([...txj], [1, ...u16('CUSTOM'), 0, 0, ...u16('日')]);
  assert.deepEqual([...get(j3, 'TYER').data], [0, ...Buffer.from('2020')]);
  assert.deepEqual([...get(j3, 'TDAT').data], [0, ...Buffer.from('1705')]);
  assert.equal(j3.some((f) => f.id === 'TDRC'), false, '2.3 has no TDRC');
  assert.equal(applyWrite(v3, { set: { ALBUM: 'x' } })[3], 3, 'a 2.3 file stays 2.3');
  assert.equal(applyWrite(AUDIO, { set: { ALBUM: 'x' } })[3], 4);
  // 2.3 dates: a year alone, year and month, and a date that is not a date
  const dates = (d: string) => rawFrames(applyWrite(v3, { set: { DATE: d } })).filter((f) => f.id === 'TYER' || f.id === 'TDAT').map((f) => [f.id, f.data.toString('latin1').slice(1)]);
  assert.deepEqual(dates('2020'), [['TYER', '2020']]);
  assert.deepEqual(dates('2020-05'), [['TYER', '2020']]);
  assert.deepEqual(dates('2020-05-17'), [['TYER', '2020'], ['TDAT', '1705']]);
  assert.deepEqual(dates('2020-05-17T10:00'), [['TYER', '2020'], ['TDAT', '1705']]);
  assert.deepEqual(dates('May 2020'), []);
  assert.deepEqual(dates('x2020'), []);
  // the pictures
  const pics = rawFrames(applyWrite(AUDIO, { pictures: { add: [makePicture(PNG, { type: 4, description: 'back' }), makePicture(PNG, { description: 'é日' })] } })).filter((f) => f.id === 'APIC');
  assert.deepEqual([...pics[0]!.data.subarray(0, 21)], [0, ...Buffer.from('image/png'), 0, 4, ...Buffer.from('back'), 0, ...PNG.subarray(0, 4)]);
  assert.deepEqual([...pics[1]!.data.subarray(0, 14)], [3, ...Buffer.from('image/png'), 0, 3, ...Buffer.from('é日').subarray(0, 2)], 'UTF-8 description after the type');
  assert.deepEqual([...pics[1]!.data.subarray(-PNG.length)], [...PNG]);
});

// ---------------------------------------------------------------- FLAC in detail

/** The metadata blocks of a FLAC file, read with no help from the code under test: [type, data]. */
function flacBlocks(file: Buffer): { type: number; last: boolean; data: Buffer }[] {
  const out: { type: number; last: boolean; data: Buffer }[] = [];
  let o = 4;
  for (;;) {
    const len = (file[o + 1]! << 16) | (file[o + 2]! << 8) | file[o + 3]!;
    out.push({ type: file[o]! & 0x7f, last: (file[o]! & 0x80) !== 0, data: file.subarray(o + 4, o + 4 + len) });
    o += 4 + len;
    if (file[o - 4 - len]! & 0x80) return out;
  }
}

test('FLAC stream info: rate, channels, depth and length, including more than 2^32 samples and none at all', () => {
  const info = (rate: number, ch: number, bps: number, total: number) => readTags(flac({ total }).subarray(0, 0).length ? Buffer.alloc(0) : Buffer.concat([Buffer.from('fLaC'), fblock(true, 0, streaminfo(rate, ch, bps, total)), AUDIO])).audio;
  assert.deepEqual(info(48000, 6, 24, 48000 * 3), { sampleRate: 48000, channels: 6, bitsPerSample: 24, durationSec: 3 });
  assert.deepEqual(info(44100, 8, 32, 1), { sampleRate: 44100, channels: 8, bitsPerSample: 32, durationSec: 1 / 44100 });
  assert.deepEqual(info(44100, 1, 8, 2 ** 32 + 44100), { sampleRate: 44100, channels: 1, bitsPerSample: 8, durationSec: (2 ** 32 + 44100) / 44100 });
  assert.deepEqual(info(44100, 2, 16, 15 * 2 ** 32), { sampleRate: 44100, channels: 2, bitsPerSample: 16, durationSec: (15 * 2 ** 32) / 44100 });
  assert.deepEqual(info(44100, 2, 16, 0), { sampleRate: 44100, channels: 2, bitsPerSample: 16 }, 'no sample count: no duration');
  assert.deepEqual(info(0, 2, 16, 1000), { sampleRate: 0, channels: 2, bitsPerSample: 16 }, 'no sample rate: no duration, and no division by zero');
  assert.equal(readTags(flac()).version, 'FLAC');
});

test('FLAC metadata blocks: the count, the first block, and what each fault says', () => {
  const si = fblock(false, 0, streaminfo(44100, 2, 16, 100));
  const lastSi = fblock(true, 0, streaminfo(44100, 2, 16, 100));
  const many = (n: number, lastOne: boolean) => Buffer.concat([Buffer.from('fLaC'), si, ...Array.from({ length: n - 1 }, (_, i) => fblock(lastOne && i === n - 2, 3, Buffer.alloc(0))), AUDIO]);
  assert.equal(readTags(many(1001, true)).format, 'flac', '1001 blocks with the last marked are read: the count is only checked on blocks that promise more');
  assert.equal(readTags(many(1000, true)).format, 'flac');
  assert.throws(() => readTags(many(1001, false)), /too many metadata blocks/);
  assert.equal(readTags(Buffer.concat([Buffer.from('fLaC'), si, ...Array.from({ length: 999 }, () => fblock(false, 3, Buffer.alloc(0))), fblock(true, 3, Buffer.alloc(0)), AUDIO])).format, 'flac', 'block 1000 that promises more is allowed');
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), fblock(true, 0, Buffer.alloc(33)), AUDIO])), /34-byte STREAMINFO/);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), fblock(true, 0, Buffer.alloc(35)), AUDIO])), /34-byte STREAMINFO/);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), fblock(true, 3, Buffer.alloc(34)), AUDIO])), /34-byte STREAMINFO/);
  assert.equal(readTags(Buffer.concat([Buffer.from('fLaC'), lastSi])).format, 'flac');
  assert.throws(() => readTags(Buffer.from('fLaC')), /a FLAC block header runs past/);
  assert.throws(() => readTags(Buffer.concat([Buffer.from('fLaC'), Buffer.from([0, 0, 0, 34]), Buffer.alloc(10)])), /a FLAC block runs past/);
  // an ID3 tag in front is skipped by its real size, and the stream after it has to be FLAC
  const id3 = tag(4, [frame(4, 'TIT2', txt(0, 'x'))], { padding: 20 });
  assert.equal(readTags(Buffer.concat([id3, Buffer.from('fLaC'), lastSi])).format, 'flac');
  assert.equal(detect(Buffer.concat([id3, Buffer.from('fLaX'), lastSi])), 'id3');
});

test('FLAC pictures: read in full, a damaged one is skipped, and a written one carries its size', () => {
  const pic = flacPic(4, 'image/png', 'back', PNG);
  assert.deepEqual(readTags(flac({ picture: pic })).pictures.map((p) => [p.type, p.mime, p.description, [...p.data]]), [[4, 'image/png', 'back', [...PNG]]]);
  const damaged = [pic.subarray(0, 7), pic.subarray(0, 8 + 9 + 2), Buffer.concat([be(3), be(500), Buffer.from('image/png'), Buffer.alloc(40)]), pic.subarray(0, 12 + 9 + 4 + 10), Buffer.concat([pic.subarray(0, pic.length - PNG.length - 4), be(PNG.length + 2), PNG])];
  for (const [i, d] of damaged.entries()) {
    const r = readTags(flac({ comments: ['TITLE=kept'], picture: d }));
    assert.deepEqual([r.pictures.length, r.fields.TITLE], [0, ['kept']], `damage ${i}`);
  }
  const written = flacBlocks(applyWrite(flac({ comments: [], padding: 100 }), { pictures: { add: [makePicture(PNG, { type: 4, description: 'é' })] } })).find((b) => b.type === 6)!.data;
  const want = Buffer.concat([be(4), be(9), Buffer.from('image/png'), be(2), Buffer.from('é'), be(1), be(1), be(0), be(0), be(PNG.length), PNG]);
  assert.deepEqual([...written], [...want], 'type, mime, description, width, height, depth 0, colours 0, data');
});

test('FLAC vorbis names: YEAR, TOTALTRACKS, TOTALDISCS, and "n/total" in the numbers', () => {
  const f = (...c: string[]) => readTags(flac({ comments: c })).fields;
  assert.deepEqual(f('YEAR=1999'), { DATE: ['1999'] });
  assert.deepEqual(f('YEAR=1999', 'DATE=2001'), { DATE: ['2001'] });
  assert.deepEqual(f('TOTALTRACKS=10', 'TOTALDISCS=2'), { TRACKTOTAL: ['10'], DISCTOTAL: ['2'] });
  assert.deepEqual(f('TOTALTRACKS=10', 'TRACKTOTAL=12', 'TOTALDISCS=2', 'DISCTOTAL=3'), { TRACKTOTAL: ['12'], DISCTOTAL: ['3'] }, 'the field that is not the alternative wins');
  assert.deepEqual(f('TRACKNUMBER=3/12'), { TRACKNUMBER: ['3'], TRACKTOTAL: ['12'] });
  assert.deepEqual(f('TRACKNUMBER=3 / 12', 'TRACKTOTAL=99'), { TRACKNUMBER: ['3'], TRACKTOTAL: ['99'] }, 'a total already given is kept');
  assert.deepEqual(f('DISCNUMBER=2/5'), { DISCNUMBER: ['2'], DISCTOTAL: ['5'] });
  assert.deepEqual(f('DISCNUMBER=2/5', 'DISCTOTAL=9'), { DISCNUMBER: ['2'], DISCTOTAL: ['9'] });
  assert.deepEqual(f('DISCNUMBER= 2/5'), { DISCNUMBER: [' 2/5'] }, 'an anchored pattern: no leading space');
  assert.deepEqual(f('DISCNUMBER=2/5x'), { DISCNUMBER: ['2/5x'] });
  assert.deepEqual(f('DISCNUMBER=12/15'), { DISCNUMBER: ['12'], DISCTOTAL: ['15'] });
  assert.deepEqual(f('DISCNUMBER=2/x'), { DISCNUMBER: ['2/x'] });
  assert.deepEqual(f('TRACKNUMBER=x3/12'), { TRACKNUMBER: ['x3/12'] });
  assert.deepEqual(f('TRACKNUMBER=3/12x'), { TRACKNUMBER: ['3/12x'] });
  assert.deepEqual(f('TRACKNUMBER=13/120'), { TRACKNUMBER: ['13'], TRACKTOTAL: ['120'] });
  assert.deepEqual(f('TRACKNUMBER=3/x'), { TRACKNUMBER: ['3/x'] });
});

test('writing FLAC: vendor, block order, exact-fit padding and the 16 MiB block limit', () => {
  const blocks = (file: Buffer) => flacBlocks(file).map((b) => b.type);
  const vendorOf = (file: Buffer) => parseVorbisComment(flacBlocks(file).find((b) => b.type === 4)!.data).vendor;
  assert.equal(vendorOf(applyWrite(flac(), { set: { TITLE: 'x' } })), 'flacV', 'the file\'s own vendor is kept');
  const noVc = Buffer.concat([Buffer.from('fLaC'), fblock(false, 0, streaminfo(44100, 2, 16, 100)), fblock(true, 1, Buffer.alloc(200)), AUDIO]);
  assert.equal(vendorOf(applyWrite(noVc, { set: { TITLE: 'x' } })), 'audio-tags', 'a default vendor when there was no comment block');
  // other blocks (seek table 3, application 2, cue sheet 5) stay, after the new comment and picture blocks and before the padding
  const busy = flac({ comments: ['TITLE=a'], padding: 600, extra: [fblock(false, 3, Buffer.alloc(18)), fblock(false, 2, Buffer.from('APPLdata')), fblock(false, 5, Buffer.alloc(30))], picture: flacPic(3, 'image/png', '', PNG) });
  const out = applyWrite(busy, { set: { TITLE: 'b' } });
  assert.deepEqual(blocks(out), [0, 4, 6, 3, 2, 5, 1]);
  assert.deepEqual(flacBlocks(out).map((b) => b.last), [false, false, false, false, false, false, true]);
  assert.deepEqual([...flacBlocks(out)[4]!.data], [...Buffer.from('APPLdata')]);
  assert.equal(out.length, busy.length, 'it fitted, so the audio did not move');
  assert.deepEqual([...out.subarray(out.length - AUDIO.length)], [...AUDIO]);
  assert.deepEqual(blocks(applyWrite(busy, { pictures: { removeAll: true } })), [0, 4, 3, 2, 5, 1]);
  // padding that comes out to exactly nothing is kept as a zero-length block; a byte short and the file grows by a fresh 8 KiB
  const base = flac({ comments: ['TITLE=a'], padding: 50 });
  const exact = applyWrite(base, { set: { TITLE: 'a' + 'b'.repeat(50) } });
  assert.equal(exact.length, base.length);
  assert.deepEqual([flacBlocks(exact).at(-1)!.type, flacBlocks(exact).at(-1)!.data.length], [1, 0]);
  const over = applyWrite(base, { set: { TITLE: 'a' + 'b'.repeat(51) } });
  assert.equal(flacBlocks(over).at(-1)!.data.length, 8192);
  assert.equal(over.length, base.length - 50 + 51 + 8192);
  // a metadata block holds at most 2^24 - 1 bytes
  const headerBytes = 4 + 9 + 4 + 0 + 4 * 5 + 4;
  const fit = Buffer.alloc(0xffffff - headerBytes);
  PNG.copy(fit);
  const bigPng = Buffer.concat([PNG.subarray(0, 24), fit.subarray(24)]);
  const fitting = applyWrite(flac({ padding: 10 }), { pictures: { add: [makePicture(bigPng)] } });
  assert.equal(flacBlocks(fitting).find((b) => b.type === 6)!.data.length, 0xffffff);
  const tooBig = Buffer.concat([bigPng, Buffer.from([0])]);
  assert.throws(() => applyWrite(flac({ padding: 10 }), { pictures: { add: [makePicture(tooBig)] } }), /a metadata block over 16 MiB cannot be written/);
});

// ---------------------------------------------------------------- MP4 in detail

const mdatAtom = atom('mdat', MARK);
const ftypAtom = atom('ftyp', Buffer.from('M4A '), be(0), Buffer.from('M4A isom'));
const mvhdBody = (version: 0 | 1, ts: number, dur: number, pad = 0) => (version === 0
  ? Buffer.concat([Buffer.from([0, 0, 0, 0]), be(0), be(0), be(ts), be(dur), Buffer.alloc(pad)])
  : Buffer.concat([Buffer.from([1, 0, 0, 0]), be(0), be(0), be(0), be(0), be(ts), be(Math.floor(dur / 2 ** 32)), be(dur % 2 ** 32), Buffer.alloc(pad)]));
const withMoov = (...kids: Buffer[]) => Buffer.concat([ftypAtom, atom('moov', ...kids), mdatAtom]);
const withIlst = (...items: Buffer[]) => withMoov(atom('udta', atom('meta', be(0), atom('ilst', ...items))));
const tx = (name: string, v: string, type = 1) => item(name, adata(type, Buffer.from(v, 'utf8')));

test('MP4 duration: version 0 and 1 headers, the shortest ones that hold the fields, and a zero timescale', () => {
  const dur = (body: Buffer) => readTags(withMoov(atom('mvhd', body))).audio.durationSec;
  assert.equal(dur(mvhdBody(0, 1000, 5000)), 5, 'exactly 20 bytes');
  assert.equal(dur(mvhdBody(0, 1000, 5000, 80)), 5);
  assert.equal(dur(mvhdBody(0, 0, 5000, 80)), undefined);
  assert.equal(dur(mvhdBody(0, 1000, 5000).subarray(0, 19)), undefined);
  assert.equal(dur(mvhdBody(1, 1000, 2 ** 32 + 5000)), (2 ** 32 + 5000) / 1000, 'exactly 32 bytes, 64-bit duration');
  assert.equal(dur(mvhdBody(1, 48000, 96000, 40)), 2);
  assert.equal(dur(mvhdBody(1, 0, 5000, 40)), undefined);
  assert.equal(dur(mvhdBody(1, 1000, 5000).subarray(0, 31)), undefined);
  assert.equal(dur(mvhdBody(1, 1000, 5000).subarray(0, 20)), undefined, 'a version 1 header that is only as long as version 0');
  assert.equal(dur(Buffer.concat([Buffer.from([2]), mvhdBody(0, 1000, 5000).subarray(1)])), undefined, 'an unknown version');
  assert.deepEqual(readTags(withMoov()).audio, {});
  assert.equal(readTags(withMoov()).version, 'MP4');
});

test('MP4 atoms: sizes, 64-bit sizes, to-the-end sizes and the faults', () => {
  const big = (type: string, body: Buffer, hi = 0) => Buffer.concat([be(1), Buffer.from(type, 'latin1'), be(hi), be(16 + body.length), body]);
  const udtaMeta = (...items: Buffer[]) => atom('udta', atom('meta', be(0), atom('ilst', ...items)));
  assert.deepEqual(readTags(withMoov(big('udta', atom('meta', be(0), atom('ilst', tx('©nam', 'T')))))).fields, { TITLE: ['T'] }, 'a 64-bit atom size');
  assert.deepEqual(readTags(Buffer.concat([ftypAtom, atom('moov', udtaMeta(tx('©nam', 'T'))), Buffer.concat([be(0), Buffer.from('mdat'), MARK])])).fields, { TITLE: ['T'] }, 'a size of zero runs to the end');
  const zeroInner = Buffer.concat([ftypAtom, atom('moov', atom('udta', Buffer.concat([be(0), Buffer.from('meta'), be(0), atom('ilst', tx('©nam', 'Z'))]))), mdatAtom]);
  assert.deepEqual(readTags(zeroInner).fields, { TITLE: ['Z'] }, 'to the end of the container, not of the file');
  assert.equal(readTags(Buffer.concat([ftypAtom, atom('moov')])).format, 'mp4', 'an empty moov of exactly 8 bytes at the very end');
  assert.throws(() => readTags(Buffer.concat([ftypAtom, big('moov', Buffer.alloc(0), 0x200000)])), /more than 2\^53 bytes/);
  assert.throws(() => readTags(Buffer.concat([ftypAtom, big('moov', Buffer.alloc(0), 0x1fffff)])), /atom runs past its container/, 'the biggest allowed high word is then refused for what it does not hold');
  assert.throws(() => readTags(Buffer.concat([ftypAtom, Buffer.concat([be(1), Buffer.from('moov'), Buffer.alloc(4)])])), /a 64-bit atom size runs past/);
  assert.throws(() => readTags(Buffer.concat([ftypAtom, Buffer.concat([be(4), Buffer.from('moov')])])), (e: Error) => e instanceof Malformed && e.message === 'the "moov" atom runs past its container');
  assert.throws(() => readTags(Buffer.concat([ftypAtom, Buffer.concat([be(1), Buffer.from('moov'), be(0), be(15)])])), /atom runs past/, 'a 64-bit size smaller than its own header');
  assert.throws(() => readTags(Buffer.concat([ftypAtom, atom('moov'), Buffer.concat([be(100), Buffer.from('mdat')])])), /"mdat" atom runs past/);
  assert.throws(() => readTags(Buffer.concat([ftypAtom, atom('moov')]).subarray(0, ftypAtom.length + 5)), Malformed);
  assert.equal(detect(Buffer.concat([atom('ftyp', Buffer.from('M4A ')), atom('moov')])), 'mp4');
  assert.throws(() => readTags(Buffer.concat([atom('xxxx', Buffer.from('M4A ')), atom('moov')])), Unsupported, 'no ftyp in the second position is not MP4');
  assert.throws(() => readTags(Buffer.concat([ftypAtom, mdatAtom])), /no moov atom/);
  const noFtyp = Buffer.concat([Buffer.alloc(4), Buffer.from('ftyp'), Buffer.from('M4A '), Buffer.alloc(4)]);
  assert.equal(detect(noFtyp), 'mp4');
});

test('MP4 items: every text name, value types, pairs, tempo, covers and freeform items', () => {
  const read = (...items: Buffer[]) => readTags(withIlst(...items));
  assert.deepEqual(read(tx('©nam', 'T'), tx('©ART', 'A'), tx('©alb', 'Al'), tx('aART', 'AA'), tx('©wrt', 'C'), tx('©gen', 'G'), tx('©day', '2020'), tx('©cmt', 'Cm'), tx('©lyr', 'Ly')).fields, { TITLE: ['T'], ARTIST: ['A'], ALBUM: ['Al'], ALBUMARTIST: ['AA'], COMPOSER: ['C'], GENRE: ['G'], DATE: ['2020'], COMMENT: ['Cm'], LYRICS: ['Ly'] });
  assert.deepEqual(read(item('©ART', adata(1, Buffer.from('A')), adata(1, Buffer.from('B')), adata(0, Buffer.from('X')), adata(21, Buffer.from('Y')))).fields, { ARTIST: ['A', 'B'] }, 'several values, and only the text ones');
  assert.deepEqual(read(item('©nam', adata(2, Buffer.from('x')))).fields, {});
  assert.deepEqual(read(item('©nam', adata(1, Buffer.alloc(0)))).fields, { TITLE: [''] }, 'a data atom of exactly 8 bytes is an empty text');
  assert.deepEqual(read(item('©nam', atom('data', Buffer.alloc(7)))).fields, {}, 'one of 7 is nothing');
  assert.deepEqual(read(item('trkn', adata(0, Buffer.from([0, 0, 0, 3, 0, 12])))).fields, { TRACKNUMBER: ['3'], TRACKTOTAL: ['12'] }, 'six bytes are enough');
  assert.deepEqual(read(item('trkn', adata(0, Buffer.from([0, 0, 0, 3, 0])))).fields, {});
  assert.deepEqual(read(item('trkn', adata(0, Buffer.from([0, 0, 0, 0, 0, 12])))).fields, { TRACKTOTAL: ['12'] }, 'a zero number is left out');
  assert.deepEqual(read(item('trkn', adata(0, Buffer.from([0, 0, 0, 7, 0, 0])))).fields, { TRACKNUMBER: ['7'] });
  assert.deepEqual(read(item('trkn', adata(0, Buffer.from([0, 0, 1, 2, 1, 3])))).fields, { TRACKNUMBER: ['258'], TRACKTOTAL: ['259'] });
  assert.deepEqual(read(item('disk', adata(0, Buffer.from([0, 0, 0, 2, 0, 3])))).fields, { DISCNUMBER: ['2'], DISCTOTAL: ['3'] });
  assert.deepEqual(read(item('disk', adata(0, Buffer.from([0, 0, 0, 0, 0, 0])))).fields, {});
  assert.deepEqual(read(item('tmpo', adata(21, Buffer.from([0, 120])))).fields, { BPM: ['120'] });
  assert.deepEqual(read(item('tmpo', adata(21, Buffer.from([1, 0x2c])))).fields, { BPM: ['300'] });
  assert.deepEqual(read(item('tmpo', adata(21, Buffer.from([0, 0])))).fields, {});
  assert.deepEqual(read(item('tmpo', adata(21, Buffer.from([120])))).fields, {});
  assert.deepEqual(read(item('tmpo')).fields, {}, 'an item with no data atom');
  assert.deepEqual(read(item('trkn')).fields, {});
  assert.deepEqual(read(item('gnre')).fields, {});
  const GIF = gif(2, 2);
  const covers = read(item('covr', adata(13, jpeg(2, 2)), adata(14, PNG), adata(12, GIF), adata(27, Buffer.from('bmp')), adata(14, Buffer.alloc(0))));
  assert.deepEqual(covers.pictures.map((p) => [p.type, p.mime, p.description, p.data.length]), [[3, 'image/jpeg', '', jpeg(2, 2).length], [3, 'image/png', '', PNG.length], [3, 'image/gif', '', GIF.length]]);
  // freeform
  const ff = (mean: string, name: string | undefined, v: string, type = 1) => atom('----', atom('mean', be(0), Buffer.from(mean)), ...(name === undefined ? [] : [atom('name', be(0), Buffer.from(name))]), adata(type, Buffer.from(v)));
  assert.deepEqual(read(ff('com.apple.iTunes', 'Foo Bar', 'x'), ff('com.apple.iTunes', 'musicbrainz album id', 'mb')).fields, { FOO_BAR: ['x'], MUSICBRAINZ_ALBUMID: ['mb'] });
  assert.deepEqual(read(ff('com.other', 'FOO', 'x'), ff('com.apple.iTunes', undefined, 'x'), ff('com.apple.iTunes', 'BAR', 'x', 0), ff('com.apple.iTunes', 'BAZ', 'x', 2)).fields, {});
  assert.deepEqual(read(atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from('NODATA')))).fields, {});
  assert.deepEqual(read(atom('----', atom('name', be(0), Buffer.from('NOMEAN')), adata(1, Buffer.from('x')))).fields, {});
  for (const [k, name] of Object.entries({ MUSICBRAINZ_ARTISTID: 'MusicBrainz Artist Id', MUSICBRAINZ_ALBUMARTISTID: 'MusicBrainz Album Artist Id', MUSICBRAINZ_RELEASEGROUPID: 'MusicBrainz Release Group Id', MUSICBRAINZ_RELEASETRACKID: 'MusicBrainz Release Track Id', MUSICBRAINZ_WORKID: 'MusicBrainz Work Id' })) {
    assert.deepEqual(read(ff('com.apple.iTunes', name, 'v')).fields, { [k]: ['v'] }, name);
  }
});

// ---------------------------------------------------------------- writing MP4 and ID3 in detail, format detection, plans

const raw = (file: Buffer, type: string): Buffer[] => {
  const out: Buffer[] = [];
  const needle = Buffer.from(type, 'latin1');
  for (let i = file.indexOf(needle); i >= 4; i = file.indexOf(needle, i + 1)) out.push(file.subarray(i - 4, i - 4 + file.readUInt32BE(i - 4)));
  return out;
};

test('writing MP4: each field in the atom and type it belongs in, with limits and a rebuilt tag area', () => {
  const GIF = gif(2, 2);
  const file = applyWrite(withMoov(), {
    set: { TITLE: 'T', ARTIST: ['A', 'B'], TRACKNUMBER: '3', TRACKTOTAL: '12', DISCNUMBER: '1', DISCTOTAL: '2', BPM: '300', MUSICBRAINZ_TRACKID: 'mb-1', REPLAYGAIN_TRACK_GAIN: '-3.00 dB', MY_KEY: 'v', GENRE: 'Rock', DATE: '2020', LYRICS: 'l', COMMENT: 'c', COMPOSER: 'k', ALBUMARTIST: 'aa', ALBUM: 'al' },
    pictures: { add: [makePicture(PNG), makePicture(jpeg(2, 2)), makePicture(GIF)] },
  });
  const body = (a: Buffer) => a.subarray(8);
  const dataOf = (a: Buffer) => [...body(a).subarray(8 + 8)];
  assert.deepEqual(dataOf(raw(file, 'trkn')[0]!), [0, 0, 0, 3, 0, 12, 0, 0], 'track pair: two bytes of padding, number, total, two more');
  assert.deepEqual(dataOf(raw(file, 'disk')[0]!), [0, 0, 0, 1, 0, 2], 'disc pair: six bytes');
  const tmpo = raw(file, 'tmpo')[0]!;
  assert.deepEqual([[...tmpo.subarray(16, 20)], [...tmpo.subarray(24)]], [[0, 0, 0, 21], [1, 0x2c]], 'tempo is a 16-bit big-endian number of type 21');
  const covr = raw(file, 'covr')[0]!;
  assert.deepEqual([...covr.subarray(0, 4)].length, 4);
  const covrTypes = raw(covr.subarray(8), 'data').map((d) => d.readUInt32BE(8));
  assert.deepEqual(covrTypes, [14, 13, 12], 'PNG 14, JPEG 13, GIF 12');
  assert.equal(raw(file, '©ART')[0]!.includes('A'), true);
  assert.equal(raw(raw(file, '©ART')[0]!.subarray(8), 'data').length, 2, 'one data atom per value');
  const ff = raw(file, '----').map((a) => [a.toString('latin1').includes('MusicBrainz Track Id'), a.toString('latin1').includes('REPLAYGAIN_TRACK_GAIN'), a.toString('latin1').includes('MY_KEY')]);
  assert.deepEqual(ff, [[true, false, false], [false, true, false], [false, false, true]]);
  assert.equal(raw(file, 'mean').every((m) => m.subarray(12).toString() === 'com.apple.iTunes'), true);
  assert.deepEqual(readTags(file).fields, { TITLE: ['T'], ARTIST: ['A', 'B'], ALBUM: ['al'], ALBUMARTIST: ['aa'], COMPOSER: ['k'], GENRE: ['Rock'], DATE: ['2020'], COMMENT: ['c'], LYRICS: ['l'], TRACKNUMBER: ['3'], TRACKTOTAL: ['12'], DISCNUMBER: ['1'], DISCTOTAL: ['2'], BPM: ['300'], MUSICBRAINZ_TRACKID: ['mb-1'], REPLAYGAIN_TRACK_GAIN: ['-3.00 dB'], MY_KEY: ['v'] });
  assert.deepEqual(readTags(file).pictures.map((p) => p.mime), ['image/png', 'image/jpeg', 'image/gif']);
  // a new tag area has the hdlr atom that says "mdir"
  assert.equal(raw(file, 'hdlr').length, 1);
  assert.equal(raw(file, 'hdlr')[0]!.toString('latin1').includes('mdirappl'), true);
  // pairs: a total alone is written, a number alone is written, neither writes nothing, numbers clamp at 65535
  const pair = (set: Record<string, string>, atomName: string) => raw(applyWrite(withMoov(), { set }), atomName).map((a) => [...a.subarray(24)]);
  assert.deepEqual(pair({ TRACKTOTAL: '12' }, 'trkn'), [[0, 0, 0, 0, 0, 12, 0, 0]]);
  assert.deepEqual(pair({ TRACKNUMBER: '4' }, 'trkn'), [[0, 0, 0, 4, 0, 0, 0, 0]]);
  assert.deepEqual(pair({ TRACKNUMBER: '0' }, 'trkn'), []);
  assert.deepEqual(pair({ TRACKNUMBER: 'x' }, 'trkn'), []);
  assert.deepEqual(pair({ DISCNUMBER: '70000', DISCTOTAL: '70001' }, 'disk'), [[0, 0, 0xff, 0xff, 0xff, 0xff]]);
  assert.deepEqual(pair({ DISCTOTAL: '3' }, 'disk'), [[0, 0, 0, 0, 0, 3]]);
  assert.deepEqual(pair({ BPM: '0' }, 'tmpo'), []);
  assert.deepEqual(pair({ BPM: 'fast' }, 'tmpo'), []);
  assert.deepEqual(pair({ BPM: '1' }, 'tmpo'), [[0, 1]]);
  assert.equal(raw(applyWrite(withMoov(), { set: { YEAR: '1999' } }), '----').length, 0, 'YEAR is not stored as a freeform item');
  assert.equal(raw(applyWrite(withMoov(), { set: { TITLE: 'x' } }), 'covr').length, 0, 'no pictures, no covr');
  // items the model does not manage survive, so do foreign freeform items and non-text iTunes ones; the managed ones are replaced
  const other = atom('----', atom('mean', be(0), Buffer.from('com.other')), atom('name', be(0), Buffer.from('KEEP')), adata(1, Buffer.from('v')));
  const binary = atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from('BIN')), adata(0, Buffer.from([1, 2, 3])));
  const mixed = atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from('MIX')), adata(1, Buffer.from('t')), adata(0, Buffer.from([9])));
  const textual = atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from('REPLACED')), adata(1, Buffer.from('old')));
  const before = withIlst(tx('©nam', 'Old'), item('cpil', adata(21, Buffer.from([1]))), item('gnre', adata(0, Buffer.from([0, 18]))), item('tmpo', adata(21, Buffer.from([0, 90]))), item('disk', adata(0, Buffer.from([0, 0, 0, 1, 0, 1]))), other, binary, mixed, textual);
  const after = applyWrite(before, { set: { TITLE: 'New' }, remove: ['GENRE', 'BPM', 'DISCNUMBER', 'DISCTOTAL'] });
  for (const kept of [other, binary, mixed, item('cpil', adata(21, Buffer.from([1])))]) assert.equal(after.includes(kept), true, 'kept byte for byte');
  assert.equal(raw(after, '----').filter((x) => x.includes('REPLACED')).length, 1, 'a plain-text iTunes item is rebuilt from the fields, not kept as well');
  assert.equal(raw(after, '----').filter((x) => x.includes('MIX')).length, 1, 'an item with a text and a non-text value is kept whole, once, and is not also read as a field');
  assert.equal(readTags(after).fields.MIX, undefined);
  assert.equal(raw(applyWrite(after, { set: { TITLE: 'again' } }), '----').filter((x) => x.includes('MIX')).length, 1, 'and does not multiply on the next write');
  for (const gone of ['gnre', 'tmpo', 'disk']) assert.equal(raw(after, gone).length, 0, `${gone} is managed, and was removed`);
  assert.equal(readTags(after).fields.TITLE![0], 'New');
  assert.equal(readTags(after).fields.REPLACED![0], 'old');
  // an existing meta atom keeps its other children (hdlr) and loses its free space
  const free = atom('free', Buffer.alloc(20));
  const hdlr = atom('hdlr', be(0), be(0), Buffer.from('mdirappl'), Buffer.alloc(9));
  const withMeta = withMoov(atom('udta', atom('meta', be(0), hdlr, atom('ilst', tx('©nam', 'Old')), free)));
  const rewritten = applyWrite(withMeta, { set: { TITLE: 'N' } });
  assert.equal(rewritten.includes(hdlr), true);
  assert.equal(raw(rewritten, 'free').length, 0, 'the old free atom inside meta is dropped');
  assert.equal(raw(rewritten, 'hdlr').length, 1);
  // a udta with no meta gets one, with its own hdlr, and keeps its other atoms
  const udtaOnly = withMoov(atom('udta', atom('name', Buffer.from('x'))));
  const added = applyWrite(udtaOnly, { set: { TITLE: 'N' } });
  assert.equal(raw(added, 'name').length, 1);
  assert.equal(raw(added, 'hdlr').length, 1);
  assert.equal(readTags(added).fields.TITLE![0], 'N');
  assert.equal(raw(added, 'udta').length, 1);
});

test('MP4 chunk offsets: stco and co64 inside nested track atoms move with the header, only those at or beyond the old end of moov', () => {
  const co64 = (offs: bigint[]) => atom('co64', be(0), be(offs.length), ...offs.map((o) => Buffer.concat([be(Number(o >> 32n)), be(Number(o & 0xffffffffn))])));
  const stco = (offs: number[]) => atom('stco', be(0), be(offs.length), ...offs.map(be));
  const build = (offs32: number[], offs64: bigint[], edts = false) => {
    const stbl = atom('stbl', stco(offs32), co64(offs64));
    const trak = atom('trak', ...(edts ? [atom('edts', atom('trak', atom('mdia', atom('minf', stbl))))] : [atom('mdia', atom('minf', stbl))]));
    return trak;
  };
  const offsets = (file: Buffer) => ({
    stco: raw(file, 'stco').flatMap((a) => Array.from({ length: a.readUInt32BE(12) }, (_, i) => a.readUInt32BE(16 + 4 * i))),
    co64: raw(file, 'co64').flatMap((a) => Array.from({ length: a.readUInt32BE(12) }, (_, i) => a.readUInt32BE(16 + 8 * i) * 2 ** 32 + a.readUInt32BE(20 + 8 * i))),
  });
  const moovAt = (kids: Buffer[]) => Buffer.concat([ftypAtom, atom('moov', ...kids)]);
  for (const edts of [false, true]) {
    const probe = moovAt([build([0, 0, 0], [0n, 0n, 0n], edts)]);
    const end = probe.length;
    const original = Buffer.concat([moovAt([build([end - 1, end, end + 100], [BigInt(end - 1), BigInt(end), 2n ** 32n + 5n], edts)]), mdatAtom]);
    assert.equal(original.indexOf('mdat') - 4, end);
    const out = applyWrite(original, { set: { TITLE: 'moved' } });
    const delta = out.length - original.length;
    assert.ok(delta > 0);
    assert.deepEqual(offsets(out), { stco: [end - 1, end + delta, end + 100 + delta], co64: [end - 1, end + delta, 2 ** 32 + 5 + delta] }, `edts ${edts}: offsets before the old end of moov are left alone, the others moved by ${delta}`);
    assert.equal(out.indexOf(MARK) - original.indexOf(MARK), delta);
  }
  // when the header does not change size, or when the audio comes first, nothing is patched
  const first = Buffer.concat([ftypAtom, mdatAtom]);
  const audioFirst = Buffer.concat([first, atom('moov', build([ftypAtom.length + 8], [BigInt(ftypAtom.length + 8)]))]);
  const afterFirst = applyWrite(audioFirst, { set: { TITLE: 'x' } });
  assert.deepEqual(offsets(afterFirst), { stco: [ftypAtom.length + 8], co64: [ftypAtom.length + 8] });
  const sameSize = applyWrite(applyWrite(withMoov(), { set: { TITLE: 'abc' } }), { set: { TITLE: 'xyz' } });
  assert.equal(sameSize.length, applyWrite(withMoov(), { set: { TITLE: 'abc' } }).length);
  // a table that claims more entries than its atom holds is refused
  const lie = atom('stco', be(0), be(1000), be(1));
  assert.throws(() => applyWrite(Buffer.concat([ftypAtom, atom('moov', atom('trak', atom('mdia', atom('minf', atom('stbl', lie))))), mdatAtom]), { set: { TITLE: 'x' } }), /chunk offset table runs past its atom/);
  const lie64 = atom('co64', be(0), be(2), Buffer.alloc(8));
  assert.throws(() => applyWrite(Buffer.concat([ftypAtom, atom('moov', atom('trak', atom('mdia', atom('minf', atom('stbl', lie64))))), mdatAtom]), { set: { TITLE: 'x' } }), /chunk offset table runs past its atom/, 'co64 entries are eight bytes each');
  const exact = atom('stco', be(0), be(2), be(1), be(2));
  assert.doesNotThrow(() => applyWrite(Buffer.concat([ftypAtom, atom('moov', atom('trak', atom('mdia', atom('minf', atom('stbl', exact))))), mdatAtom]), { set: { TITLE: 'x' } }));
  // nesting: 16 levels are walked, 17 are refused
  const nest = (n: number) => {
    let a = atom('free');
    for (let i = 0; i < n; i++) a = atom('trak', a);
    return Buffer.concat([ftypAtom, atom('moov', a), mdatAtom]);
  };
  assert.doesNotThrow(() => applyWrite(nest(16), { set: { TITLE: 'x' } }));
  assert.throws(() => applyWrite(nest(17), { set: { TITLE: 'x' } }), /nested too deeply/);
});

test('detect: each signature, and the shortest data that carries it', () => {
  assert.equal(detect(Buffer.from('fLaC')), 'flac');
  assert.equal(detect(Buffer.from('fLa')), 'unknown');
  assert.equal(detect(Buffer.from('OggS')), 'ogg');
  assert.equal(detect(Buffer.from('OggX')), 'unknown');
  assert.equal(detect(Buffer.concat([Buffer.alloc(4), Buffer.from('ftyp'), Buffer.alloc(4)])), 'mp4', 'twelve bytes');
  assert.equal(detect(Buffer.concat([Buffer.alloc(4), Buffer.from('ftyp'), Buffer.alloc(3)])), 'unknown', 'eleven are too few');
  assert.equal(detect(Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 0])])), 'id3', 'ten bytes');
  assert.equal(detect(Buffer.from('ID3\u0004\u0000\u0000\u0000\u0000\u0000')), 'unknown', 'nine are too few');
  assert.equal(detect(Buffer.concat([Buffer.from('ID3'), Buffer.from([9, 0, 0, 0, 0, 0, 0])])), 'id3', 'an unsupported ID3 version is still ID3: reading it says so');
  const v1 = (at: number) => {
    const b = Buffer.alloc(300);
    b.write('TAG', at, 'latin1');
    return b;
  };
  assert.equal(detect(v1(300 - 128)), 'id3');
  assert.equal(detect(v1(300 - 129)), 'unknown');
  assert.equal(detect(v1(300 - 127)), 'unknown');
  const exact = Buffer.alloc(128);
  exact.write('TAG', 0, 'latin1');
  assert.equal(detect(exact), 'id3', 'a bare 128-byte trailer');
  const short = Buffer.alloc(127);
  short.write('TAG', 0, 'latin1');
  assert.equal(detect(short), 'unknown');
  const tagWord = (s: string) => {
    const b = Buffer.alloc(200);
    b.write(s, 200 - 128, 'latin1');
    return b;
  };
  assert.equal(detect(tagWord('TAX')), 'unknown');
  assert.equal(detect(Buffer.from([0xff, 0xfb, 0x90, 0x00])), 'id3', 'an MPEG frame header');
  assert.equal(detect(Buffer.from([0xff, 0xe0, 0, 0])), 'id3');
  assert.equal(detect(Buffer.from([0xff, 0xfb, 0x90])), 'unknown', 'three bytes');
  assert.equal(detect(Buffer.from([0xff, 0xc0, 0x90, 0])), 'unknown', 'the sync bits are not all set');
  assert.equal(detect(Buffer.from([0x00, 0xfb, 0x90, 0])), 'unknown');
  assert.equal(detect(Buffer.from([0xfe, 0xfb, 0x90, 0])), 'unknown');
  assert.equal(detect(Buffer.alloc(0)), 'unknown');
});

test('reading and writing refuse what they cannot do, in words', () => {
  assert.throws(() => readTags(Buffer.from('random bytes that are not audio')), (e: Error) => e instanceof Unsupported && e.message === 'not an ID3-tagged, FLAC or MP4 file');
  assert.throws(() => applyWrite(Buffer.from('random bytes that are not audio'), { set: { TITLE: 'x' } }), (e: Error) => e instanceof Unsupported && e.message === 'not an ID3-tagged, FLAC or MP4 file');
  assert.throws(() => applyWrite(Buffer.from('OggS....'), { set: { TITLE: 'x' } }), (e: Error) => e instanceof Unsupported && e.message === 'Ogg and Opus files cannot be written here');
  assert.throws(() => readTags(Buffer.from('OggS\u0000\u0002')), (e: Error) => e instanceof Unsupported && /Ogg and Opus files are not read here/.test(e.message));
  const v22 = tag22(f22('TT2', cstr(0, 'x')));
  assert.throws(() => applyWrite(v22, { set: { TITLE: 'y' } }), /ID3v2\.2 tags are read, not written/);
  // pictures handed to a write are checked again: the bytes, the type, and the claimed mime
  const forged = { type: 3, mime: 'image/jpeg', description: '', data: PNG };
  assert.throws(() => applyWrite(AUDIO, { pictures: { add: [forged] } }), /the picture says image\/jpeg but is image\/png/);
  assert.throws(() => applyWrite(AUDIO, { pictures: { replace: [forged] } }), /the picture says image\/jpeg/);
  assert.throws(() => applyWrite(AUDIO, { pictures: { add: [{ ...forged, mime: 'image/png', type: 99 }] } }), /a picture type is 0 to 20/);
  assert.throws(() => applyWrite(AUDIO, { pictures: { add: [{ ...forged, mime: 'image/png', data: Buffer.from('nope') }] } }), /not a JPEG, PNG, GIF or WebP/);
  assert.doesNotThrow(() => applyWrite(AUDIO, { pictures: { add: [{ ...forged, mime: 'image/png', description: 'd' }] } }));
  // the input is never changed
  const copy = Buffer.from(AUDIO);
  applyWrite(AUDIO, { set: { TITLE: 'x' } });
  assert.deepEqual(AUDIO, copy);
  // pictures: replace, removeTypes, add and removeAll in their order, and nothing means no change
  const a = makePicture(PNG, { type: 3, description: 'front' });
  const b = makePicture(PNG, { type: 4, description: 'back' });
  const c = makePicture(PNG, { type: 5, description: 'leaflet' });
  const base = applyWrite(AUDIO, { pictures: { add: [a, b] } });
  const kinds = (f: Buffer) => readTags(f).pictures.map((p) => p.description);
  assert.deepEqual(kinds(applyWrite(base, { set: { TITLE: 'x' } })), ['front', 'back'], 'untouched');
  assert.deepEqual(kinds(applyWrite(base, { pictures: {} })), ['front', 'back']);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { replace: [c] } })), ['leaflet']);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { removeAll: true, add: [c] } })), ['leaflet']);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { removeTypes: [3] } })), ['back']);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { removeTypes: [3], add: [c] } })), ['back', 'leaflet']);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { replace: [c], removeTypes: [5] } })), []);
  assert.deepEqual(kinds(applyWrite(base, { pictures: { replace: [c], removeAll: true } })), ['leaflet'], 'replace wins over removeAll');
});

test('writing ID3 in place: a tag that fits keeps the audio where it was, to the byte', () => {
  const edit = { set: { TITLE: 'Title', ARTIST: 'Artist' } };
  const grown = applyWrite(AUDIO, edit);
  const bodySize = rawFrames(grown).reduce((n, f) => n + 10 + f.data.length, 0);
  assert.equal(grown.length, 10 + bodySize + 2048 + AUDIO.length, 'a fresh tag has 2048 bytes of padding');
  // a tag whose frames fill it exactly: the same edit changes nothing in size
  const snug = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0]), syncsafe(bodySize), grown.subarray(10, 10 + bodySize), AUDIO]);
  assert.equal(applyWrite(snug, edit).length, snug.length, 'exactly full still fits');
  assert.deepEqual(applyWrite(snug, edit), snug);
  const bigger = applyWrite(snug, { set: { TITLE: 'Title!', ARTIST: 'Artist' } });
  assert.equal(bigger.length - snug.length, 1 + 2048);
  assert.deepEqual([...bigger.subarray(bigger.length - AUDIO.length)], [...AUDIO]);
  // a v2.4 footer counts as part of the old tag and is replaced by padding, with its flag cleared
  const footered = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0x10]), syncsafe(bodySize), grown.subarray(10, 10 + bodySize), Buffer.from('3DI'), Buffer.from([4, 0, 0x10]), syncsafe(bodySize), AUDIO]);
  const refit = applyWrite(footered, edit);
  assert.equal(refit.length, footered.length, 'the footer\'s 10 bytes were room enough');
  assert.equal(refit[5], 0, 'the footer flag is cleared');
  assert.deepEqual([...refit.subarray(refit.length - AUDIO.length)], [...AUDIO]);
  assert.equal(refit.includes('3DI'), false);
  // the 0x10 bit means a footer only in 2.4
  const v3 = Buffer.concat([tag(3, [frame(3, 'TIT2', txt(0, 'x'))], { flags: 0x10, padding: 5 }), AUDIO]);
  const v3out = applyWrite(v3, { set: { ALBUM: 'a' } });
  assert.deepEqual([...v3out.subarray(v3out.length - AUDIO.length)], [...AUDIO]);
  assert.equal(readTags(v3out).fields.TITLE![0], 'x');
  // a v2.3 tag keeps being v2.3, a v2.4 tag 2.4, and unmanaged frames are carried ahead of nothing
  const priv = Buffer.concat([tag(4, [frame(4, 'PRIV', Buffer.from('owner\0abc')), frame(4, 'TIT2', txt(0, 'x')), frame(4, 'TIME', txt(0, '1200')), frame(4, 'TCON', txt(0, 'Rock'))]), AUDIO]);
  const out = rawFrames(applyWrite(priv, { remove: ['TITLE', 'GENRE'] }));
  assert.deepEqual(out.map((f) => f.id), ['PRIV'], 'managed frames, TIME among them, are rebuilt or dropped; PRIV stays');
  const every = ['TIT2', 'TPE1', 'TALB', 'TPE2', 'TCOM', 'TBPM', 'TSRC', 'TCON', 'TRCK', 'TPOS', 'TDRC', 'TYER', 'TDAT', 'TIME', 'COMM', 'USLT', 'TXXX', 'UFID', 'APIC'];
  const loaded = Buffer.concat([tag(4, every.map((id) => frame(4, id, Buffer.from([0, 0x41, 0x42, 0x43])))), AUDIO]);
  assert.deepEqual(rawFrames(applyWrite(loaded, { remove: ['TITLE', 'ARTIST', 'ALBUM', 'ALBUMARTIST', 'COMPOSER', 'BPM', 'ISRC', 'GENRE', 'TRACKNUMBER', 'DISCNUMBER', 'DATE', 'COMMENT', 'LYRICS'] })).map((f) => f.id), [], 'every managed frame id is dropped when it is not rewritten');
  const v3loaded = Buffer.concat([tag(3, every.map((id) => frame(3, id, Buffer.from([0, 0x41, 0x42, 0x43])))), AUDIO]);
  assert.deepEqual(rawFrames(applyWrite(v3loaded, { remove: ['TITLE', 'ARTIST', 'ALBUM', 'ALBUMARTIST', 'COMPOSER', 'BPM', 'ISRC', 'GENRE', 'TRACKNUMBER', 'DISCNUMBER', 'DATE', 'COMMENT', 'LYRICS'] })).map((f) => f.id), []);
});

test('planWrite: sizes, changed fields, picture counts and warnings that are true', () => {
  const file = applyWrite(AUDIO, { set: { TITLE: 'Old', ARTIST: 'Same' } });
  const same = planWrite(file, { set: { TITLE: 'Old' } });
  assert.deepEqual([same.fieldsChanged, same.warnings, same.inPlace, same.bytesBefore, same.bytesAfter], [[], [], true, file.length, file.length]);
  const changed = planWrite(file, { set: { TITLE: 'New', ALBUM: 'x' }, remove: ['ARTIST'] });
  assert.deepEqual([changed.format, changed.fieldsChanged, changed.warnings, changed.picturesBefore, changed.picturesAfter], ['id3', ['ALBUM', 'ARTIST', 'TITLE'], [], 0, 0]);
  const withPic = planWrite(file, { pictures: { add: [makePicture(PNG)] } });
  assert.deepEqual([withPic.picturesBefore, withPic.picturesAfter, withPic.fieldsChanged], [0, 1, []]);
  const growing = planWrite(AUDIO, { set: { TITLE: 'x' } });
  assert.equal(growing.inPlace, false);
  assert.ok(growing.bytesAfter > growing.bytesBefore);
  // a value this format cannot hold comes back as a warning; removing or emptying a field is not one
  assert.deepEqual(planWrite(file, { set: { 'MY-KEY': 'v' } }).warnings, ['MY-KEY was not kept by this format']);
  assert.deepEqual(planWrite(file, { set: { 'MY-KEY': ['a', 'b'] } }).warnings, ['MY-KEY was not kept by this format']);
  assert.deepEqual(planWrite(file, { set: { 'MY-KEY': '' } }).warnings, []);
  assert.deepEqual(planWrite(file, { set: { 'MY-KEY': [] } }).warnings, []);
  assert.deepEqual(planWrite(file, { set: { TITLE: '' } }).warnings, []);
  assert.deepEqual(planWrite(flac({ padding: 100 }), { set: { 'MY-KEY': 'v' } }).warnings, [], 'FLAC keeps any name Vorbis allows, so there is nothing to warn about');
  assert.deepEqual(planWrite(mp4({ moovFirst: true, ilst: [] }), { set: { 'MY-KEY': 'v' } }).warnings, []);
  assert.equal(planWrite(flac({ padding: 100 }), { set: { TITLE: 'x' } }).format, 'flac');
});

test('UTF-16 text with no terminator, a lone FF byte that is not a BOM, 64-bit atom sizes with a high word, and stray atoms inside a freeform item', () => {
  // no terminator in a UTF-16 description: the whole of it is the description, so the lyrics are empty and nothing is cut in the middle
  const body = Buffer.concat([Buffer.from([1]), Buffer.from('eng'), Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00, 0x43, 0x00])]);
  assert.deepEqual(readTags(Buffer.concat([tag(4, [frame(4, 'USLT', body)]), AUDIO])).fields, { LYRICS: [''] });
  // FF followed by something that is not FE is text, not a byte order mark
  assert.deepEqual(readTags(Buffer.concat([tag(4, [frame(4, 'TIT2', Buffer.from([1, 0xff, 0x41, 0x00, 0x42, 0x00]))]), AUDIO])).fields.TITLE?.[0]?.length, 2);
  assert.deepEqual(readTags(Buffer.concat([tag(4, [frame(4, 'TIT2', Buffer.from([1, 0xff, 0xfe, 0x41, 0x00]))]), AUDIO])).fields.TITLE, ['A']);
  // a 64-bit size whose high word is not zero is really that big
  const big = Buffer.concat([be(1), Buffer.from('moov'), be(1), be(16)]);
  assert.throws(() => readTags(Buffer.concat([ftypAtom, big, mdatAtom])), /"moov" atom runs past its container/);
  assert.equal(readTags(Buffer.concat([ftypAtom, Buffer.concat([be(1), Buffer.from('moov'), be(0), be(16)]), mdatAtom])).format, 'mp4', 'with a high word of zero the same atom is just 16 bytes');
  // inside a freeform item only mean, name and data atoms count; the key stays the one the name atom gave
  const stray = atom('----', atom('mean', be(0), Buffer.from('com.apple.iTunes')), atom('name', be(0), Buffer.from('GOOD')), atom('junk', be(0), Buffer.from('BAD')), adata(1, Buffer.from('v')));
  assert.deepEqual(readTags(withIlst(stray)).fields, { GOOD: ['v'] });
});
