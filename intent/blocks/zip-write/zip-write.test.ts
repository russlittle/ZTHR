import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';
import { unzip } from '../docparse/index.ts';
import { ArchiveError, SizeMismatch, UnsafePath, Zip64Required, collect, dosTime, listTar, listZip, readZipEntry, safePath, tarBuffer, tarStream, uniquePath, zipBuffer, zipStream, type Entry } from './index.ts';

const T = new Date('2026-03-05T14:07:09Z');
const text = 'The quick brown fox jumps over the lazy dog. '.repeat(200);
const contents = (zip: Buffer) => {
  const { entries } = listZip(zip);
  return Object.fromEntries(entries.map((e) => [e.name, e.dir ? null : readZipEntry(zip, e).toString('utf8')]));
};
async function* gen<T>(...xs: T[]): AsyncGenerator<T> {
  for (const x of xs) yield x;
}

test('a zip round trips through our reader and through docparse, with the CRC and sizes right', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: 'hello' }, { name: 'dir/b.txt', data: text }, { name: 'empty.txt', data: '' }], { now: T });
  assert.deepEqual(contents(zip), { 'a.txt': 'hello', 'dir/b.txt': text, 'empty.txt': '' });
  const { entries } = listZip(zip);
  assert.deepEqual(entries.map((e) => [e.name, e.uncompressedSize, e.crc32]), [['a.txt', 5, crc32('hello')], ['dir/b.txt', text.length, crc32(text)], ['empty.txt', 0, 0]]);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  const viaDocparse = unzip(zip);
  assert.equal(viaDocparse.get('dir/b.txt')!.toString(), text, 'a different reader agrees');
  assert.equal(zip.length < text.length, true, 'the repeated text was compressed');
});

test('compression is used when it helps, stored otherwise, and can be forced either way', async () => {
  const random = Buffer.from(Array.from({ length: 2000 }, (_, i) => (i * 7919 + (i >> 3) * 104729) % 251));
  const png = Buffer.from('\u0089PNG'.repeat(300), 'latin1');
  const zip = await zipBuffer([{ name: 'text.txt', data: text }, { name: 'tiny.txt', data: 'a' }, { name: 'photo.png', data: png }, { name: 'forced.bin', data: random, method: 'store' }, { name: 'forced.txt', data: 'abc', method: 'deflate' }], { now: T });
  const m = Object.fromEntries(listZip(zip).entries.map((e) => [e.name, e.method]));
  assert.deepEqual(m, { 'text.txt': 8, 'tiny.txt': 0, 'photo.png': 0, 'forced.bin': 0, 'forced.txt': 8 });
  assert.equal(readZipEntry(zip, listZip(zip).entries[3]!).equals(random), true);
});

test('names are UTF-8 (flag bit 11), folders end with a slash, and modes and times survive', async () => {
  const mtime = new Date('2025-12-31T23:59:58Z');
  const zip = await zipBuffer([{ name: 'r\u00e9sum\u00e9/\u65e5\u672c\u8a9e.txt', data: 'x', mtime, mode: 0o600 }, { name: 'r\u00e9sum\u00e9/', mtime }, { name: 'bin/run.sh', data: '#!/bin/sh', mode: 0o755, comment: 'runs it' }], { now: T, comment: 'made here' });
  const l = listZip(zip);
  assert.equal(l.comment, 'made here');
  const [a, d, r] = l.entries;
  assert.equal(a!.name, 'r\u00e9sum\u00e9/\u65e5\u672c\u8a9e.txt');
  assert.equal(a!.flags & 0x0800, 0x0800);
  assert.deepEqual([a!.mode.toString(8), d!.mode.toString(8), r!.mode.toString(8)], ['600', '755', '755']);
  assert.deepEqual([d!.dir, d!.name, d!.uncompressedSize], [true, 'r\u00e9sum\u00e9/', 0]);
  assert.equal(a!.mtime.toISOString(), '2025-12-31T23:59:58.000Z', 'the extended timestamp keeps the exact second');
  assert.deepEqual(dosTime(new Date('2026-03-05T14:07:09Z')), { date: ((2026 - 1980) << 9) | (3 << 5) | 5, time: (14 << 11) | (7 << 5) | 4 });
  assert.deepEqual(dosTime(new Date('1970-01-01T00:00:00Z')), { date: 33, time: 0 }, 'clamped to 1980');
  assert.equal(dosTime(new Date('2200-01-01T00:00:00Z')).date >> 9, 127, 'clamped to 2107');
});

test('unsafe names are refused whatever their disguise', () => {
  const bad = ['/etc/passwd', '../x', 'a/../../x', 'a/..', '..', 'C:\\Windows\\x', 'c:/x', 'a\\b', 'a//b', './', 'a/./b', '', 'a\0b', 'a\nb', 'a/\u0007', 'CON', 'dir/nul.txt', 'trailing.', 'space ', 'a:b', 'what?', 'x'.repeat(256), `${'d/'.repeat(70)}f`, 'a'.repeat(1100)];
  for (const n of bad) assert.throws(() => safePath(n), UnsafePath, JSON.stringify(n.slice(0, 30)));
  assert.equal(safePath('./a/b.txt'), 'a/b.txt');
  assert.equal(safePath('a/b/'), 'a/b/');
  assert.equal(safePath('caf\u0065\u0301.txt'), 'caf\u00e9.txt', 'names are normalised to NFC');
  assert.equal(safePath('..hidden'), '..hidden', 'a name that merely starts with dots is fine');
  assert.equal(safePath('v1.2.3/notes.md'), 'v1.2.3/notes.md');
});

test('a duplicate name (even differing only in case) and a folder with content are refused', async () => {
  await assert.rejects(zipBuffer([{ name: 'a.txt', data: '1' }, { name: 'A.TXT', data: '2' }]), (e: Error) => e instanceof UnsafePath && /already in the archive/.test(e.message));
  await assert.rejects(zipBuffer([{ name: 'dir/', data: 'oops' }]), ArchiveError);
  await assert.rejects(zipBuffer([{ name: '../escape', data: 'x' }]), UnsafePath);
  await assert.rejects(tarBuffer([{ name: 'a', data: '1' }, { name: 'A', data: '2' }]), UnsafePath);
  assert.equal(uniquePath('report.pdf', new Set()), 'report.pdf');
  assert.equal(uniquePath('report.pdf', new Set(['Report.PDF'])), 'report (1).pdf');
  assert.equal(uniquePath('d/report.tar.gz', new Set(['d/report.tar.gz', 'd/report (1).tar.gz'])), 'd/report (2).tar.gz');
  assert.equal(uniquePath('README', new Set(['readme'])), 'README (1)');
});

test('streamed entries are written with a data descriptor, and the CRC and sizes are right', async () => {
  const chunks = [Buffer.from('chunk one, '), Buffer.from('chunk two, '), 'and three'];
  const zip = await zipBuffer([{ name: 's.txt', data: gen(...chunks), size: 31 }, { name: 'after.txt', data: 'next' }], { now: T });
  const l = listZip(zip);
  const s = l.entries[0]!;
  assert.equal(s.flags & 0x0008, 0x0008);
  assert.equal(s.crc32, crc32('chunk one, chunk two, and three'));
  assert.equal(readZipEntry(zip, s).toString(), 'chunk one, chunk two, and three');
  assert.equal(readZipEntry(zip, l.entries[1]!).toString(), 'next');
  assert.equal(zip.readUInt16LE(4), 20, 'with a small size hint, no ZIP64 header is needed');
  assert.equal(l.zip64, false);
  assert.equal(unzip(zip).get('s.txt')!.toString(), 'chunk one, chunk two, and three');
});

test('a streamed entry of unknown size gets a ZIP64-ready header and a 64-bit descriptor', async () => {
  const zip = await zipBuffer([{ name: 's.bin', data: gen(Buffer.alloc(1000, 7)) }], { now: T });
  assert.equal(zip.readUInt16LE(4), 45);
  const l = listZip(zip);
  assert.equal(l.entries[0]!.uncompressedSize, 1000);
  assert.equal(readZipEntry(zip, l.entries[0]!).equals(Buffer.alloc(1000, 7)), true);
  const stored = await zipBuffer([{ name: 's.bin', data: gen(Buffer.from('abc')), method: 'store' }], { now: T });
  assert.equal(readZipEntry(stored, listZip(stored).entries[0]!).toString(), 'abc');
});

test('streaming is lazy: bytes come out before later entries are asked for, and a wrong size hint or a failing source stops the archive', async () => {
  const log: string[] = [];
  async function* entries(): AsyncGenerator<Entry> {
    log.push('make 1');
    yield { name: 'one.txt', data: 'first entry' };
    log.push('make 2');
    yield { name: 'two.txt', data: 'second entry' };
  }
  const it = zipStream(entries(), { now: T });
  const first = await it.next();
  const firstLen = (first.value as Buffer).length;
  log.push(`got ${firstLen} bytes`);
  assert.deepEqual(log, ['make 1', `got ${firstLen} bytes`], 'the first entry\'s bytes came before the second was made');
  await it.next();
  await it.next();
  assert.ok(log.includes('make 2'));
  await assert.rejects(zipBuffer([{ name: 'x', data: gen(Buffer.from('abc')), size: 5 }]), SizeMismatch);
  async function* failing() {
    yield Buffer.from('some bytes');
    throw new Error('disk gone');
  }
  await assert.rejects(zipBuffer([{ name: 'x', data: failing() }]), /disk gone/);
});

test('ZIP64: forced everywhere, and triggered by a low size threshold, the archive reads back and passes the CRC check', async () => {
  const entries: Entry[] = [{ name: 'a.txt', data: text }, { name: 'b.bin', data: Buffer.alloc(500, 1) }, { name: 'c.txt', data: gen(Buffer.from(text)) }, { name: 'd/', mtime: T }];
  const forced = await zipBuffer(entries, { now: T, zip64: 'always' });
  const lf = listZip(forced);
  assert.equal(lf.zip64, true);
  assert.deepEqual(Object.keys(contents(forced)), ['a.txt', 'b.bin', 'c.txt', 'd/']);
  assert.equal(readZipEntry(forced, lf.entries[2]!).toString(), text);
  assert.ok(forced.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06])), 'a ZIP64 end record');
  assert.ok(forced.includes(Buffer.from([0x50, 0x4b, 0x06, 0x07])), 'and its locator');
  const low = await zipBuffer([{ name: 'small.txt', data: 'tiny' }, { name: 'big.bin', data: Buffer.alloc(600, 9), method: 'store' }, { name: 'after.txt', data: 'after the big one' }], { now: T, zip64Threshold: 300 });
  const ll = listZip(low);
  assert.equal(ll.zip64, true, 'one entry past the threshold makes the end records ZIP64');
  assert.deepEqual(ll.entries.map((e) => e.uncompressedSize), [4, 600, 17]);
  assert.equal(readZipEntry(low, ll.entries[2]!).toString(), 'after the big one', 'an entry whose offset is past the threshold is found through its ZIP64 extra field');
  assert.ok(ll.entries[2]!.offset >= 300);
});

test('ZIP64 is required, and refused when turned off or when a streamed entry outgrows its header', async () => {
  await assert.rejects(zipBuffer([{ name: 'big', data: Buffer.alloc(600), method: 'store' }], { zip64: 'never', zip64Threshold: 300 }), Zip64Required);
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x' }], { zip64: 'never', zip64Threshold: 0 }), Zip64Required);
  await assert.rejects(zipBuffer([{ name: 's', data: gen(Buffer.alloc(600)), method: 'store' }], { zip64: 'never', zip64Threshold: 300 }), Zip64Required);
  await assert.rejects(zipBuffer([{ name: 'big', data: gen(Buffer.alloc(1200)), size: 100, method: 'store' }], { zip64Threshold: 1000 }), (e: Error) => e instanceof Zip64Required && /grew past 4 GiB/.test(e.message));
  const ok = await zipBuffer([{ name: 'big', data: gen(Buffer.alloc(1200)), size: 1200, method: 'store' }], { zip64Threshold: 1000, now: T });
  assert.equal(listZip(ok).entries[0]!.uncompressedSize, 1200, 'told it is big, the header is ready for it');
});

test('65,535 entries or more switch the end records to ZIP64 on their own', async () => {
  async function* many(n: number): AsyncGenerator<Entry> {
    for (let i = 0; i < n; i++) yield { name: `f/${i}`, data: '', mtime: T };
  }
  const small = await zipBuffer(many(100), { now: T });
  assert.equal(listZip(small).zip64, false);
  const big = await zipBuffer(many(65_540), { now: T });
  const l = listZip(big);
  assert.equal(l.zip64, true);
  assert.equal(l.entries.length, 65_540);
  assert.equal(l.entries[65_539]!.name, 'f/65539');
  assert.equal(big.readUInt16LE(big.length - 22 + 10), 0xffff, 'the classic record says "see ZIP64"');
});

test('limits: entry count, total bytes and the zip comment', async () => {
  await assert.rejects(zipBuffer([{ name: 'a', data: '1' }, { name: 'b', data: '2' }, { name: 'c', data: '3' }], { maxEntries: 2 }), /more than 2 entries/);
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x'.repeat(100) }, { name: 'b', data: gen(Buffer.alloc(100)), size: 100 }], { maxTotalBytes: 150 }), /more than 150 bytes/);
  await assert.rejects(zipBuffer([], { comment: 'x'.repeat(70_000) }), /comment/);
  const empty = await zipBuffer([], { now: T });
  assert.equal(empty.length, 22, 'an empty archive is just the end record');
  assert.deepEqual(listZip(empty).entries, []);
});

test('the reader refuses damage: a changed byte fails the CRC, a cut file has no directory', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: 'hello world', method: 'store' }], { now: T });
  const e = listZip(zip).entries[0]!;
  const dmg = Buffer.from(zip);
  dmg[e.offset + 30 + 5 + 9 + 2] = dmg[e.offset + 30 + 5 + 9 + 2]! ^ 1;
  assert.throws(() => readZipEntry(dmg, listZip(dmg).entries[0]!), /CRC-32 does not match/);
  assert.throws(() => listZip(zip.subarray(0, zip.length - 10)), ArchiveError);
  assert.throws(() => listZip(Buffer.from('not a zip at all, not even close')), /no end-of-central-directory/);
  const lie = Buffer.from(zip);
  lie.writeUInt32LE(0xffffffff, lie.length - 22 + 16);
  assert.throws(() => listZip(lie), /ZIP64 is signalled but the locator is missing/);
});

const tools = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' });

test('independent readers agree: Python\'s zipfile verifies every CRC, including streamed and ZIP64 archives', async (t) => {
  if (tools('python3', ['--version']).error) return t.skip('python3 is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'zipw-'));
  try {
    const cases: [string, Buffer][] = [
      ['plain', await zipBuffer([{ name: 'a.txt', data: text }, { name: 'd/', mtime: T }, { name: 'd/\u00e9.bin', data: Buffer.alloc(3000, 5), method: 'store' }, { name: 'e.txt', data: '' }], { now: T })],
      ['streamed', await zipBuffer([{ name: 's.txt', data: gen(Buffer.from(text), Buffer.from(text)) }, { name: 't.txt', data: gen(Buffer.from('x')), size: 1 }], { now: T })],
      ['zip64', await zipBuffer([{ name: 'a.txt', data: text }, { name: 's.txt', data: gen(Buffer.from(text)) }], { now: T, zip64: 'always' })],
      ['zip64-low', await zipBuffer([{ name: 'a', data: Buffer.alloc(500, 3), method: 'store' }, { name: 'b', data: 'after' }], { now: T, zip64Threshold: 300 })],
    ];
    const files = cases.map(([label, zip]) => {
      const f = join(dir, `${label}.zip`);
      writeFileSync(f, zip);
      return f;
    });
    // one Python for all the archives, which starts up once instead of once for each
    const r = tools('python3', ['-I', '-c', 'import sys,zipfile\nfor f in sys.argv[1:]:\n    z=zipfile.ZipFile(f); bad=z.testzip(); print(bad is None, len(z.namelist()))', ...files]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, cases.length);
    cases.forEach(([label], k) => assert.match(lines[k]!, /^True \d+/, `${label}: ${lines[k]}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- tar

test('tar: headers have the right checksum and layout, data is padded to 512, and the end is two zero blocks', async () => {
  const tar = await tarBuffer([{ name: 'a.txt', data: 'hello', mtime: T, mode: 0o640 }, { name: 'dir/', mtime: T }, { name: 'dir/b.bin', data: Buffer.alloc(600, 2), mtime: T }], { now: T, uname: 'ana', gname: 'staff', uid: 1000, gid: 100 });
  assert.equal(tar.length, 512 + 512 + 512 + 512 + 1024 + 1024);
  assert.equal(tar.subarray(257, 263).toString('latin1'), 'ustar\0');
  assert.equal(tar.subarray(0, 5).toString(), 'a.txt');
  assert.equal(tar.subarray(100, 107).toString(), '0000640');
  assert.equal(tar.subarray(124, 135).toString(), '00000000005');
  assert.equal(tar.subarray(136, 147).toString(), (Math.floor(T.getTime() / 1000)).toString(8).padStart(11, '0'));
  assert.equal(tar.subarray(265, 268).toString(), 'ana');
  assert.ok(tar.subarray(tar.length - 1024).every((b) => b === 0));
  const l = listTar(tar);
  assert.deepEqual(l.map((e) => [e.name, e.type, e.size]), [['a.txt', '0', 5], ['dir/', '5', 0], ['dir/b.bin', '0', 600]]);
  assert.equal(l[0]!.data.toString(), 'hello');
  assert.equal(l[0]!.mode.toString(8), '640');
  const bad = Buffer.from(tar);
  bad[10] = bad[10]! ^ 1;
  assert.throws(() => listTar(bad), /checksum/);
});

test('tar: long paths use the prefix field when they can and a pax header when they cannot; non-ASCII names use pax', async () => {
  const mid = `${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(60)}/file.txt`;
  const long = `${'x'.repeat(120)}/${'y'.repeat(120)}/z.txt`;
  const unicode = 'caf\u00e9/\u65e5\u672c\u8a9e.txt';
  const tar = await tarBuffer([{ name: mid, data: '1' }, { name: long, data: '2' }, { name: unicode, data: '3' }], { now: T });
  const l = listTar(tar);
  assert.deepEqual(l.map((e) => e.name), [mid, long, unicode]);
  assert.deepEqual(l.map((e) => e.data.toString()), ['1', '2', '3']);
  const types: string[] = [];
  for (let p = 0; p < tar.length - 1024; ) {
    const h = tar.subarray(p, p + 512);
    if (h.every((b) => b === 0)) break;
    types.push(String.fromCharCode(h[156]!));
    p += 512 + Math.ceil(parseInt(h.subarray(124, 135).toString(), 8) / 512) * 512;
  }
  assert.deepEqual(types, ['0', 'x', '0', 'x', '0'], 'only the second and third needed pax headers');
  assert.equal(tar.subarray(345, 345 + 121).toString().startsWith('d'.repeat(60)), true, 'the first used the prefix field');
});

test('tar: sizes are checked, streamed entries need a size or are buffered, and huge sizes and fractional times go in pax records', async () => {
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.from('abc')), size: 5 }]), SizeMismatch);
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.from('abcdef')), size: 3 }]), SizeMismatch);
  const buffered = await tarBuffer([{ name: 'a', data: gen(Buffer.from('ab'), Buffer.from('cd')) }]);
  assert.equal(listTar(buffered)[0]!.data.toString(), 'abcd');
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.alloc(100)) }], { maxBuffer: 50 }), /has no size to stream by/);
  const streamed = await tarBuffer([{ name: 's', data: gen(Buffer.from('12'), Buffer.from('345')), size: 5 }]);
  assert.equal(listTar(streamed)[0]!.data.toString(), '12345');
  // A size over 8 GiB cannot be written in the 11 octal digits: it goes in a pax record (the data then fails the check, as it should).
  const it = tarStream([{ name: 'huge', data: gen(Buffer.from('x')), size: 0o77777777777 + 10, mtime: T }]);
  const first = (await it.next()).value as Buffer;
  const body = (await it.next()).value as Buffer;
  assert.equal(String.fromCharCode(first[156]!), 'x');
  assert.match(body.toString(), /^\d+ size=8589934601\n$/);
  const frac = await tarBuffer([{ name: 'f', data: 'x', mtime: new Date(1_700_000_000_250) }]);
  assert.equal(listTar(frac)[0]!.mtime, 1_700_000_000.25);
});

test('tar: unsafe names are refused the same way', async () => {
  for (const n of ['../x', '/abs', 'a\\b', 'C:/x', 'a/../b']) await assert.rejects(tarBuffer([{ name: n, data: 'x' }]), UnsafePath, n);
  await assert.rejects(tarBuffer([{ name: 'd/', data: 'x' }]), ArchiveError);
});

test('GNU tar reads what was written (when tar is installed)', async (t) => {
  if (tools('tar', ['--version']).error) return t.skip('tar is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'tarw-'));
  try {
    const tar = await tarBuffer([{ name: 'a.txt', data: 'hello' }, { name: 'dir/', mode: 0o755 }, { name: `${'x'.repeat(120)}/${'y'.repeat(120)}/z.txt`, data: 'deep' }, { name: 'caf\u00e9.txt', data: 'accent' }], { now: T });
    const f = join(dir, 'a.tar');
    writeFileSync(f, tar);
    const r = tools('tar', ['-tf', f, '--quoting-style=literal']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split('\n'), ['a.txt', 'dir/', `${'x'.repeat(120)}/${'y'.repeat(120)}/z.txt`, 'caf\u00e9.txt']);
    const out = join(dir, 'out');
    spawnSync('mkdir', [out]);
    assert.equal(tools('tar', ['-xf', f, '-C', out]).status, 0);
    assert.equal(tools('cat', [join(out, 'a.txt')]).stdout, 'hello');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collect gathers a stream, and inflate of a written entry matches what went in', async () => {
  const zip = await collect(zipStream([{ name: 'a.txt', data: text }], { now: T }));
  const e = listZip(zip).entries[0]!;
  const raw = zip.subarray(e.offset + 30 + 5 + 9, e.offset + 30 + 5 + 9 + e.compressedSize);
  assert.equal(inflateRawSync(raw).toString(), text, 'a raw deflate stream any reader can inflate');
  assert.equal(e.mtime.toISOString(), T.toISOString().replace('.000Z', '.000Z'));
});

// ---------------------------------------------------------------- reader hardening

const CEN = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
/** Offset of the first central-directory record. */
const cenAt = (zip: Buffer) => zip.indexOf(CEN);
/** Replaces a name in both headers with another of the same length. */
const rename = (zip: Buffer, from: string, to: string) => {
  assert.equal(from.length, Buffer.byteLength(to));
  const out = Buffer.from(zip);
  for (let i = out.indexOf(from); i >= 0; i = out.indexOf(from, i + 1)) out.write(to, i);
  return out;
};

test('a stored size that is smaller than what the entry really inflates to is refused while inflating, not after', async () => {
  const zip = await zipBuffer([{ name: 'bomb.bin', data: Buffer.alloc(8_000_000), method: 'deflate' }], { now: T });
  assert.ok(zip.length < 100_000, 'eight megabytes of zeros deflate to a few kilobytes');
  const lie = Buffer.from(zip);
  lie.writeUInt32LE(10, cenAt(lie) + 24);
  assert.throws(() => readZipEntry(lie, listZip(lie).entries[0]!), /local header/, 'a lie told only in the directory is caught by the local header');
  lie.writeUInt32LE(10, 22);
  const e = listZip(lie).entries[0]!;
  assert.equal(e.uncompressedSize, 10);
  const rssBefore = process.memoryUsage().arrayBuffers;
  assert.throws(() => readZipEntry(lie, e), (err: Error) => err instanceof ArchiveError && /more than the 10 bytes/.test(err.message));
  assert.ok(process.memoryUsage().arrayBuffers - rssBefore < 5_000_000, 'the output buffer was never grown to the real size');
  // The honest entry still reads.
  assert.equal(readZipEntry(zip, listZip(zip).entries[0]!).length, 8_000_000);
});

test('an entry that declares more than the configurable cap is refused before any data is inflated', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: text }, { name: 'empty', data: '', method: 'deflate' }], { now: T });
  const [a, empty] = listZip(zip).entries;
  assert.throws(() => readZipEntry(zip, a!, { maxBytes: a!.uncompressedSize - 1 }), (err: Error) => err instanceof ArchiveError && /limit of/.test(err.message));
  assert.equal(readZipEntry(zip, a!, { maxBytes: a!.uncompressedSize }).toString(), text, 'a cap equal to the size is fine');
  assert.equal(readZipEntry(zip, empty!).length, 0, 'an empty deflate entry (a zero-size limit would be invalid for zlib) reads as empty');
  const forged: ZipEntryInfoLike = { ...a!, uncompressedSize: 2 ** 40 };
  assert.throws(() => readZipEntry(zip, forged as never), /limit of/);
});
type ZipEntryInfoLike = ReturnType<typeof listZip>['entries'][number];

test('garbage in a deflate stream and an unsupported or encrypted entry come back as ArchiveError, never as a zlib error', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: text }], { now: T });
  const e = listZip(zip).entries[0]!;
  const bad = Buffer.from(zip);
  bad.fill(0xff, e.offset + 30 + 5 + 9, e.offset + 30 + 5 + 9 + 20);
  assert.throws(() => readZipEntry(bad, listZip(bad).entries[0]!), ArchiveError);
  const odd = Buffer.from(zip);
  odd.writeUInt16LE(12, e.offset + 8);
  assert.throws(() => readZipEntry(odd, { ...e, method: 12 }), /unsupported method 12/);
  assert.throws(() => readZipEntry(zip, { ...e, flags: e.flags | 1 }), /encrypted/);
  assert.throws(() => readZipEntry(zip, { ...e, offset: -1 }), ArchiveError);
  assert.throws(() => readZipEntry(zip, { ...e, offset: 1.5 }), ArchiveError);
});

test('zip-slip names in an archive are refused when it is listed', async () => {
  const base = await zipBuffer([{ name: 'aaaaaaaaaaa', data: 'x' }], { now: T });
  for (const bad of ['../evil.txt', '/etc/passwd', 'a/../../b.t', 'a\\..\\bb.txt', 'C:/winn.txt', 'c:win.txt..', '..\\evilt.tx', 'a/b/../../c', 'ab\u0000cdefghij', 'ab\ncdefghij']) {
    assert.equal(Buffer.byteLength(bad), 11, bad);
    assert.throws(() => listZip(rename(base, 'aaaaaaaaaaa', bad)), (e: Error) => e instanceof ArchiveError && /unsafe name/.test(e.message), JSON.stringify(bad));
  }
  for (const ok of ['..hidden.tx', 'a/b..c/d.tx', 'v1.2.3/n.md', 'dir/']) {
    const padded = ok.padEnd(11, 'x');
    assert.equal(listZip(rename(base, 'aaaaaaaaaaa', padded)).entries[0]!.name, padded);
  }
  // A name that climbs out is refused even when only the directory entry carries it.
  const dir = await zipBuffer([{ name: 'abc/', mtime: T }], { now: T });
  assert.throws(() => listZip(rename(dir, 'abc/', '../.')), ArchiveError);
});

test('ZIP64 fields that overflow, run short or point outside the file are refused as ArchiveError', async () => {
  const z64 = await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }], { now: T, zip64: 'always' });
  const c = cenAt(z64);
  const nlen = z64.readUInt16LE(c + 28);
  const xlen = z64.readUInt16LE(c + 30);
  const zextra = c + 46 + nlen + xlen - 28; // the ZIP64 field: id, size, usize, csize, offset
  assert.equal(z64.readUInt16LE(zextra), 1);
  assert.doesNotThrow(() => listZip(z64));
  for (const [what, at] of [['usize', 4], ['csize', 12], ['offset', 20]] as const) {
    const big = Buffer.from(z64);
    big.writeBigUInt64LE(0xffffffffffffffffn, zextra + at);
    assert.throws(() => listZip(big), (e: Error) => e instanceof ArchiveError && /too large|outside/.test(e.message), what);
    const unsafe = Buffer.from(z64);
    unsafe.writeBigUInt64LE(2n ** 53n, zextra + at);
    assert.throws(() => listZip(unsafe), ArchiveError, `${what} just past 2^53`);
  }
  const short = Buffer.from(z64);
  short.writeUInt16LE(8, zextra + 2);
  assert.throws(() => listZip(short), (e: Error) => e instanceof ArchiveError && !(e instanceof RangeError), 'a ZIP64 field too short for the sizes that need it');
  const eocd = z64.length - 22;
  const z = Number(z64.readBigUInt64LE(eocd - 20 + 8));
  for (const at of [32, 40, 48]) {
    const big = Buffer.from(z64);
    big.writeBigUInt64LE(0xffffffffffffffffn, z + at);
    assert.throws(() => listZip(big), ArchiveError, `end record field at ${at}`);
  }
  const loc = Buffer.from(z64);
  loc.writeBigUInt64LE(2n ** 60n, eocd - 20 + 8);
  assert.throws(() => listZip(loc), ArchiveError, 'a locator that points past the file');
});

test('a central directory that overlaps its entries, or counts more records than it can hold, is refused', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }, { name: 'b.txt', data: 'world', method: 'store' }], { now: T });
  const c = cenAt(zip);
  const more = Buffer.from(zip);
  more.writeUInt16LE(60_000, more.length - 22 + 10);
  assert.throws(() => listZip(more), /holds fewer than|damaged/);
  const long = Buffer.from(zip);
  long.writeUInt32LE(c, c + 20); // the first entry's data would run into the directory
  assert.throws(() => listZip(long), /overlaps/);
});

test('a local header that disagrees with the central directory is refused', async () => {
  const stored = await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }], { now: T });
  const e = listZip(stored).entries[0]!;
  const o = e.offset;
  const patched = (f: (b: Buffer) => void) => {
    const b = Buffer.from(stored);
    f(b);
    return b;
  };
  const read = (b: Buffer) => () => readZipEntry(b, listZip(b).entries[0]!);
  assert.equal(readZipEntry(stored, e).toString(), 'hello');
  assert.throws(read(patched((b) => b.write('b.txt', o + 30))), /local header.*name/);
  assert.throws(read(patched((b) => b.writeUInt16LE(8, o + 8))), /local header.*method/);
  assert.throws(read(patched((b) => b.writeUInt32LE(0x12345678, o + 14))), /local header.*CRC/);
  assert.throws(read(patched((b) => b.writeUInt32LE(6, o + 18))), /local header.*size/);
  assert.throws(read(patched((b) => b.writeUInt32LE(4, o + 22))), /local header.*size/);
  assert.throws(read(patched((b) => b.writeUInt16LE(b.readUInt16LE(o + 6) | 8, o + 6))), /local header.*flags/);
  // A streamed entry keeps its sizes in the descriptor, so zeros in its local header are right.
  const streamed = await zipBuffer([{ name: 's.txt', data: gen(Buffer.from('hello')), method: 'store' }], { now: T });
  assert.equal(readZipEntry(streamed, listZip(streamed).entries[0]!).toString(), 'hello');
  assert.throws(() => {
    const b = Buffer.from(streamed);
    b.write('t.txt', b.indexOf('s.txt'));
    readZipEntry(b, listZip(b).entries[0]!);
  }, /local header.*name/);
  // ZIP64 local headers carry 0xffffffff and the real sizes in the extra field.
  const z64 = await zipBuffer([{ name: 'a.txt', data: text }], { now: T, zip64: 'always' });
  assert.equal(readZipEntry(z64, listZip(z64).entries[0]!).toString(), text);
});

// ---------------------------------------------------------------- names, sizes and records, pinned one behaviour at a time

/** The central-directory record of entry i, as offsets into the buffer. */
const central = (zip: Buffer, i = 0) => {
  let p = cenAt(zip);
  for (let k = 0; k < i; k++) p += 46 + zip.readUInt16LE(p + 28) + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  const nlen = zip.readUInt16LE(p + 28);
  const xlen = zip.readUInt16LE(p + 30);
  const clen = zip.readUInt16LE(p + 32);
  return { p, nlen, xlen, clen, version: zip.readUInt16LE(p + 6), csize: zip.readUInt32LE(p + 20), usize: zip.readUInt32LE(p + 24), offset: zip.readUInt32LE(p + 42), comment: zip.subarray(p + 46 + nlen + xlen, p + 46 + nlen + xlen + clen).toString('utf8') };
};
/** Deterministic bytes that deflate cannot shrink. */
const noise = (n: number) => {
  let x = 0x9e3779b9;
  return Buffer.from(Array.from({ length: n }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) & 255;
  }));
};
const localVersion = (zip: Buffer, offset: number) => zip.readUInt16LE(offset + 4);
async function run<T>(g: AsyncGenerator<Buffer, T>): Promise<{ chunks: Buffer[]; summary: T }> {
  const chunks: Buffer[] = [];
  for (;;) {
    const r = await g.next();
    if (r.done) return { chunks, summary: r.value };
    chunks.push(r.value);
  }
}

test('kill: path rules hold at their edges and say what is wrong', () => {
  const why = (n: string, re: RegExp, rules = {}) => assert.throws(() => safePath(n, rules), (e: Error) => e instanceof UnsafePath && re.test(e.message) && e.message.length < 150, String(n).slice(0, 20));
  const long = 'x'.repeat(300);
  const deep = 'd/'.repeat(100);
  why('', /needs a name/);
  why(5 as unknown as string, /needs a name/);
  why(`a\u0001${long}`, /control character/);
  why('a\u007fb', /control character/);
  why(`${long}\\y`, /backslash/);
  why(`/${long}`, /absolute path/);
  why(`C:${long}`, /drive letter/);
  why(`x:${long}`, /drive letter/);
  why(`ab/c:${'d'.repeat(30)}`, /every system/);
  why(`${deep}f`, /nested too deeply/);
  why(`${deep}/y`, /empty or "\."/, { maxDepth: 1000 });
  why(`${deep}./y`, /empty or "\."/, { maxDepth: 1000 });
  why(`${deep}../y`, /climbs out/, { maxDepth: 1000 });
  why(`${'x'.repeat(256)}/${long}`, /255 bytes/);
  why(`${'y'.repeat(200)}.`, /every system/);
  why('ok/name', /longer than 5 bytes/, { maxLength: 5 });
  assert.equal(safePath('a/b', { maxLength: 3 }), 'a/b', 'a name of exactly maxLength is allowed');
  assert.throws(() => safePath('a/b', { maxLength: 2 }), UnsafePath);
  const bytes = (n: number) => {
    const parts: string[] = [];
    for (let rem = n; rem > 0; rem -= 101) parts.push('x'.repeat(Math.min(100, rem)));
    return parts.join('/');
  };
  assert.equal(bytes(1024).length, 1024);
  assert.equal(safePath(bytes(1024)), bytes(1024), 'the default limit is 1024 bytes');
  assert.throws(() => safePath(bytes(1025)), /longer than 1024 bytes/);
  assert.equal(safePath(`${'d/'.repeat(63)}f`), `${'d/'.repeat(63)}f`);
  assert.equal(safePath(`${'d/'.repeat(63)}f/`).endsWith('f/'), true);
  assert.equal(safePath('d/'.repeat(64)), 'd/'.repeat(64), '64 levels is the default depth');
  assert.throws(() => safePath('d/d/d', { maxDepth: 2 }), /nested too deeply/);
  assert.equal(safePath('d/d', { maxDepth: 2 }), 'd/d');
  assert.equal(safePath('x'.repeat(255)), 'x'.repeat(255), 'a part of 255 bytes is fine');
  assert.equal(safePath('é'.repeat(127)).length, 127, '254 bytes of a two-byte letter');
  assert.throws(() => safePath('é'.repeat(128)), /255 bytes/, '256 bytes');
  for (const bad of ['con', 'CON.txt', 'prn', 'aux.x.y', 'nul', 'com1', 'COM9.log', 'lpt1', 'lpt9.txt', 'a/com5']) assert.throws(() => safePath(bad), UnsafePath, bad);
  for (const ok of ['xcon', 'console', 'conx', 'comx', 'com', 'com10', 'lptx', 'lpt', 'nully', 'auxiliary', 'prnt.txt', 'a/xnul']) assert.equal(safePath(ok), ok, ok);
  assert.throws(() => safePath('1:x'), UnsafePath, 'not a drive letter, but a colon is still refused');
  assert.equal(safePath('a/b/', { maxDepth: 2 }), 'a/b/');
});

test('kill: uniquePath numbers the stem before the first dot of the last part', async () => {
  assert.equal(uniquePath('.gitignore', new Set(['.gitignore'])), '.gitignore (1)');
  assert.equal(uniquePath('a/.b.c', new Set(['a/.b.c'])), 'a/.b (1).c');
  assert.equal(uniquePath('.a.b', new Set(['.a.b'])), '.a (1).b');
  assert.equal(uniquePath('d.x/file', new Set(['d.x/file'])), 'd.x/file (1)');
  await zipBuffer([{ name: '\u00df.txt', data: '1' }, { name: 'SS.txt', data: '2' }], { now: T });
  assert.equal(uniquePath('SS.txt', new Set(['\u00df.txt'])), 'SS.txt', 'case folding is lower-casing, so sharp s and SS are different names');
  assert.equal(uniquePath('x.tar.gz', new Set(['x.tar.gz', 'x (1).tar.gz', 'X (2).TAR.GZ'])), 'x (3).tar.gz');
});

test('kill: DOS dates keep their edges, and an entry with no extended timestamp reads back from them', async () => {
  assert.equal(dosTime(new Date('1980-06-15T10:20:30Z')).date >> 9, 0);
  assert.deepEqual(dosTime(new Date('1980-06-15T10:20:30Z')), { date: (0 << 9) | (6 << 5) | 15, time: (10 << 11) | (20 << 5) | 15 });
  assert.deepEqual(dosTime(new Date('2107-06-15T10:20:30Z')), { date: (127 << 9) | (6 << 5) | 15, time: (10 << 11) | (20 << 5) | 15 });
  const zip = await zipBuffer([{ name: 'a.txt', data: 'x', mtime: new Date('2026-03-05T14:07:08Z') }, { name: 'b.txt', data: 'y', mtime: new Date('2026-03-05T14:07:08Z') }], { now: T });
  const noUt = Buffer.from(zip);
  const c = central(noUt);
  noUt.writeUInt16LE(0x9999, c.p + 46 + c.nlen); // not a timestamp field any more
  assert.equal(listZip(noUt).entries[0]!.mtime.toISOString(), '2026-03-05T14:07:08.000Z', 'from the DOS fields: year, month, day, hour, minute, second');
  const noBit = Buffer.from(zip);
  const c2 = central(noBit, 1);
  noBit[c2.p + 46 + c2.nlen + 4] = 0; // the timestamp field says it holds no modification time
  noBit.writeUInt32LE(0, c2.p + 46 + c2.nlen + 5);
  assert.equal(listZip(noBit).entries[1]!.mtime.toISOString(), '2026-03-05T14:07:08.000Z');
  assert.equal(listZip(zip).entries[1]!.mtime.toISOString(), '2026-03-05T14:07:08.000Z');
});

test('kill: names ending in a compressed type are stored, others are deflated, and the method can be forced', async () => {
  const names = ['a.zip', 'a.gz', 'a.tgz', 'a.bz2', 'a.xz', 'a.zst', 'a.7z', 'a.rar', 'a.jpg', 'a.jpeg', 'b.JPG', 'a.png', 'a.gif', 'a.webp', 'a.avif', 'a.heic', 'a.mp3', 'a.m4a', 'a.aac', 'a.ogg', 'a.opus', 'a.flac', 'a.mp4', 'a.m4v', 'a.mov', 'a.webm', 'a.mkv', 'a.avi', 'a.pdf', 'a.docx', 'a.xlsx', 'a.pptx', 'a.odt', 'a.ods', 'a.jar', 'a.woff', 'a.woff2'];
  const keep = ['azip', 'a.png.txt', 'a.zipx', 'a.pngs', 'a.txt', 'a.jpe', 'a.woff3', 'apng'];
  const z = await zipBuffer([...names, ...keep].map((name) => ({ name, data: text })), { now: T });
  const m = Object.fromEntries(listZip(z).entries.map((e) => [e.name, e.method]));
  for (const n of names) assert.equal(m[n], 0, n);
  for (const n of keep) assert.equal(m[n], 8, n);
  const forced = await zipBuffer([{ name: 'a.png', data: text, method: 'deflate' }, { name: 'b.txt', data: text, method: 'store' }, { name: 'c.png', data: gen(Buffer.from(text)), method: 'deflate' }, { name: 'd.txt', data: gen(Buffer.from(text)), method: 'store' }, { name: 'e.png', data: gen(Buffer.from(text)) }, { name: 'f.txt', data: gen(Buffer.from(text)) }], { now: T });
  assert.deepEqual(listZip(forced).entries.map((e) => e.method), [8, 0, 8, 0, 0, 8]);
  const empty = await zipBuffer([{ name: 'e.txt', data: '' }, { name: 'f.txt', data: '', method: 'deflate' }], { now: T });
  assert.deepEqual(listZip(empty).entries.map((e) => e.method), [0, 8]);
});

test('kill: ZIP64 headers appear exactly when a size, the compressed size or the offset reaches the threshold', async () => {
  const version = async (data: Buffer, T: number, first?: Buffer, method: 'store' | 'deflate' = 'store') => {
    const es: Entry[] = first ? [{ name: 'first', data: first, method: 'store' }] : [];
    es.push({ name: 'x', data, method });
    const zip = await zipBuffer(es, { now: T0, zip64Threshold: T });
    const l = listZip(zip).entries.at(-1)!;
    return { v: localVersion(zip, l.offset), zip, l };
  };
  const T0 = T;
  assert.equal((await version(Buffer.alloc(299), 300)).v, 20, 'one byte under');
  const at = await version(Buffer.alloc(300), 300);
  assert.equal(at.v, 45, 'at the threshold');
  assert.equal(at.zip.readUInt32LE(at.l.offset + 18), 0xffffffff);
  assert.equal(at.zip.readUInt32LE(at.l.offset + 22), 0xffffffff);
  const extraAt = at.l.offset + 30 + 1 + at.zip.readUInt16LE(at.l.offset + 26) - 1;
  assert.equal(at.zip.readUInt16LE(extraAt + 9), 1, 'a ZIP64 field follows the timestamp');
  assert.equal(at.zip.readUInt16LE(extraAt + 11), 16);
  assert.equal(Number(at.zip.readBigUInt64LE(extraAt + 13)), 300);
  assert.equal(Number(at.zip.readBigUInt64LE(extraAt + 21)), 300);
  assert.equal((await version(Buffer.alloc(2000), 500, undefined, 'deflate')).v, 45, 'a small compressed size does not hide a large size');
  assert.equal((await version(Buffer.alloc(500), 500, undefined, 'deflate')).v, 45, 'a size at the threshold, though it compresses to almost nothing');
  assert.equal((await version(Buffer.alloc(499), 500, undefined, 'deflate')).v, 20);
  const pseudo = noise(3000);
  const packed = deflateRawSync(pseudo).length;
  assert.ok(packed > pseudo.length, 'the sample does not compress');
  assert.equal((await version(pseudo, packed, undefined, 'deflate')).v, 45, 'a compressed size at the threshold');
  assert.equal((await version(pseudo, packed + 1, undefined, 'deflate')).v, 20, 'one byte under');
  assert.equal((await version(Buffer.from('tiny'), 144, Buffer.alloc(100))).v, 45, 'an entry that starts exactly at the threshold: 30 + 5 + 9 + 100');
  assert.equal((await version(Buffer.from('tiny'), 145, Buffer.alloc(100))).v, 20);
  const edge = await zipBuffer([{ name: 'first', data: Buffer.alloc(100), method: 'store' }, { name: 'x', data: 'tiny' }], { now: T, zip64Threshold: 144 });
  assert.equal(central(edge, 1).offset, 0xffffffff, 'the directory marks an offset at the threshold');
  const edge2 = await zipBuffer([{ name: 'first', data: Buffer.alloc(100), method: 'store' }, { name: 'x', data: gen(Buffer.from('tiny')), size: 4 }], { now: T, zip64Threshold: 144 });
  assert.equal(localVersion(edge2, 144), 45, 'a streamed entry that starts exactly at the threshold');
  assert.equal((await version(Buffer.from('tiny'), 300, Buffer.alloc(400))).v, 45, 'an entry that starts past the threshold');
  assert.equal((await version(Buffer.from('tiny'), 300, Buffer.alloc(100))).v, 20);
  const incompressible = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7919 + (i >> 3) * 104729 + (i >> 5) * 31) % 251));
  const comp = await version(incompressible, 3010, undefined, 'deflate');
  assert.equal(comp.l.method, 8);
  assert.equal(comp.l.compressedSize > 3000 || comp.l.compressedSize < 3000, true);
  await assert.rejects(zipBuffer([{ name: 'b', data: Buffer.alloc(300), method: 'store' }], { zip64: 'never', zip64Threshold: 300 }), /b needs ZIP64 and it is turned off/);
  await assert.rejects(zipBuffer([{ name: 'a', data: Buffer.alloc(200) }, { name: 'b', data: 'x' }], { zip64: 'never', zip64Threshold: 100 }), Zip64Required);
  const ok = await zipBuffer([{ name: 'a', data: Buffer.alloc(40), method: 'store' }], { zip64: 'never', zip64Threshold: 1000, now: T });
  assert.equal(listZip(ok).zip64, false);
  const always = await zipBuffer([{ name: 'a', data: 'x' }], { zip64: 'always', now: T });
  assert.equal(localVersion(always, 0), 45);
});

test('kill: a streamed entry is ZIP64-ready when the mode, the hint or its position says so, and its descriptor matches', async () => {
  const mk = (size: number | undefined, o: Parameters<typeof zipBuffer>[1], n = 10, name = 's.bin') => zipBuffer([{ name, data: gen(Buffer.alloc(n, 1)), ...(size !== undefined ? { size } : {}), method: 'store' }], { now: T, ...o });
  assert.equal(localVersion(await mk(undefined, {}), 0), 45, 'unknown size');
  assert.equal(localVersion(await mk(10, { zip64: 'always' }), 0), 45);
  assert.equal(localVersion(await mk(undefined, { zip64: 'never' }), 0), 20, 'never means never, even without a hint');
  assert.equal(localVersion(await mk(500, { zip64Threshold: 1000 }, 500), 0), 45, 'a hint of half the threshold');
  assert.equal(localVersion(await mk(499, { zip64Threshold: 1000 }, 499), 0), 20, 'one byte under half');
  const z = await zipBuffer([{ name: 'a', data: gen(Buffer.alloc(100, 1)), size: 100, method: 'store' }, { name: 'b', data: gen(Buffer.alloc(100, 1)), size: 100, method: 'store' }, { name: 'c', data: gen(Buffer.alloc(100, 1)), size: 100, method: 'store' }], { now: T, zip64Threshold: 300 });
  const es = listZip(z).entries;
  assert.deepEqual(es.map((e) => localVersion(z, e.offset)), [20, 20, 45], 'the entry that starts past the threshold');
  // The data descriptor: signature, CRC, then two 64-bit sizes when ZIP64, two 32-bit ones when not.
  const big = await mk(undefined, {}, 5);
  const e64 = listZip(big).entries[0]!;
  const d64 = e64.offset + 30 + 5 + 9 + 20 + 5;
  assert.equal(big.readUInt32LE(d64), 0x08074b50);
  assert.equal(big.readUInt32LE(d64 + 4), crc32(Buffer.alloc(5, 1)));
  assert.equal(Number(big.readBigUInt64LE(d64 + 8)), 5);
  assert.equal(Number(big.readBigUInt64LE(d64 + 16)), 5);
  assert.equal(big.readUInt32LE(d64 + 24), 0x02014b50, 'the directory follows');
  const small = await mk(5, {}, 5);
  const e32 = listZip(small).entries[0]!;
  const d32 = e32.offset + 30 + 5 + 9 + 5;
  assert.equal(small.readUInt32LE(d32), 0x08074b50);
  assert.equal(small.readUInt32LE(d32 + 8), 5);
  assert.equal(small.readUInt32LE(d32 + 12), 5);
  assert.equal(small.readUInt32LE(d32 + 16), 0x02014b50);
  // A streamed entry that grows past the threshold: refused with the advice, or by the switch.
  await assert.rejects(zipBuffer([{ name: 'z', data: gen(Buffer.alloc(2000)), size: 100, method: 'deflate' }], { zip64Threshold: 1000 }), (e: Error) => e instanceof Zip64Required && /grew past 4 GiB/.test(e.message), 'the uncompressed size alone is past it');
  await assert.rejects(zipBuffer([{ name: 'a', data: gen(Buffer.alloc(100)), size: 100, method: 'store' }, { name: 'b', data: gen(Buffer.alloc(100)), size: 100, method: 'store' }, { name: 'c', data: gen(Buffer.alloc(400)), size: 400, method: 'store' }], { zip64: 'never', zip64Threshold: 300 }), (e: Error) => e instanceof Zip64Required && /c needs ZIP64 and it is turned off/.test(e.message));
  await assert.rejects(zipBuffer([{ name: 'c', data: gen(Buffer.alloc(1200)), method: 'store' }], { zip64: 'never', zip64Threshold: 1000 }), /grew past 4 GiB/, 'with ZIP64 off the header is plain, so growing past the threshold is refused');
  const pseudo = noise(3000);
  const packed = deflateRawSync(pseudo).length;
  const grew = (T: number, data: Buffer, size: number, mode: 'auto' | 'never' = 'auto') => zipBuffer([{ name: 'g', data: gen(data), size, method: 'deflate' }], { zip64: mode, zip64Threshold: T });
  await assert.rejects(grew(1000, Buffer.alloc(1000), 10), (e: Error) => e instanceof Zip64Required && /grew past 4 GiB/.test(e.message), 'a size exactly at the threshold');
  await assert.rejects(grew(packed, pseudo, 10), (e: Error) => e instanceof Zip64Required && /grew past 4 GiB/.test(e.message), 'a compressed size exactly at the threshold');
  await assert.rejects(grew(1000, Buffer.alloc(1000), 10, 'never'), /grew past 4 GiB/);
  await assert.rejects(grew(packed, pseudo, 10, 'never'), /grew past 4 GiB/);
  await assert.rejects(grew(1001, Buffer.alloc(1000), 10), SizeMismatch, 'one byte under: only the wrong hint is wrong');
  // Once the archive is past the threshold a streamed header is ZIP64-ready, so what is refused is the size alone.
  const lead = { name: 'lead', data: Buffer.alloc(3000, 1), method: 'store' as const };
  await assert.rejects(zipBuffer([lead, { name: 'g', data: gen(pseudo), size: 3000, method: 'deflate' }], { zip64: 'never', zip64Threshold: packed }), (e: Error) => e instanceof Zip64Required && /g needs ZIP64 and it is turned off/.test(e.message), 'by its compressed size');
  await assert.rejects(zipBuffer([lead, { name: 'g', data: gen(Buffer.alloc(packed)), size: packed, method: 'deflate' }], { zip64: 'never', zip64Threshold: packed }), (e: Error) => e instanceof Zip64Required && /g needs ZIP64 and it is turned off/.test(e.message), 'by its size');
  await assert.rejects(zipBuffer([{ name: 'a', data: gen(Buffer.alloc(100)), size: 100, method: 'store' }, { name: 'b', data: gen(Buffer.alloc(100)), size: 100, method: 'store' }, { name: 'c', data: gen(Buffer.alloc(400)), size: 400, method: 'deflate' }], { zip64: 'never', zip64Threshold: 300 }), /c needs ZIP64 and it is turned off/, 'though it compresses to almost nothing');
  await assert.rejects(zipBuffer([{ name: 'h', data: gen(Buffer.alloc(5)), size: 7, method: 'store' }]), (e: Error) => e instanceof SizeMismatch && /size hint was 7 but 5 bytes arrived/.test(e.message));
});

test('kill: the central directory says ZIP64 for exactly the fields that need it', async () => {
  const eq = await zipBuffer([{ name: 'a', data: Buffer.alloc(300), method: 'store' }, { name: 'b', data: 'x' }], { now: T, zip64Threshold: 300 });
  const a = central(eq, 0);
  assert.equal(a.csize, 0xffffffff, 'a compressed size at the threshold');
  assert.equal(a.usize, 0xffffffff, 'and a size at the threshold');
  assert.equal(a.version, 45);
  const under = await zipBuffer([{ name: 'a', data: Buffer.alloc(299), method: 'store' }], { now: T, zip64Threshold: 1000 });
  const u = central(under);
  assert.deepEqual([u.csize, u.usize, u.xlen, u.version], [299, 299, 9, 20], 'no ZIP64 field and the plain version');
  const mixed = await zipBuffer([{ name: 'a', data: Buffer.alloc(300), method: 'store' }, { name: 'b', data: 'x' }], { now: T, zip64Threshold: 300 });
  const b = central(mixed, 1);
  assert.equal(b.offset, 0xffffffff, 'an offset past the threshold');
  assert.equal(b.csize, 1, 'but the sizes stay plain');
  assert.equal(b.xlen, 9 + 4 + 8);
  assert.equal(central(mixed, 0).offset, 0, 'the first offset stays plain');
  const streamed = await zipBuffer([{ name: 's', data: gen(Buffer.from('abc')), method: 'store' }], { now: T });
  assert.equal(central(streamed).version, 45, 'an entry written with a ZIP64-ready header needs 4.5 to read');
  const hinted = await zipBuffer([{ name: 's', data: gen(Buffer.from('abc')), size: 3, method: 'store' }], { now: T });
  assert.equal(central(hinted).version, 20);
});

test('kill: the end records go ZIP64 exactly at the thresholds, and the summary describes what was written', async () => {
  const one = (T: number, n: number, o: Parameters<typeof zipBuffer>[1] = {}) => zipBuffer([{ name: 'a', data: Buffer.alloc(n, 1), method: 'store' }], { now: T0, zip64Threshold: T, ...o });
  const T0 = T;
  assert.equal(listZip(await one(90, 50)).zip64, true, 'the directory starts at the threshold: 30 + 1 + 9 + 50 = 90');
  assert.equal(listZip(await one(91, 50)).zip64, false);
  assert.equal(listZip(await one(56, 10)).zip64, true, 'the directory is as long as the threshold: 46 + 1 + 9 = 56');
  assert.equal(listZip(await one(57, 10)).zip64, false);
  await assert.rejects(one(56, 10, { zip64: 'never' }), /the archive needs ZIP64 and it is turned off/);
  const comment65535 = 'x'.repeat(65_535);
  assert.equal(listZip(await zipBuffer([], { comment: comment65535 })).comment.length, 65_535);
  await assert.rejects(zipBuffer([], { comment: 'x'.repeat(65_536) }), /archive comment is longer than 65535/);
  assert.equal(listZip(await zipBuffer([], { comment: 'café 日本' })).comment, 'café 日本');
  const withComment = await zipBuffer([{ name: 'a', data: 'x', comment: 'y'.repeat(65_535) }, { name: 'b', data: 'x' }], { now: T });
  assert.equal(central(withComment, 0).comment.length, 65_535);
  assert.equal(listZip(withComment).entries[1]!.name, 'b', 'a comment does not hide the next entry');
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x', comment: 'y'.repeat(65_536) }]), /entry comment is longer than 65535/);
  const c = await zipBuffer([{ name: 'a', data: 'x', comment: 'café' }, { name: 'b', data: 'x' }], { now: T });
  assert.equal(central(c, 0).comment, 'café');
  assert.equal(central(c, 1).clen, 0, 'no comment unless one is given');
  const g = zipStream([{ name: 'a.txt', data: text }, { name: 'raw.bin', data: 'abc', method: 'store' }, { name: 's.txt', data: gen(Buffer.from('streamed')) }, { name: 'd/' }], { now: T });
  const { chunks, summary } = await run(g);
  const all = Buffer.concat(chunks);
  assert.equal(summary.bytes, all.length);
  assert.equal(summary.zip64, true, 'the streamed entry of unknown size carries a ZIP64-ready header');
  const l = listZip(all).entries;
  assert.deepEqual(summary.entries.map((e) => [e.name, e.size, e.compressed, e.crc32, e.offset, e.method]), [['a.txt', text.length, l[0]!.compressedSize, crc32(text), 0, 'deflate'], ['raw.bin', 3, 3, crc32('abc'), l[1]!.offset, 'store'], ['s.txt', 8, l[2]!.compressedSize, crc32('streamed'), l[2]!.offset, 'deflate'], ['d/', 0, 0, 0, l[3]!.offset, 'store']]);
  const plain = await run(zipStream([{ name: 'a', data: 'x' }], { now: T }));
  assert.equal(plain.summary.zip64, false);
  assert.ok(plain.chunks.every((b) => b.length > 0), 'no empty chunks');
  const nothing = await run(zipStream([{ name: 'e.txt', data: '' }, { name: 'd/' }], { now: T }));
  assert.ok(nothing.chunks.every((b) => b.length > 0), 'an empty body is not written as an empty chunk');
  await assert.doesNotReject(zipBuffer([{ name: 'a', data: 'x'.repeat(100), method: 'store' }], { now: T, maxTotalBytes: 100 }));
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x'.repeat(101), method: 'store' }], { now: T, maxTotalBytes: 100 }), /more than 100 bytes/);
  const totals = (n: number) => zipBuffer([{ name: 'a', data: 'x'.repeat(100), method: 'store' }, { name: 'b', data: gen(Buffer.alloc(100)), size: 100, method: 'store' }], { now: T, maxTotalBytes: n });
  await assert.doesNotReject(totals(200));
  await assert.rejects(totals(199), /more than 199 bytes/);
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x' }], { maxTotalBytes: 0 }), /more than 0 bytes/);
  await assert.rejects(zipBuffer([{ name: 'a', data: gen(Buffer.from('x')), size: 1 }], { maxTotalBytes: 0 }), /more than 0 bytes/);
  await assert.doesNotReject(zipBuffer([{ name: 'a', data: gen(Buffer.from('x')), size: 1 }], { maxTotalBytes: 1 }));
  await assert.rejects(zipBuffer([{ name: 'a', data: 'x', mtime: T }, { name: 'dir/', data: 'x' }]), /dir\/ is a folder and cannot have content/);
});

test('kill: exactly 65,535 entries already need the ZIP64 end records', async () => {
  async function* many(n: number): AsyncGenerator<Entry> {
    for (let i = 0; i < n; i++) yield { name: `f/${i}`, data: '', mtime: T };
  }
  const zip = await zipBuffer(many(65_535), { now: T });
  assert.equal(listZip(zip).zip64, true);
  assert.equal(listZip(zip).entries.length, 65_535);
});

test('kill: the reader names what is wrong with a damaged archive', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }, { name: 'café.txt', data: 'x' }], { now: T });
  assert.throws(() => listZip(Buffer.concat([zip, Buffer.from('x')])), /comment does not end the file/);
  const sig = Buffer.from(zip);
  sig.writeUInt32LE(0, cenAt(sig));
  assert.throws(() => listZip(sig), /central directory is damaged/);
  const outside = Buffer.from(zip);
  outside.writeUInt32LE(outside.length, outside.length - 22 + 16);
  assert.throws(() => listZip(outside), /central directory is outside the file/);
  const longer = Buffer.from(zip);
  longer.writeUInt32LE(longer.readUInt32LE(longer.length - 22 + 12) + 100, longer.length - 22 + 12);
  assert.throws(() => listZip(longer), /outside the file/);
  const empty = await zipBuffer([], { now: T });
  const atEnd = Buffer.from(empty);
  atEnd.writeUInt32LE(22, 16);
  assert.deepEqual(listZip(atEnd).entries, [], 'a directory of nothing at the very end is empty, not damaged');
  atEnd.writeUInt32LE(10, 12);
  assert.throws(() => listZip(atEnd), /outside the file/);
  const flag = Buffer.from(zip);
  const c1 = central(flag, 1);
  assert.equal(listZip(flag).entries[1]!.name, 'café.txt');
  flag.writeUInt16LE(flag.readUInt16LE(c1.p + 8) & ~0x0800, c1.p + 8);
  assert.equal(listZip(flag).entries[1]!.name, 'cafÃ©.txt', 'without the UTF-8 flag the name is Latin-1');
  const ext = Buffer.from(zip);
  const c0 = central(ext, 0);
  ext.writeUInt16LE(99, c0.p + 46 + c0.nlen + 2);
  assert.throws(() => listZip(ext), /an extra field runs past its entry/);
  const exact = Buffer.from(zip);
  const ce = central(exact, 0);
  exact.writeUInt16LE(exact.readUInt16LE(ce.p + 46 + ce.nlen + 2) + 4, ce.p + 46 + ce.nlen + 2);
  assert.throws(() => listZip(exact), /an extra field runs past its entry/, 'a field one byte longer than what is left');
  const shortExtra = Buffer.from(await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }], { now: T, zip64: 'always' }));
  const cz = central(shortExtra, 0);
  shortExtra.writeUInt16LE(cz.xlen - 24, cz.p + 30);
  assert.throws(() => listZip(shortExtra), ArchiveError, 'a ZIP64 field that is only its own four-byte header');
  const other = await zipBuffer([{ name: 'a.txt', data: 'x', mtime: new Date('2026-03-05T14:07:08Z') }], { now: T });
  const co = central(other, 0);
  other.writeUInt16LE(0x9999, co.p + 46 + co.nlen);
  other.writeUInt32LE(0, co.p + 46 + co.nlen + 5);
  assert.equal(listZip(other).entries[0]!.mtime.toISOString(), '2026-03-05T14:07:08.000Z', 'a field with another id is not a timestamp, whatever it holds');
  // The end-record variants: one signalling field at a time.
  const z64 = await zipBuffer([{ name: 'a.txt', data: 'hello' }], { now: T, zip64: 'always' });
  const eocd = z64.length - 22;
  const z = Number(z64.readBigUInt64LE(eocd - 20 + 8));
  const cdSize = Number(z64.readBigUInt64LE(z + 40));
  const cdOffset = Number(z64.readBigUInt64LE(z + 48));
  for (const [label, count, size, offset] of [['count', 0xffff, cdSize, cdOffset], ['size', 1, 0xffffffff, cdOffset], ['offset', 1, cdSize, 0xffffffff]] as const) {
    const one = Buffer.from(z64);
    one.writeUInt16LE(count, eocd + 10);
    one.writeUInt32LE(size, eocd + 12);
    one.writeUInt32LE(offset, eocd + 16);
    const l = listZip(one);
    assert.equal(l.zip64, true, label);
    assert.equal(l.entries.length, 1, label);
  }
  const noSig = Buffer.from(z64);
  noSig.writeUInt32LE(0, z);
  assert.throws(() => listZip(noSig), /the ZIP64 end record is missing/);
  const tiny = Buffer.alloc(22);
  tiny.writeUInt32LE(0x06054b50, 0);
  tiny.writeUInt32LE(0xffffffff, 12);
  assert.throws(() => listZip(tiny), (e: Error) => e instanceof ArchiveError && /locator is missing/.test(e.message));
  const edge = Buffer.alloc(42);
  edge.writeUInt32LE(0x07064b50, 0);
  edge.writeUInt32LE(0x06054b50, 20);
  edge.writeUInt32LE(0xffffffff, 32);
  assert.throws(() => listZip(edge), /ZIP64 end record is missing/, 'a locator at the very start is found, and points nowhere');
});

test('kill: a stored entry is checked against its directory sizes and its position', async () => {
  const zip = await zipBuffer([{ name: 'a.txt', data: 'hello', method: 'store' }, { name: 's.txt', data: gen(Buffer.from('hello')), method: 'store' }], { now: T });
  const [a, s] = listZip(zip).entries;
  assert.throws(() => readZipEntry(zip, { ...a!, compressedSize: zip.length * 2, uncompressedSize: zip.length * 2 }), ArchiveError);
  assert.throws(() => readZipEntry(zip, { ...s!, compressedSize: zip.length * 2 }), /the data runs past the end of the file/);
  assert.throws(() => readZipEntry(zip, { ...s!, uncompressedSize: 6 }), /the size is 5, the directory says 6/);
  assert.throws(() => readZipEntry(zip, { ...s!, uncompressedSize: 4 }), /the size is 5, the directory says 4/);
  const sig = Buffer.from(zip);
  sig.writeUInt32LE(0, a!.offset);
  assert.throws(() => readZipEntry(sig, a!), /no local header at its offset/);
  assert.throws(() => readZipEntry(zip, { ...a!, offset: zip.length - 10 }), /no local header at its offset/);
  assert.throws(() => readZipEntry(zip, { ...a!, offset: zip.length }), /no local header at its offset/);
});

// ---------------------------------------------------------------- tar

/** Rewrites a header's checksum after a change. */
const resum = (h: Buffer) => {
  h.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
};
const types = (tar: Buffer) => {
  const out: string[] = [];
  for (let p = 0; p + 512 <= tar.length; ) {
    const h = tar.subarray(p, p + 512);
    if (h.every((b) => b === 0)) break;
    out.push(String.fromCharCode(h[156]!));
    p += 512 + Math.ceil(parseInt(h.subarray(124, 135).toString(), 8) / 512) * 512;
  }
  return out;
};

const tb = (e: Entry[], o: Parameters<typeof tarBuffer>[1] = {}) => tarBuffer(e, { now: T, ...o });
const ts = (e: Entry[], o: Parameters<typeof tarStream>[1] = {}) => tarStream(e, { now: T, ...o });

test('kill: tar headers carry the ustar magic, a zero-padded checksum and empty owner names by default', async () => {
  const tar = await tb([{ name: 'a.txt', data: 'hello', mtime: T }], { now: T });
  assert.equal(tar.subarray(257, 265).toString('latin1'), 'ustar\x0000');
  assert.match(tar.subarray(148, 156).toString('latin1'), /^[0-7]{6}\0 $/);
  assert.ok(tar.subarray(265, 329).every((b) => b === 0), 'no owner names unless asked for');
  assert.equal(tar.subarray(108, 115).toString(), '0000000');
  assert.equal(tar.subarray(116, 123).toString(), '0000000');
  await assert.rejects(tarBuffer([{ name: 'a', data: 'x' }], { uid: 8 ** 7 }), /does not fit in 7 octal digits/);
  await assert.rejects(tarBuffer([{ name: 'a', data: 'x' }], { uname: 'rené' }), /user and group names must be ASCII/);
  await assert.rejects(tarBuffer([{ name: 'a', data: 'x' }], { gname: 'grüppe' }), /user and group names must be ASCII/);
  await assert.rejects(tarBuffer([{ name: 'a', data: 'x' }, { name: 'A', data: 'y' }]), /A is already in the archive/);
  await assert.rejects(tarBuffer([{ name: 'd/', data: 'x' }]), /d\/ is a folder and cannot have content/);
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.from('abcdef')), size: 3 }]), /more than the declared 3 bytes arrived/);
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.from('ab')), size: 3 }]), /declared 3 bytes but 2 arrived/);
});

test('kill: tar names that just fit use ustar, longer ones the prefix, and the rest pax', async () => {
  const hundred = 'n'.repeat(100);
  assert.deepEqual(types(await tb([{ name: hundred, data: '1' }])), ['0'], 'a 100-character name fits the name field');
  assert.deepEqual(types(await tb([{ name: `${'n'.repeat(101)}`, data: '1' }])), ['x', '0']);
  const edge = `${'p'.repeat(155)}/${'r'.repeat(100)}`;
  const edgeTar = await tb([{ name: edge, data: '1' }]);
  assert.deepEqual(types(edgeTar), ['0'], 'a 155-character prefix and a 100-character rest fit');
  assert.equal(listTar(edgeTar)[0]!.name, edge);
  assert.deepEqual(types(await tb([{ name: `${'p'.repeat(156)}/${'r'.repeat(100)}`, data: '1' }])), ['x', '0']);
  assert.deepEqual(types(await tb([{ name: `${'p'.repeat(155)}/${'r'.repeat(101)}`, data: '1' }])), ['x', '0']);
  const dirName = `${'a'.repeat(60)}/${'b'.repeat(60)}/`;
  const dir = await tb([{ name: dirName }]);
  assert.equal(listTar(dir)[0]!.name, dirName);
  assert.equal(listTar(dir)[0]!.type, '5');
  const uni = await tb([{ name: 'café/日本語.txt', data: 'x' }], { uname: 'ana' });
  assert.equal(uni.subarray(0, 22).toString('latin1'), 'PaxHeader/caf_/___.txt', 'the stand-in name for a pax header keeps ASCII and replaces the rest');
  assert.ok(uni.subarray(265, 329).every((b) => b === 0), 'a pax header names no user or group');
  assert.equal(uni.subarray(512 + 512 + 297, 512 + 512 + 300).toString(), '\0\0\0');
  assert.equal(uni.subarray(512 + 512 + 265, 512 + 512 + 268).toString(), 'ana');
  const long = await tb([{ name: `${'x'.repeat(120)}/${'y'.repeat(120)}/z.txt`, data: 'x' }]);
  assert.equal(long.subarray(0, 100).toString('latin1'), `PaxHeader/${'x'.repeat(90)}`);
});

test('kill: tar sizes, buffering and the pax size record have exact edges', async () => {
  const asBytes = await tb([{ name: 'a', data: Buffer.alloc(100, 1) }], { maxBuffer: 10 });
  assert.equal(listTar(asBytes)[0]!.size, 100, 'bytes already in memory are not subject to the buffering limit');
  assert.equal(listTar(await tb([{ name: 'a', data: gen(Buffer.alloc(5)) }], { maxBuffer: 5 }))[0]!.size, 5);
  await assert.rejects(tarBuffer([{ name: 'a', data: gen(Buffer.alloc(6)) }], { maxBuffer: 5 }), /larger than 5 bytes/);
  assert.equal(listTar(await tb([{ name: 'a', data: gen(Buffer.alloc(1000)) }]))[0]!.size, 1000, 'the default limit is generous');
  assert.equal(listTar(await tb([{ name: 'nodata' }]))[0]!.size, 0, 'an entry without content is an empty file');
  assert.equal(listTar(await tb([{ name: 'sized', size: 0 }]))[0]!.size, 0, 'and so is one that only says its size is 0');
  const stray = Buffer.concat([(await tb([{ name: 'a', data: 'x' }])).subarray(0, 1024), Buffer.alloc(100, 1)]);
  assert.equal(listTar(stray).length, 1, 'a few stray bytes after the last entry are not a header');
  const exact = ts([{ name: 'big', data: gen(Buffer.from('x')), size: 0o77777777777 }]);
  const first = (await exact.next()).value as Buffer;
  assert.equal(String.fromCharCode(first[156]!), '0', 'the largest size the field holds needs no pax record');
  assert.equal(first.subarray(124, 135).toString(), '77777777777');
  const chunks: Buffer[] = [];
  for await (const c of ts([{ name: 'd/' }])) chunks.push(c);
  assert.equal(chunks.length, 2, 'a folder is its header and the end blocks, nothing else');
  const bare = (await tb([{ name: 'd/' }], { now: T })).subarray(0, 512);
  assert.equal(listTar(bare).length, 1, 'a final header with no end blocks after it is still read');
});

test('kill: listTar reads older and hand-made headers', async () => {
  const dir = (await tb([{ name: 'd/' }], { now: T })).subarray(0, 512);
  const noSlash = Buffer.from(dir);
  noSlash[1] = 0;
  resum(noSlash);
  assert.deepEqual(listTar(noSlash).map((e) => [e.name, e.type]), [['d/', '5']], 'a folder named without its slash gets one');
  const file = (await tb([{ name: 'f', data: 'hello', mtime: T }])).subarray(0, 1024);
  const v7 = Buffer.from(file.subarray(0, 512));
  v7[156] = 0;
  resum(v7);
  assert.equal(listTar(Buffer.concat([v7, file.subarray(512)]))[0]!.type, '0', 'a NUL type is a regular file');
  const blankSize = Buffer.from(dir);
  blankSize.fill(0, 124, 136);
  resum(blankSize);
  assert.equal(listTar(blankSize)[0]!.size, 0, 'a blank size is zero');
  const blankMode = Buffer.from(dir);
  blankMode.fill(0, 100, 108);
  resum(blankMode);
  assert.equal(listTar(blankMode)[0]!.mode, 0, 'a blank mode is zero');
  const blankMtime = Buffer.from(dir);
  blankMtime.fill(0, 136, 148);
  resum(blankMtime);
  assert.equal(listTar(blankMtime)[0]!.mtime, 0);
  const cut = (await tb([{ name: 'f', data: 'x'.repeat(600) }])).subarray(0, 512 + 100);
  assert.throws(() => listTar(cut), /the archive ends inside an entry/);
  // A pax size record overrides the header's size field.
  const px = Buffer.from(' size=5\n');
  let len = px.length + 1;
  while (String(len).length + px.length !== len) len = String(len).length + px.length;
  const paxBody = Buffer.concat([Buffer.from(String(len)), px]);
  const paxHead = Buffer.from(file.subarray(0, 512));
  paxHead.write('x', 156, 'latin1');
  paxHead.write(paxBody.length.toString(8).padStart(11, '0') + '\0', 124, 'latin1');
  resum(paxHead);
  const real = Buffer.from(file.subarray(0, 512));
  real.write('00000000000\0', 124, 'latin1');
  resum(real);
  const withPax = Buffer.concat([paxHead, paxBody, Buffer.alloc(512 - paxBody.length), real, Buffer.from('hello'), Buffer.alloc(507), Buffer.alloc(1024)]);
  assert.deepEqual(listTar(withPax).map((e) => [e.name, e.size, e.data.toString()]), [['f', 5, 'hello']]);
});
