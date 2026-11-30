/**
 * A catalogued block is tested library only with a mutation result on its current code at or above its floor. The
 * planted defects prove the check can fail; the last test is the check on this tree, and it fails while any block
 * the catalogue offers is not certified.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FACTORY_FLOOR, certify, certifyTree, report, type CatalogBlock, type MutationResult } from '../tools/catalog-certified.ts';

const io = (results: Record<string, MutationResult>, current: Record<string, string> = {}) => ({
  source: (b: string) => b !== 'elsewhere',
  result: (b: string) => results[b],
  current: (b: string) => current[b] ?? 'fp',
});

test('a block with a current result at its floor is certified', () => {
  assert.deepEqual(certify([{ name: 'a', mutationFloor: 80 }], io({ a: { score: 80, fingerprint: 'fp' } })), [{ block: 'a', ok: true, score: 80, floor: 80 }]);
});

test('planted: block with no mutation result', () => {
  const [v] = certify([{ name: 'a' }], io({}));
  assert.equal(v!.ok, false);
  assert.equal(!v!.ok && v!.why, 'no result');
});

test('planted: block under its floor', () => {
  assert.equal(certify([{ name: 'a', mutationFloor: 85 }], io({ a: { score: 84.9, fingerprint: 'fp' } }))[0]!.ok, false, 'its own floor');
  const [v] = certify([{ name: 'b' }], io({ b: { score: FACTORY_FLOOR - 0.1, fingerprint: 'fp' } }));
  assert.equal(!v!.ok && v!.why, 'under floor', 'a block with no floor of its own is held to the factory floor');
});

test('planted: block whose result was measured on other code', () => {
  const [v] = certify([{ name: 'a' }], io({ a: { score: 99, fingerprint: 'old' } }, { a: 'new' }));
  assert.equal(!v!.ok && v!.why, 'stale result');
  assert.equal(!certify([{ name: 'a' }], io({ a: { score: 99 } }))[0]!.ok && 'no fingerprint', 'no fingerprint', 'a result with no fingerprint vouches for nothing');
});

test('planted: block the catalogue offers with no source the mutation tools can measure', () => {
  const [v] = certify([{ name: 'elsewhere', mutationFloor: 80 }], io({}));
  assert.equal(!v!.ok && v!.why, 'no source');
});

test('planted: a block catalogued twice is held to the higher floor', () => {
  const blocks: CatalogBlock[] = [{ name: 'a', mutationFloor: 70 }, { name: 'a', mutationFloor: 85 }];
  assert.equal(certify(blocks, io({ a: { score: 80, fingerprint: 'fp' } }))[0]!.ok, false);
});

test('every block the catalogue offers is certified on this tree', () => {
  const v = certifyTree();
  assert.ok(v.length > 300, 'the whole catalogue is judged');
  assert.ok(v.every((x) => x.ok), report(v));
});
