/**
 * What the factory's blocks take from node:crypto, for the browser: SHA-256 (the audit chain, the accounts block's
 * link keys), HMAC-SHA256 (the audit chain's key) and random bytes. The site's bundler puts this in place of node:crypto for pages that run blocks, so
 * a block runs unchanged in Node and on a page. Anything else from node:crypto is refused at build time.
 */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 of bytes (FIPS 180-4). */
export function sha256(data: Uint8Array): Uint8Array {
  const bits = data.length * 8;
  const padded = new Uint8Array(Math.ceil((data.length + 9) / 64) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      w[i] = (w[i - 16]! + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h as unknown as number[];
    for (let i = 0; i < 64; i++) {
      const t1 = (k! + (rot(e!, 6) ^ rot(e!, 11) ^ rot(e!, 25)) + ((e! & f!) ^ (~e! & g!)) + K[i]! + w[i]!) >>> 0;
      const t2 = ((rot(a!, 2) ^ rot(a!, 13) ^ rot(a!, 22)) + ((a! & b!) ^ (a! & c!) ^ (b! & c!))) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d! + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, k].forEach((x, i) => (h[i] = (h[i]! + x!) >>> 0));
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  h.forEach((x, i) => ov.setUint32(i * 4, x));
  return out;
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const base64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

class Bytes {
  readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  toString(encoding: 'hex' | 'base64url' = 'hex'): string {
    if (encoding === 'hex') return hex(this.bytes);
    if (encoding === 'base64url') return base64url(this.bytes);
    throw new Error(`encoding ${String(encoding)} is not available in the browser`);
  }
}

export function randomBytes(n: number): Bytes {
  return new Bytes(globalThis.crypto.getRandomValues(new Uint8Array(n)));
}

export function createHash(algorithm: string) {
  if (algorithm !== 'sha256') throw new Error(`${algorithm} is not available in the browser`);
  const parts: Uint8Array[] = [];
  const hash = {
    update(s: string | Uint8Array) {
      parts.push(typeof s === 'string' ? new TextEncoder().encode(s) : s);
      return hash;
    },
    digest(encoding: 'hex' | 'base64url' = 'hex') {
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of parts) {
        all.set(p, at);
        at += p.length;
      }
      return new Bytes(sha256(all)).toString(encoding);
    },
  };
  return hash;
}

/** HMAC-SHA256 (RFC 2104), for the audit block's keyed chain. */
export function createHmac(algorithm: string, key: Uint8Array | string) {
  if (algorithm !== 'sha256') throw new Error(`HMAC with ${algorithm} is not available in the browser`);
  let k = typeof key === 'string' ? new TextEncoder().encode(key) : key;
  if (k.length > 64) k = sha256(k);
  const pad = (x: number) => new Uint8Array(64).map((_, i) => (k[i] ?? 0) ^ x);
  const inner = createHash('sha256').update(pad(0x36));
  const hmac = {
    update(s: string | Uint8Array) {
      inner.update(s);
      return hmac;
    },
    digest(encoding: 'hex' | 'base64url' = 'hex') {
      const h = inner.digest('hex');
      const bytes = new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));
      return createHash('sha256').update(pad(0x5c)).update(bytes).digest(encoding);
    },
  };
  return hmac;
}

export function hkdfSync(_digest: string, ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, keylen: number): ArrayBuffer {
  const hmac = (k: Uint8Array, d: Uint8Array) => {
    const key = k.length > 64 ? sha256(k) : k;
    const ipad = new Uint8Array(64 + d.length), opad = new Uint8Array(64 + 32);
    ipad.fill(0x36, 0, 64); opad.fill(0x5c, 0, 64);
    for (let i = 0; i < key.length; i++) { ipad[i]! ^= key[i]!; opad[i]! ^= key[i]!; }
    ipad.set(d, 64); opad.set(sha256(ipad), 64);
    return sha256(opad);
  };
  const prk = hmac(salt.length ? salt : new Uint8Array(32), ikm);
  const out = new Uint8Array(keylen);
  let prev = new Uint8Array(0), off = 0;
  for (let i = 1; off < keylen; i++) {
    const inp = new Uint8Array(prev.length + info.length + 1);
    inp.set(prev); inp.set(info, prev.length); inp[inp.length - 1] = i;
    prev = new Uint8Array(hmac(prk, inp));
    out.set(prev.subarray(0, Math.min(prev.length, keylen - off)), off);
    off += prev.length;
  }
  return out.buffer;
}
