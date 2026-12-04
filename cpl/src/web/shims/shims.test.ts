import assert from 'node:assert/strict';
import * as nodeCrypto from 'node:crypto';
import * as nodeZlib from 'node:zlib';
import { isIP as nodeIsIP } from 'node:net';
import { test } from 'node:test';
import { Buffer as B } from './buffer.ts';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from './crypto.ts';
import { lookup } from './dns.ts';
import { BlockList, isIP } from './net.ts';
import { crc32, deflateRawSync, deflateSync, inflateRawSync, inflateSync, createDeflateRaw } from './zlib.ts';

const text = 'Credit for prior learning, '.repeat(4000) + Array.from({ length: 3000 }, (_, i) => String.fromCharCode(32 + ((i * 7919) % 90))).join('');
const bytes = new TextEncoder().encode(text);

test('inflate reads what Node deflates: fixed, dynamic and stored blocks, raw and wrapped', () => {
  for (const level of [0, 1, 6, 9]) {
    assert.deepEqual(new Uint8Array(inflateRawSync(nodeZlib.deflateRawSync(bytes, { level }))), bytes, `raw level ${level}`);
    assert.deepEqual(new Uint8Array(inflateSync(nodeZlib.deflateSync(bytes, { level }))), bytes, `zlib level ${level}`);
  }
  const small = new TextEncoder().encode('abc abc abc abc');
  assert.deepEqual(new Uint8Array(inflateRawSync(nodeZlib.deflateRawSync(small, { strategy: nodeZlib.constants.Z_FIXED }))), small);
  assert.deepEqual(new Uint8Array(inflateRawSync(nodeZlib.deflateRawSync(new Uint8Array()))), new Uint8Array());
});

test('Node reads what the shim deflates, and the checksums agree', () => {
  assert.deepEqual(new Uint8Array(nodeZlib.inflateRawSync(deflateRawSync(bytes))), bytes);
  assert.deepEqual(new Uint8Array(nodeZlib.inflateSync(deflateSync(bytes))), bytes);
  assert.deepEqual(new Uint8Array(nodeZlib.inflateRawSync(deflateRawSync(new Uint8Array()))), new Uint8Array());
  assert.equal(crc32(bytes), nodeZlib.crc32(bytes));
  assert.equal(crc32('hello'), nodeZlib.crc32('hello'));
  assert.equal(crc32('lo', crc32('hel')), nodeZlib.crc32('hello'));
});

test('bad input is refused plainly, and limits hold', () => {
  assert.throws(() => inflateRawSync(Uint8Array.of(0x07)), /invalid block type|unexpected end/);
  assert.throws(() => inflateRawSync(nodeZlib.deflateRawSync(bytes).subarray(0, 20)), /unexpected end/);
  assert.throws(() => inflateSync(Uint8Array.of(1, 2, 3, 4, 5, 6)), /incorrect header/);
  assert.throws(() => inflateRawSync(nodeZlib.deflateRawSync(bytes), { maxOutputLength: 10 }), RangeError);
  assert.throws(() => createDeflateRaw(), /not available/);
});

test('hashes and HMACs match Node', () => {
  for (const alg of ['sha256', 'md5']) {
    assert.equal(createHash(alg).update('abc').update(bytes).digest('hex'), nodeCrypto.createHash(alg).update('abc').update(bytes).digest('hex'));
    for (const key of ['k', 'x'.repeat(100)]) assert.equal(createHmac(alg, key).update('message').digest('hex'), nodeCrypto.createHmac(alg, key).update('message').digest('hex'));
  }
  assert.equal(createHmac('sha256', B.from('key')).update('a').update('b').digest('base64'), nodeCrypto.createHmac('sha256', 'key').update('ab').digest('base64'));
  assert.ok(createHmac('sha256', 'k').digest() instanceof Uint8Array);
  assert.throws(() => createHash('sha1'), /not supported/);
  assert.throws(() => createHmac('sha512', 'k'), /not supported/);
});

test('random bytes, UUIDs and constant-time comparison', () => {
  assert.equal(randomBytes(16).length, 16);
  assert.notDeepEqual(randomBytes(16), randomBytes(16));
  assert.match(randomUUID(), /^[0-9a-f-]{36}$/);
  assert.equal(timingSafeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 2)), true);
  assert.equal(timingSafeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 3)), false);
  assert.throws(() => timingSafeEqual(Uint8Array.of(1), Uint8Array.of(1, 2)), RangeError);
});

test('addresses: isIP and the block list answer as Node does for plain addresses', () => {
  for (const a of ['10.0.0.1', '255.255.255.255', '::1', 'fe80::1', 'example.org', '999.1.1.1', '']) assert.equal(isIP(a), nodeIsIP(a), a);
  const mine = new BlockList();
  mine.addSubnet('10.0.0.0', 8);
  mine.addRange('192.168.1.1', '192.168.1.9');
  mine.addAddress('8.8.8.8');
  mine.addSubnet('fc00::', 7, 'ipv6');
  assert.equal(mine.check('10.200.3.4'), true);
  assert.equal(mine.check('11.0.0.1'), false);
  assert.equal(mine.check('192.168.1.5'), true);
  assert.equal(mine.check('192.168.1.10'), false);
  assert.equal(mine.check('8.8.8.8'), true);
  assert.equal(mine.check('8.8.8.8', 'ipv6'), false);
  assert.equal(mine.check('fc00::1', 'ipv6'), true);
  const all = new BlockList();
  all.addSubnet('0.0.0.0', 0);
  assert.equal(all.check('1.2.3.4'), true);
});

test('no name lookups from the browser', async () => {
  await assert.rejects(lookup('example.org'), /no name lookups/);
});
