/**
 * node:crypto for the browser build, synchronous: createHash (sha256, md5), createHmac (sha256), randomBytes,
 * randomUUID and timingSafeEqual: what the blocks the CPL page runs take.
 */
import { Buffer } from './buffer.ts';
import { md5, sha256 } from './hash.ts';

const ALGS: Record<string, (b: Uint8Array) => Uint8Array> = { sha256, md5 };

class Hash {
  private readonly parts: Uint8Array[] = [];
  private readonly fn: (b: Uint8Array) => Uint8Array;
  constructor(fn: (b: Uint8Array) => Uint8Array) {
    this.fn = fn;
  }
  update(data: string | Uint8Array, e?: string): this {
    this.parts.push(typeof data === 'string' ? Buffer.from(data, e ?? 'utf8') : data);
    return this;
  }
  digest(): Buffer;
  digest(e: string): string;
  digest(e?: string): Buffer | string {
    const out = Buffer.from(this.fn(Buffer.concat(this.parts)));
    return e ? out.toString(e) : out;
  }
}

export function createHash(alg: string): Hash {
  const fn = ALGS[alg.toLowerCase()];
  if (!fn) throw new Error(`Digest method not supported in the browser build: ${alg}`);
  return new Hash(fn);
}

export function createHmac(alg: string, key: string | Uint8Array) {
  const fn = ALGS[alg.toLowerCase()];
  if (!fn) throw new Error(`Digest method not supported in the browser build: ${alg}`);
  let k: Uint8Array = typeof key === 'string' ? Buffer.from(key) : key;
  if (k.length > 64) k = fn(k);
  const pad = (x: number) => Uint8Array.from({ length: 64 }, (_, i) => (k[i] ?? 0) ^ x);
  const inner = new Hash(fn).update(pad(0x36));
  return {
    update(data: string | Uint8Array, e?: string) {
      inner.update(data, e);
      return this;
    },
    digest(e?: string): Buffer | string {
      const out = new Hash(fn).update(pad(0x5c)).update(inner.digest()).digest();
      return e ? out.toString(e) : out;
    },
  };
}

export function randomBytes(n: number): Buffer {
  const b = Buffer.alloc(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export const randomUUID = (): string => globalThis.crypto.randomUUID();

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new RangeError('Input buffers must have the same byte length');
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export default { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual };
