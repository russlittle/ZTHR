import assert from 'node:assert/strict';
import * as node from 'node:crypto';
import { test } from 'node:test';
import { createHash, createHmac, randomBytes, sha256 } from '../src/browser/node-crypto.ts';

test('the browser SHA-256 matches node:crypto at every padding boundary and beyond', () => {
  for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) {
    const s = 'é'.repeat(n).slice(0, n) + 'x'.repeat(n % 7);
    assert.equal(createHash('sha256').update(s).digest('hex'), node.createHash('sha256').update(s).digest('hex'), `length ${n}`);
  }
  const b = new Uint8Array(300).map((_, i) => i * 7);
  assert.equal(Buffer.from(sha256(b)).toString('hex'), node.createHash('sha256').update(b).digest('hex'));
  assert.equal(createHash('sha256').update('a').update(new Uint8Array([98])).digest('base64url'), node.createHash('sha256').update('ab').digest('base64url'));
});

test('random bytes, in the encodings the blocks use; anything else is refused', () => {
  assert.match(randomBytes(24).toString('base64url'), /^[A-Za-z0-9_-]{32}$/);
  assert.match(randomBytes(4).toString(), /^[0-9a-f]{8}$/);
  assert.notEqual(randomBytes(16).toString('hex'), randomBytes(16).toString('hex'));
  assert.throws(() => randomBytes(4).toString('latin1' as 'hex'), /not available/);
  assert.throws(() => createHash('md5'), /not available/);
});

test('the browser HMAC-SHA256 matches node:crypto for short, block-sized and long keys', () => {
  for (const key of [Buffer.alloc(32, 0x5a), new Uint8Array(64).fill(7), new Uint8Array(100).map((_, i) => i), 'a text key']) {
    for (const msg of ['', 'audit:abc', 'é'.repeat(70)]) {
      assert.equal(createHmac('sha256', key).update(msg).digest('hex'), node.createHmac('sha256', key).update(msg).digest('hex'), `${String(key).slice(0, 12)} ${msg.length}`);
    }
  }
  assert.equal(createHmac('sha256', 'k').update('a').update(new Uint8Array([98])).digest('base64url'), node.createHmac('sha256', 'k').update('ab').digest('base64url'));
  assert.throws(() => createHmac('md5', 'k'), /not available/);
});
