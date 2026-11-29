import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TooLarge, memoryObjects, readAll } from '../objects/index.ts';
import { BadChunk, NoSession, OverQuota, Uploads, WrongLength, memorySessions, type Rules } from './index.ts';

const RULES: Rules = { minChunk: 1, maxChunk: 10_000, minBytes: 4, maxBytes: 64, idleMs: 1000 };
const b = (s: string) => new TextEncoder().encode(s);

const setup = (free?: number) => {
  let t = 0;
  const objects = memoryObjects();
  const up = new Uploads(objects, memorySessions(), { rules: RULES, now: () => t, free: async () => free, composeWidth: 3 });
  return { up, objects, tick: (ms: number) => (t += ms) };
};

test('chunks sent out of order assemble in number order into one object, and the chunks are cleaned up', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u1', '/files/ana/big.bin');
  await up.chunk('ana', 'u1', '00003', b('ijkl'));
  await up.chunk('ana', 'u1', '00001', b('abcd'));
  await up.chunk('ana', 'u1', '00002', b('efgh'));
  const w = await up.assemble('ana', 'u1');
  await up.finish('ana', 'u1');
  assert.equal((await readAll(await objects.get(w.key))).toString(), 'abcdefghijkl');
  assert.equal(w.destination, '/files/ana/big.bin');
  assert.equal(objects.count(), 1, 'only the assembled object is left');
  await assert.rejects(up.received('ana', 'u1'), NoSession);
});

test('a resend of a chunk replaces it, and the client can see what has arrived', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('xxxx'));
  await up.chunk('ana', 'u', '1', b('abcd'));
  await up.chunk('ana', 'u', '2', b('ef'));
  assert.deepEqual(await up.received('ana', 'u'), [
    { n: 1, size: 4 },
    { n: 2, size: 2 },
  ]);
  assert.equal(objects.count(), 2, 'the replaced chunk is deleted');
  assert.equal((await readAll(await objects.get((await up.assemble('ana', 'u')).key))).toString(), 'abcdef');
});

test('chunks arriving at the same moment are all kept', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d');
  await Promise.all(Array.from({ length: 20 }, (_, i) => up.chunk('ana', 'u', String(i + 1), b(String.fromCharCode(97 + i).repeat(4)))));
  assert.equal((await up.received('ana', 'u')).length, 20);
  const w = await up.assemble('ana', 'u');
  await up.finish('ana', 'u');
  assert.equal(w.size, 80);
  assert.equal((await readAll(await objects.get(w.key))).toString().slice(0, 8), 'aaaabbbb');
  assert.equal(objects.count(), 1, 'every intermediate join is deleted');
});

test('a total length over the free space is refused on the first chunk, not at the end', async () => {
  const { up } = setup(10);
  await assert.rejects(up.start('ana', 'u', '/d', 100), OverQuota);
  await up.start('ana', 'v', '/d');
  await assert.rejects(up.chunk('ana', 'v', '1', b('abcd'), 100), OverQuota);
});

test('the assembled length must match what the client said', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d', 9);
  await up.chunk('ana', 'u', '1', b('abcd'));
  await assert.rejects(up.assemble('ana', 'u'), WrongLength);
});

test('chunk rules: numbers in range, every chunk but the last at least the minimum', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d');
  await assert.rejects(up.chunk('ana', 'u', '0', b('abcd')), BadChunk);
  await assert.rejects(up.chunk('ana', 'u', '10001', b('abcd')), BadChunk);
  await assert.rejects(up.chunk('ana', 'u', '1.5', b('abcd')), BadChunk);
  await up.chunk('ana', 'u', '1', b('ab'));
  await up.chunk('ana', 'u', '2', b('cdef'));
  await assert.rejects(up.assemble('ana', 'u'), BadChunk);
  await assert.rejects(up.start('ana', '../x', '/d'), BadChunk);
});

test('an idle session expires, and the sweep removes it and its chunks', async () => {
  const { up, objects, tick } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  tick(500);
  await up.chunk('ana', 'u', '2', b('ef'));
  tick(900);
  assert.equal((await up.received('ana', 'u')).length, 2, 'a chunk keeps the session alive');
  tick(200);
  await assert.rejects(up.chunk('ana', 'u', '3', b('gh')), NoSession);
  assert.equal(await up.sweep(), 1);
  assert.equal(objects.count(), 0);
});

test('sessions belong to their owner, and abort discards everything', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  await assert.rejects(up.chunk('ben', 'u', '2', b('abcd')), NoSession);
  await up.abort('ana', 'u');
  assert.equal(objects.count(), 0);
});

test('a chunk stream is cut off at the declared total and at the free space, counting what already arrived', async () => {
  const { up, objects } = setup(10);
  await up.start('ana', 'u', '/d', 8);
  await up.chunk('ana', 'u', '1', b('abcd'));
  await assert.rejects(up.chunk('ana', 'u', '2', b('efghi')), BadChunk, 'four more bytes than the eight declared');
  await up.chunk('ana', 'u', '2', b('efgh'));
  await up.chunk('ana', 'u', '1', b('ABCD'), undefined);
  assert.equal(objects.count(), 2, 'a refused chunk keeps no bytes, and a resent one replaces the first');
  const { up: up2 } = setup(10);
  await up2.start('ana', 'v', '/d');
  await up2.chunk('ana', 'v', '1', b('abcdefgh'));
  await assert.rejects(up2.chunk('ana', 'v', '2', b('ijk')), OverQuota, 'eight arrived, two free');
  await up2.chunk('ana', 'v', '2', b('ij'));
  await assert.rejects(up2.chunk('ana', 'v', '3', b('xxxx'), undefined, 4), OverQuota, 'a declared chunk size over the room is refused before reading');
  const { up: up3 } = setup();
  await up3.start('ana', 'w', '/d');
  await assert.rejects(up3.chunk('ana', 'w', '1', b('x'.repeat(65))), TooLarge, 'never more than a chunk may have');
});

test('assembly keeps the chunks until finish, so a crash before the file is committed loses nothing', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  await up.chunk('ana', 'u', '2', b('ef'));
  const w = await up.assemble('ana', 'u');
  assert.equal(objects.count(), 3, 'the chunks are still there beside the joined object');
  assert.equal((await up.received('ana', 'u')).length, 2, 'and the session can be assembled again');
  // A crash here: the joined object was never committed, and the client retries.
  await objects.delete(w.key);
  const again = await up.assemble('ana', 'u');
  assert.equal((await readAll(await objects.get(again.key))).toString(), 'abcdef');
  await up.finish('ana', 'u');
  assert.equal(objects.count(), 1, 'finish removes the chunks and the session');
  await assert.rejects(up.received('ana', 'u'), NoSession);
});

// ---------------------------------------------------------------- limits, messages, boundaries, and joins

import type { ObjectStore } from '../objects/index.ts';
import { NEXTCLOUD_RULES } from './index.ts';

const MB = 1024 * 1024;

test('the Nextcloud rules are chunks 1 to 10,000, 5 MB to 5 GB, idle for a day', () => {
  assert.deepEqual(NEXTCLOUD_RULES, { minChunk: 1, maxChunk: 10_000, minBytes: 5 * MB, maxBytes: 5 * 1024 * MB, idleMs: 86_400_000 });
});

test('refusals say what is wrong, with the numbers a client needs', async () => {
  const { up } = setup(10);
  await assert.rejects(up.chunk('ana', 'nope', '1', b('abcd')), { name: 'Error', message: 'no upload nope, or it expired' });
  await assert.rejects(up.start('ana', 'u', '/d', 100), (e: unknown) => e instanceof OverQuota && e.message === 'needs 100 bytes, 10 free' && e.needed === 100 && e.free === 10);
  await assert.rejects(up.start('ana', 'a b', '/d'), (e: unknown) => e instanceof BadChunk && e.why === 'an upload id is 1 to 128 letters, digits, dots, dashes or underscores' && e.message === e.why);
  await up.start('ana', 'u', '/d');
  await assert.rejects(up.chunk('ana', 'u', '0', b('abcd')), (e: unknown) => e instanceof BadChunk && e.why === 'chunk names are whole numbers from 1 to 10000');
  await up.start('ana', 'w', '/d', 4);
  await up.chunk('ana', 'w', '1', b('abcd'));
  await up.chunk('ana', 'w', '2', b('e')).catch((e) => assert.equal(e.why, 'the chunks come to more than the 4 bytes declared'));
  const { up: up2 } = setup();
  await up2.start('ana', 'v', '/d', 9);
  await up2.chunk('ana', 'v', '1', b('abcd'));
  await assert.rejects(up2.assemble('ana', 'v'), { message: 'expected 9 bytes, assembled 4' });
  await assert.rejects(up2.assemble('ana', 'v', 4).then(() => up2.assemble('ana', 'none')), { message: 'no upload none, or it expired' });
  await up2.start('ana', 'x', '/d');
  await assert.rejects(up2.assemble('ana', 'x'), (e: unknown) => e instanceof BadChunk && e.why === 'there are no chunks to assemble');
  await up2.chunk('ana', 'x', '1', b('ab'));
  await up2.chunk('ana', 'x', '2', b('cd'));
  await assert.rejects(up2.assemble('ana', 'x'), (e: unknown) => e instanceof BadChunk && e.why === 'chunk 1 has 2 bytes; every chunk but the last needs at least 4');
});

test('chunk numbers 1 and 10,000 are allowed, 10,001 is not, and the id may be 128 characters but not 129', async () => {
  const { up } = setup();
  await up.start('ana', 'i'.repeat(128), '/d');
  await assert.rejects(up.start('ana', 'i'.repeat(129), '/d'), BadChunk);
  await assert.rejects(up.start('ana', '', '/d'), BadChunk);
  await up.chunk('ana', 'i'.repeat(128), '10000', b('abcd'));
  await up.chunk('ana', 'i'.repeat(128), '1', b('abcd'));
  assert.deepEqual((await up.received('ana', 'i'.repeat(128))).map((c) => c.n), [1, 10000]);
  await assert.rejects(up.chunk('ana', 'i'.repeat(128), '10001', b('abcd')), BadChunk);
});

test('a session is idle only after the idle time has passed, not at it, and a reopened one keeps its chunks', async () => {
  const { up, objects, tick } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  tick(1000);
  assert.equal((await up.received('ana', 'u')).length, 1, 'exactly the idle time is still alive');
  assert.equal(await up.sweep(), 0, 'and the sweep leaves it');
  await up.start('ana', 'u', '/e');
  assert.equal((await up.received('ana', 'u')).length, 1, 'a retried opening keeps the chunks');
  tick(1000);
  const again = await up.start('ana', 'u', '/f');
  assert.equal(again.destination, '/f');
  assert.equal(objects.count(), 1);
  tick(1001);
  assert.equal(await up.sweep(), 1, 'one tick past the idle time it goes');
  assert.equal(objects.count(), 0);
});

test('opening again after the session expired starts empty and does not leave the old chunks behind', async () => {
  const { up, objects, tick } = setup();
  await up.start('ana', 'u', '/d', 100);
  await up.chunk('ana', 'u', '1', b('abcd'));
  tick(1001);
  const s = await up.start('ana', 'u', '/e');
  assert.deepEqual(s.chunks, {});
  assert.equal(s.totalLength, undefined, 'the old declared length is not carried over');
  assert.deepEqual(await up.received('ana', 'u'), []);
  assert.equal(objects.count(), 0, 'the expired session’s chunks are removed, not orphaned');
});

test('reopening keeps the declared length unless a new one is given, and a given one replaces it', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d', 8);
  assert.equal((await up.start('ana', 'u', '/d')).totalLength, 8);
  assert.equal((await up.start('ana', 'u', '/d', 12)).totalLength, 12);
  const fresh = await up.start('ana', 'v', '/d');
  assert.equal('totalLength' in fresh, false);
  assert.equal((await up.start('ana', 'v', '/d')).hasOwnProperty('totalLength'), false);
  await up.chunk('ana', 'u', '1', b('abcd'), 20);
  assert.equal((await up.start('ana', 'u', '/d')).totalLength, 20, 'a length stated with a chunk is remembered too');
});

test('a total exactly equal to the free space fits, one more does not', async () => {
  const { up } = setup(10);
  await up.start('ana', 'u', '/d', 10);
  await assert.rejects(up.start('ana', 'v', '/d', 11), OverQuota);
  await up.start('ana', 'w', '/d');
  await up.chunk('ana', 'w', '1', b('abcd'), 10);
  await assert.rejects(up.chunk('ana', 'w', '2', b('abcd'), 11), OverQuota);
});

test('a chunk the size of its limit is taken, one byte more is refused, and a stated size is judged before any byte is read', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d', 70);
  let read = 0;
  const spy = (n: number) =>
    (async function* () {
      read++;
      yield new Uint8Array(n);
    })();
  assert.deepEqual(await up.chunk('ana', 'u', '1', spy(64), undefined, 64), { size: 64 });
  await assert.rejects(up.chunk('ana', 'u', '2', spy(7), undefined, 7), BadChunk, 'seven would pass 70');
  assert.equal(read, 1, 'the refused chunk was never read');
  await up.chunk('ana', 'u', '2', spy(6), undefined, 6);
  assert.equal(read, 2);
  const { up: up2 } = setup();
  await up2.start('ana', 'v', '/d');
  await assert.rejects(up2.chunk('ana', 'v', '1', spy(65), undefined, 65), (e: unknown) => e instanceof TooLarge && e.limit === 64);
  assert.equal(read, 2, 'a stated size over the chunk limit is refused unread');
  await assert.rejects(up2.chunk('ana', 'v', '1', spy(65)), (e: unknown) => e instanceof TooLarge && e.limit === 64, 'and an unstated one is cut off');
  assert.equal(read, 3);
  assert.deepEqual(await up2.chunk('ana', 'v', '1', spy(3), undefined, Infinity), { size: 3 }, 'a size that is not a finite number is not trusted, the stream decides');
  assert.deepEqual(await up2.chunk('ana', 'v', '2', spy(3), undefined, Number.NaN), { size: 3 });
  assert.equal(objects.count() > 0, true);
});

test('a stated size over the declared total is refused as a bad chunk, over the free space as over quota', async () => {
  const { up } = setup(20);
  await up.start('ana', 'u', '/d', 10);
  await up.chunk('ana', 'u', '1', b('abcd'));
  await assert.rejects(up.chunk('ana', 'u', '2', b('abcdefg'), undefined, 7), BadChunk);
  await up.chunk('ana', 'u', '2', b('abcdef'), undefined, 6);
  const { up: up2 } = setup(10);
  await up2.start('ana', 'v', '/d');
  await up2.chunk('ana', 'v', '1', b('abcdef'));
  await assert.rejects(up2.chunk('ana', 'v', '2', b('abcde'), undefined, 5), (e: unknown) => e instanceof OverQuota && e.needed === 11 && e.free === 10);
  await assert.rejects(up2.chunk('ana', 'v', '2', b('abcde')), (e: unknown) => e instanceof OverQuota && e.needed === 11 && e.free === 10, 'cut off mid-stream gives the same answer');
});

test('chunks that are each small enough alone but too much together are refused as they are recorded, and keep no bytes', async () => {
  const { up, objects } = setup(10);
  await up.start('ana', 'u', '/d');
  const results = await Promise.allSettled([1, 2, 3].map((n) => up.chunk('ana', 'u', String(n), b('abcdef'))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'only one six-byte chunk fits in ten');
  assert.equal(objects.count(), 1, 'the refused ones were deleted');
  assert.equal((await up.received('ana', 'u')).length, 1);
  const { up: up2, objects: o2 } = setup();
  await up2.start('ana', 'v', '/d', 8);
  const r2 = await Promise.allSettled([1, 2].map((n) => up2.chunk('ana', 'v', String(n), b('abcdef'))));
  assert.equal(r2.filter((r) => r.status === 'fulfilled').length, 1, 'only one six-byte chunk fits in the declared eight');
  assert.equal(o2.count(), 1);
});

test('a chunk that exactly fills the declared total and the free space is recorded', async () => {
  const { up } = setup(8);
  await up.start('ana', 'u', '/d', 8);
  await Promise.all([up.chunk('ana', 'u', '1', b('abcd')), up.chunk('ana', 'u', '2', b('efgh'))]);
  assert.equal(await up.assemble('ana', 'u').then((w) => w.size), 8);
});

test('chunk bytes are stored without hashing, and the store is told the cut-off', async () => {
  const objects = memoryObjects();
  const seen: unknown[] = [];
  const spy: ObjectStore = { ...objects, put: (d, o) => (seen.push(o), objects.put(d, o)), get: objects.get, size: objects.size, delete: objects.delete, compose: objects.compose };
  const up = new Uploads(spy, memorySessions(), { rules: RULES });
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  assert.deepEqual(seen, [{ maxBytes: 64, algos: [] }]);
});

test('received lists chunks by number, not by arrival or by name order', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d');
  for (const n of ['10', '9', '100', '2']) await up.chunk('ana', 'u', n, b('abcd'));
  assert.deepEqual(
    (await up.received('ana', 'u')).map((c) => c.n),
    [2, 9, 10, 100],
  );
  assert.equal((await up.assemble('ana', 'u')).size, 16, 'Nextcloud joins what is there; the declared total is what catches a gap');
});

test('assembly joins by number with each chunk’s own bytes, and a short chunk anywhere but last is refused', async () => {
  const { up, objects } = setup();
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '10', b('JJ'));
  await up.chunk('ana', 'u', '9', b('NNNN'));
  await up.chunk('ana', 'u', '2', b('TTTT'));
  const w = await up.assemble('ana', 'u');
  assert.equal((await readAll(await objects.get(w.key))).toString(), 'TTTTNNNNJJ');
  assert.equal(w.size, 10);
  await up.chunk('ana', 'u', '11', b('Z'));
  await assert.rejects(up.assemble('ana', 'u'), BadChunk, 'the two-byte chunk is no longer the last');
});

test('the declared length is checked at assembly: the one given there wins over the opening one, and a sum that matches passes', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d', 99);
  await up.chunk('ana', 'u', '1', b('abcd'), 99);
  await assert.rejects(up.assemble('ana', 'u'), WrongLength);
  assert.equal((await up.assemble('ana', 'u', 4)).size, 4);
  await up.chunk('ana', 'u', '2', b('ef'), 99);
  await assert.rejects(up.assemble('ana', 'u', 7), WrongLength, 'six bytes are not seven');
  assert.equal((await up.assemble('ana', 'u', 6)).size, 6, 'the bytes are summed, not subtracted');
});

test('assembly is checked against the free space as well', async () => {
  let free: number | undefined = 100;
  const objects = memoryObjects();
  const up = new Uploads(objects, memorySessions(), { rules: RULES, free: async () => free });
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  free = 3;
  await assert.rejects(up.assemble('ana', 'u'), OverQuota);
  free = 4;
  assert.equal((await up.assemble('ana', 'u')).size, 4);
});

test('joins use at most the compose width per call, two at least, 32 by default, and leave nothing behind', async () => {
  const run = async (width: number | undefined, count: number) => {
    const objects = memoryObjects();
    const widths: number[] = [];
    const spy: ObjectStore = { ...objects, put: objects.put, get: objects.get, size: objects.size, delete: objects.delete, compose: (k) => (widths.push(k.length), objects.compose(k)) };
    const up = new Uploads(spy, memorySessions(), { rules: RULES, ...(width !== undefined ? { composeWidth: width } : {}) });
    await up.start('ana', 'u', '/d');
    for (let i = 1; i <= count; i++) await up.chunk('ana', 'u', String(i), b('abcd'));
    const w = await up.assemble('ana', 'u');
    assert.equal((await readAll(await objects.get(w.key))).length, count * 4);
    await up.finish('ana', 'u');
    assert.equal(objects.count(), 1, 'only the joined object remains');
    return widths;
  };
  assert.deepEqual(await run(undefined, 33), [32, 2], '33 parts: a full 32, then the 32nd join and the odd one');
  assert.deepEqual(await run(undefined, 32), [32], 'exactly the width is one call');
  assert.deepEqual(await run(3, 7), [3, 3, 3], 'seven by threes: 3 and 3 with one carried, then the three results');
  assert.deepEqual(await run(1, 3), [2, 2], 'a width under two is two');
  assert.deepEqual(await run(5, 5), [5]);
  assert.deepEqual(await run(2, 5), [2, 2, 2, 2], 'five by twos: 2,2,1 then 3 joined as 2 and 1 then 2');
});

test('only the owner’s sessions are listed for removal', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d');
  await up.start('ana', 'v', '/d');
  await up.start('ben', 'w', '/d');
  assert.deepEqual((await up.of('ana')).map((s) => s.id).sort(), ['u', 'v']);
  assert.deepEqual((await up.of('ben')).map((s) => s.id), ['w']);
  assert.deepEqual(await up.of('cy'), []);
});

test('a session of one owner is not found under another owner, even with an id that could join the key ambiguously', async () => {
  const { up } = setup();
  await up.start('a', 'b', '/d');
  await up.start('a\0b', 'c', '/d');
  assert.equal((await up.received('a', 'b')).length, 0);
  await assert.rejects(up.received('a', 'c'), NoSession);
  await up.chunk('a', 'b', '1', b('abcd'));
  assert.equal((await up.received('a\0b', 'c')).length, 0);
});

test('finish and abort of a session that is not there do nothing', async () => {
  const { up } = setup();
  await up.finish('ana', 'none');
  await up.abort('ana', 'none');
  assert.equal(await up.sweep(), 0);
});

test('a failed update does not block the next chunk of the same session, and the queue forgets finished sessions', async () => {
  const { up, objects } = setup(10);
  await up.start('ana', 'u', '/d');
  const both = await Promise.allSettled([up.chunk('ana', 'u', '1', b('abcdef')), up.chunk('ana', 'u', '2', b('abcdef'))]);
  assert.equal(both.filter((r) => r.status === 'rejected').length, 1);
  await up.chunk('ana', 'u', '3', b('ab'));
  assert.equal(objects.count(), 2);
  assert.equal((up as unknown as { queues: Map<string, unknown> }).queues.size, 0, 'nothing is queued once the work is done');
});

test('updates to one session run strictly one after another, even when they arrive while an earlier one is still being recorded', async () => {
  let t = 0;
  const inner = memorySessions();
  const slow = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(v), 8));
  const sessions = { ...inner, get: async (o: string, id: string) => slow(await inner.get(o, id)), set: async (s: Parameters<typeof inner.set>[0]) => (await slow(0), inner.set(s)) };
  const up = new Uploads(memoryObjects(), sessions, { rules: RULES, now: () => t });
  await up.start('ana', 'u', '/d');
  const sent: Promise<unknown>[] = [];
  for (let i = 1; i <= 8; i++) {
    sent.push(up.chunk('ana', 'u', String(i), b('abcd')));
    await new Promise((r) => setTimeout(r, 5));
  }
  await Promise.all(sent);
  assert.deepEqual((await up.received('ana', 'u')).map((c) => c.n), [1, 2, 3, 4, 5, 6, 7, 8], 'no chunk was lost to an overlapping update');
});

test('a stated chunk size far over the limit is judged by the declared total first when that is what bounds it', async () => {
  const { up } = setup();
  await up.start('ana', 'u', '/d', 10);
  await assert.rejects(up.chunk('ana', 'u', '1', b('abcd'), undefined, 100), BadChunk);
  await assert.rejects(up.chunk('ana', 'u', '1', b('x'.repeat(40))), BadChunk, 'cut off at the declared total, not at the chunk limit');
});

test('chunk lists and joins are in number order even when the numbers are too big to be ordered as object keys', async () => {
  const rules: Rules = { ...RULES, maxChunk: 1e12 };
  const objects = memoryObjects();
  const up = new Uploads(objects, memorySessions(), { rules });
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '5000000000', b('CCCC'));
  await up.chunk('ana', 'u', '4294967296', b('BBBB'));
  await up.chunk('ana', 'u', '3', b('AAAA'));
  assert.deepEqual((await up.received('ana', 'u')).map((c) => c.n), [3, 4294967296, 5000000000]);
  assert.equal((await readAll(await objects.get((await up.assemble('ana', 'u')).key))).toString(), 'AAAABBBBCCCC');
});

test('a join never composes an empty list, and deletes only the intermediate objects it made', async () => {
  const objects = memoryObjects();
  const widths: number[] = [];
  const deleted: string[] = [];
  const made: string[] = [];
  const spy: ObjectStore = {
    ...objects,
    put: objects.put,
    get: objects.get,
    size: objects.size,
    delete: (k) => (deleted.push(k), objects.delete(k)),
    compose: async (k) => {
      widths.push(k.length);
      const w = await objects.compose(k);
      made.push(w.key);
      return w;
    },
  };
  const up = new Uploads(spy, memorySessions(), { rules: RULES, composeWidth: 3 });
  await up.start('ana', 'u', '/d');
  for (let i = 1; i <= 6; i++) await up.chunk('ana', 'u', String(i), b('abcd'));
  const w = await up.assemble('ana', 'u');
  assert.deepEqual(widths, [3, 3, 2]);
  assert.deepEqual(deleted, made.filter((k) => k !== w.key), 'the two intermediate joins are deleted, the result and the chunks are not');
});

test('a session touched recently is neither swept nor discarded on reopening, however late the clock reads', async () => {
  const { up, tick } = setup();
  tick(600);
  await up.start('ana', 'u', '/d');
  await up.chunk('ana', 'u', '1', b('abcd'));
  tick(100);
  assert.equal(await up.sweep(), 0);
  await up.start('ana', 'u', '/e');
  assert.equal((await up.received('ana', 'u')).length, 1);
});

test('one session being slow to record does not hold up another session', async () => {
  const inner = memorySessions();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const sessions = { ...inner, set: async (s: Parameters<typeof inner.set>[0]) => (s.id === 'a' && Object.keys(s.chunks).length ? await gate : 0, inner.set(s)) };
  const up = new Uploads(memoryObjects(), sessions, { rules: RULES });
  await up.start('ana', 'a', '/d');
  await up.start('ana', 'b', '/d');
  const held = up.chunk('ana', 'a', '1', b('abcd'));
  await up.chunk('ana', 'b', '1', b('abcd'));
  assert.equal((await up.received('ana', 'b')).length, 1, 'b is recorded while a waits');
  release();
  await held;
});
