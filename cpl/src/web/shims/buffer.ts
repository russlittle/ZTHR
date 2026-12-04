/**
 * The part of Node's Buffer the factory's blocks use, for the browser: a Uint8Array with Node's string encodings
 * (utf8, latin1, ascii, hex, base64, utf16le), integer reads and writes, searching, comparing and copying. Views
 * (subarray, slice) share memory as Node's do. The build injects it as the global Buffer.
 */
type Enc = 'utf8' | 'utf-8' | 'latin1' | 'binary' | 'ascii' | 'hex' | 'base64' | 'utf16le' | 'ucs2' | 'ucs-2' | 'utf-16le';

const enc = (e?: string): string => {
  const x = (e ?? 'utf8').toLowerCase();
  if (x === 'utf-8') return 'utf8';
  if (x === 'binary') return 'latin1';
  if (x === 'ucs2' || x === 'ucs-2' || x === 'utf-16le') return 'utf16le';
  if (!['utf8', 'latin1', 'ascii', 'hex', 'base64', 'utf16le'].includes(x)) throw new TypeError(`Unknown encoding: ${e}`);
  return x;
};

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encode(s: string, e?: string): Uint8Array {
  switch (enc(e)) {
    case 'utf8':
      return new TextEncoder().encode(s);
    case 'latin1':
    case 'ascii': {
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
      return out;
    }
    case 'hex': {
      const n = s.length >> 1;
      const out: number[] = [];
      for (let i = 0; i < n; i++) {
        const v = Number.parseInt(s.slice(2 * i, 2 * i + 2), 16);
        if (Number.isNaN(v)) break;
        out.push(v);
      }
      return Uint8Array.from(out);
    }
    case 'base64': {
      const clean = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
      const out: number[] = [];
      let bits = 0;
      let acc = 0;
      for (const c of clean) {
        acc = (acc << 6) | B64.indexOf(c);
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          out.push((acc >> bits) & 0xff);
        }
      }
      return Uint8Array.from(out);
    }
    default: {
      const out = new Uint8Array(s.length * 2);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out[2 * i] = c & 0xff;
        out[2 * i + 1] = c >> 8;
      }
      return out;
    }
  }
}

function decode(b: Uint8Array, e?: string): string {
  switch (enc(e)) {
    case 'utf8':
      return new TextDecoder('utf-8').decode(b);
    case 'latin1': {
      let s = '';
      for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096));
      return s;
    }
    case 'ascii': {
      let s = '';
      for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...Array.from(b.subarray(i, i + 4096), (x) => x & 0x7f));
      return s;
    }
    case 'hex':
      return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    case 'base64': {
      let s = '';
      for (let i = 0; i < b.length; i += 3) {
        const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
        s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (i + 1 < b.length ? B64[(n >> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
      }
      return s;
    }
    default: {
      let s = '';
      for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i]! | (b[i + 1]! << 8));
      return s;
    }
  }
}

const needle = (v: string | number | Uint8Array, e?: string): Uint8Array => (typeof v === 'number' ? Uint8Array.of(v & 0xff) : typeof v === 'string' ? encode(v, e) : v);

export class Buffer extends Uint8Array {
  static override from(src: unknown, a?: unknown, len?: number): Buffer {
    const v = src as string | ArrayBufferLike | ArrayLike<number> | Iterable<number>;
    if (typeof v === 'string') return Buffer.wrap(encode(v, a as string | undefined));
    if (v instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && v instanceof SharedArrayBuffer)) {
      const off = (a as number | undefined) ?? 0;
      return new Buffer(v as ArrayBuffer, off, len ?? (v as ArrayBuffer).byteLength - off);
    }
    const out = new Buffer((v as ArrayLike<number>).length ?? [...(v as Iterable<number>)].length);
    out.set(ArrayBuffer.isView(v) ? (v as Uint8Array) : Array.from(v as ArrayLike<number>));
    return out;
  }

  private static wrap(u: Uint8Array): Buffer {
    return new Buffer(u.buffer as ArrayBuffer, u.byteOffset, u.byteLength);
  }

  static alloc(n: number, fill?: number | string): Buffer {
    const b = new Buffer(n);
    if (typeof fill === 'number') b.fill(fill);
    else if (typeof fill === 'string' && fill) {
      const f = encode(fill);
      for (let i = 0; i < n; i++) b[i] = f[i % f.length]!;
    }
    return b;
  }

  static allocUnsafe(n: number): Buffer {
    return new Buffer(n);
  }

  static isBuffer(v: unknown): v is Buffer {
    return v instanceof Buffer;
  }

  static byteLength(s: string | Uint8Array, e?: string): number {
    return typeof s === 'string' ? encode(s, e).length : s.byteLength;
  }

  static concat(list: readonly Uint8Array[], total?: number): Buffer {
    const n = total ?? list.reduce((t, b) => t + b.length, 0);
    const out = new Buffer(n);
    let at = 0;
    for (const b of list) {
      if (at >= n) break;
      const part = b.subarray(0, n - at);
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  static isEncoding(e: string): boolean {
    try {
      enc(e);
      return true;
    } catch {
      return false;
    }
  }

  override toString(e?: Enc | string, start = 0, end = this.length): string {
    return decode(this.subarray(Math.max(0, start), Math.min(this.length, end)), e);
  }

  toJSON(): { type: 'Buffer'; data: number[] } {
    return { type: 'Buffer', data: Array.from(this) };
  }

  override subarray(start?: number, end?: number): Buffer {
    const u = Uint8Array.prototype.subarray.call(this, start, end);
    return new Buffer(u.buffer as ArrayBuffer, u.byteOffset, u.byteLength);
  }

  /** As in Node: a view sharing memory, not a copy. */
  override slice(start?: number, end?: number): Buffer {
    return this.subarray(start, end);
  }

  equals(o: Uint8Array): boolean {
    if (o.length !== this.length) return false;
    for (let i = 0; i < this.length; i++) if (this[i] !== o[i]) return false;
    return true;
  }

  compare(o: Uint8Array): number {
    const n = Math.min(this.length, o.length);
    for (let i = 0; i < n; i++) if (this[i] !== o[i]) return this[i]! < o[i]! ? -1 : 1;
    return this.length === o.length ? 0 : this.length < o.length ? -1 : 1;
  }

  copy(target: Uint8Array, targetStart = 0, sourceStart = 0, sourceEnd = this.length): number {
    const part = this.subarray(sourceStart, Math.min(sourceEnd, sourceStart + target.length - targetStart));
    target.set(part, targetStart);
    return part.length;
  }

  write(s: string, offset?: number | string, length?: number | string, e?: string): number {
    let off = 0;
    let en = e;
    let len: number | undefined;
    if (typeof offset === 'string') en = offset;
    else {
      off = offset ?? 0;
      if (typeof length === 'string') en = length;
      else len = length;
    }
    const bytes = encode(s, en);
    const n = Math.min(bytes.length, len ?? Infinity, this.length - off);
    this.set(bytes.subarray(0, n), off);
    return n;
  }

  override indexOf(v: string | number | Uint8Array, from = 0, e?: string): number {
    const n = needle(v, e);
    let start = from < 0 ? Math.max(0, this.length + from) : from;
    if (n.length === 0) return Math.min(start, this.length);
    const first = n[0]!;
    for (; start <= this.length - n.length; start++) {
      if (this[start] !== first) continue;
      let k = 1;
      while (k < n.length && this[start + k] === n[k]) k++;
      if (k === n.length) return start;
    }
    return -1;
  }

  override lastIndexOf(v: string | number | Uint8Array, from?: number, e?: string): number {
    const n = needle(v, e);
    let start = from === undefined ? this.length - n.length : from < 0 ? this.length + from : Math.min(from, this.length - n.length);
    for (; start >= 0; start--) {
      let k = 0;
      while (k < n.length && this[start + k] === n[k]) k++;
      if (k === n.length) return start;
    }
    return -1;
  }

  override includes(v: string | number | Uint8Array, from = 0, e?: string): boolean {
    return this.indexOf(v, from, e) !== -1;
  }

  private view(): DataView {
    return new DataView(this.buffer, this.byteOffset, this.byteLength);
  }

  private at_(o: number, n: number): number {
    if (o < 0 || o + n > this.length || !Number.isInteger(o)) throw new RangeError(`The value of "offset" is out of range. It must be >= 0 and <= ${this.length - n}. Received ${o}`);
    return o;
  }

  readUInt8(o = 0): number { return this[this.at_(o, 1)]!; }
  readUInt16LE(o = 0): number { return this.view().getUint16(this.at_(o, 2), true); }
  readUInt16BE(o = 0): number { return this.view().getUint16(this.at_(o, 2), false); }
  readUInt32LE(o = 0): number { return this.view().getUint32(this.at_(o, 4), true); }
  readUInt32BE(o = 0): number { return this.view().getUint32(this.at_(o, 4), false); }
  readInt8(o = 0): number { return this.view().getInt8(this.at_(o, 1)); }
  readInt16LE(o = 0): number { return this.view().getInt16(this.at_(o, 2), true); }
  readInt16BE(o = 0): number { return this.view().getInt16(this.at_(o, 2), false); }
  readInt32LE(o = 0): number { return this.view().getInt32(this.at_(o, 4), true); }
  readInt32BE(o = 0): number { return this.view().getInt32(this.at_(o, 4), false); }
  readUIntLE(o: number, n: number): number {
    this.at_(o, n);
    let v = 0;
    for (let i = n - 1; i >= 0; i--) v = v * 256 + this[o + i]!;
    return v;
  }
  readUIntBE(o: number, n: number): number {
    this.at_(o, n);
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + this[o + i]!;
    return v;
  }
  writeUInt8(v: number, o = 0): number { this[this.at_(o, 1)] = v; return o + 1; }
  writeUInt16LE(v: number, o = 0): number { this.view().setUint16(this.at_(o, 2), v, true); return o + 2; }
  writeUInt16BE(v: number, o = 0): number { this.view().setUint16(this.at_(o, 2), v, false); return o + 2; }
  writeUInt32LE(v: number, o = 0): number { this.view().setUint32(this.at_(o, 4), v, true); return o + 4; }
  writeUInt32BE(v: number, o = 0): number { this.view().setUint32(this.at_(o, 4), v, false); return o + 4; }
  writeInt32LE(v: number, o = 0): number { this.view().setInt32(this.at_(o, 4), v, true); return o + 4; }
  writeInt32BE(v: number, o = 0): number { this.view().setInt32(this.at_(o, 4), v, false); return o + 4; }
  writeInt16LE(v: number, o = 0): number { this.view().setInt16(this.at_(o, 2), v, true); return o + 2; }
}
