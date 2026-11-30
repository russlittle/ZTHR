/**
 * node:zlib's synchronous calls the factory's blocks use, for the browser, in plain code with no dependency: a CRC-32,
 * deflate as stored blocks (valid deflate every reader opens; Word documents come out a little larger), and a full
 * inflate (stored, fixed and dynamic Huffman blocks), raw or with the zlib wrapper.
 */
import { Buffer } from './buffer.ts';

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: string | Uint8Array, value = 0): number {
  const b = typeof data === 'string' ? Buffer.from(data) : data;
  let c = (value ^ 0xffffffff) >>> 0;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(b: Uint8Array): number {
  let a = 1;
  let s = 0;
  for (let i = 0; i < b.length; i++) {
    a = (a + b[i]!) % 65521;
    s = (s + a) % 65521;
  }
  return ((s << 16) | a) >>> 0;
}

/** Deflate as stored blocks of at most 65535 bytes. */
export function storedDeflate(b: Uint8Array): Uint8Array {
  const blocks = Math.max(1, Math.ceil(b.length / 65535));
  const out = new Uint8Array(b.length + blocks * 5);
  let o = 0;
  for (let i = 0; i < blocks; i++) {
    const part = b.subarray(i * 65535, Math.min(b.length, (i + 1) * 65535));
    out[o++] = i === blocks - 1 ? 1 : 0;
    out[o++] = part.length & 0xff;
    out[o++] = part.length >> 8;
    out[o++] = ~part.length & 0xff;
    out[o++] = (~part.length >> 8) & 0xff;
    out.set(part, o);
    o += part.length;
  }
  return out;
}

const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Tree {
  readonly counts: Uint16Array;
  readonly symbols: Uint16Array;
}

function tree(lengths: ArrayLike<number>): Tree {
  const counts = new Uint16Array(16);
  const symbols = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]!]!++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1]! + counts[i - 1]!;
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]!]!++] = i;
  return { counts, symbols };
}

const FIXED_L = tree(Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)));
const FIXED_D = tree(Array.from({ length: 30 }, () => 5));

/** Inflate a raw deflate stream. */
export function inflate(src: Uint8Array): Uint8Array {
  let pos = 0;
  let bit = 0;
  let out = new Uint8Array(Math.max(1024, src.length * 4));
  let n = 0;
  const need = (k: number) => {
    if (n + k <= out.length) return;
    const bigger = new Uint8Array(Math.max(out.length * 2, n + k));
    bigger.set(out.subarray(0, n));
    out = bigger;
  };
  const bits = (k: number): number => {
    let v = 0;
    for (let i = 0; i < k; i++) {
      if (pos >= src.length) throw new Error('unexpected end of file');
      v |= ((src[pos]! >> bit) & 1) << i;
      if (++bit === 8) {
        bit = 0;
        pos++;
      }
    }
    return v;
  };
  const decode = (t: Tree): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = t.counts[len]!;
      if (code - first < count) return t.symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('invalid Huffman code');
  };
  for (;;) {
    const last = bits(1);
    const type = bits(2);
    if (type === 0) {
      if (bit) {
        bit = 0;
        pos++;
      }
      if (pos + 4 > src.length) throw new Error('unexpected end of file');
      const len = src[pos]! | (src[pos + 1]! << 8);
      pos += 4;
      if (pos + len > src.length) throw new Error('unexpected end of file');
      need(len);
      out.set(src.subarray(pos, pos + len), n);
      n += len;
      pos += len;
    } else if (type === 1 || type === 2) {
      let lt = FIXED_L;
      let dt = FIXED_D;
      if (type === 2) {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[ORDER[i]!] = bits(3);
        const ct = tree(cl);
        const lens = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist; ) {
          const sym = decode(ct);
          if (sym < 16) lens[i++] = sym;
          else {
            const [rep, val] = sym === 16 ? [3 + bits(2), i ? lens[i - 1]! : -1] : sym === 17 ? [3 + bits(3), 0] : [11 + bits(7), 0];
            if (val < 0 || i + rep > hlit + hdist) throw new Error('invalid code lengths');
            lens.fill(val, i, i + rep);
            i += rep;
          }
        }
        lt = tree(lens.subarray(0, hlit));
        dt = tree(lens.subarray(hlit));
      }
      for (;;) {
        const sym = decode(lt);
        if (sym < 256) {
          need(1);
          out[n++] = sym;
        } else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li >= 29) throw new Error('invalid length code');
          const len = LBASE[li]! + bits(LEXT[li]!);
          const di = decode(dt);
          if (di >= 30) throw new Error('invalid distance code');
          const dist = DBASE[di]! + bits(DEXT[di]!);
          if (dist > n) throw new Error('invalid distance');
          need(len);
          for (let i = 0; i < len; i++, n++) out[n] = out[n - dist]!;
        }
      }
    } else throw new Error('invalid block type');
    if (last) break;
  }
  return out.slice(0, n);
}

interface Opts {
  readonly maxOutputLength?: number;
  readonly level?: number;
}

const limit = (u: Uint8Array, o?: Opts): Buffer => {
  if (o?.maxOutputLength !== undefined && u.length > o.maxOutputLength) throw new RangeError('Cannot create a Buffer larger than maxOutputLength');
  return Buffer.from(u);
};

export const inflateRawSync = (b: Uint8Array, o?: Opts): Buffer => limit(inflate(b), o);
export const inflateSync = (b: Uint8Array, o?: Opts): Buffer => {
  if (b.length < 6 || (b[0]! & 0x0f) !== 8 || ((b[0]! << 8) | b[1]!) % 31 !== 0) throw new Error('incorrect header check');
  return limit(inflate(b.subarray(2)), o);
};
export const deflateRawSync = (b: Uint8Array): Buffer => Buffer.from(storedDeflate(b));
export const deflateSync = (b: Uint8Array): Buffer => {
  const body = storedDeflate(b);
  const a = adler32(b);
  return Buffer.concat([Uint8Array.of(0x78, 0x01), body, Uint8Array.of(a >>> 24, (a >>> 16) & 0xff, (a >>> 8) & 0xff, a & 0xff)]);
};

/** Streams are not used in the browser build; a block that reaches for one says so plainly. */
export function createDeflateRaw(): never {
  throw new Error('streaming deflate is not available in the browser build');
}

export default { crc32, inflateRawSync, inflateSync, deflateRawSync, deflateSync, createDeflateRaw };
