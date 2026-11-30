/**
 * Every product came off the floor: orders, the runner's record of each, an accepted order behind every source file,
 * no import from another product, and CI that runs its tests. The planted defects prove each part can fail; the
 * last test is the check on this tree.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { facts, judge, type ProductFacts } from '../tools/products.ts';
import type { Order } from '../src/floor.ts';

const order = (id: string, mayEdit: string[]): Order => ({ id, seq: 0, kind: 'make-part', part: id, balloons: [], blocks: [], after: [], mayEdit, journeys: [], acceptance: ['node --test x.test.ts'], pilot: true, prompt: '' });
const good: ProductFacts = {
  name: 'shop',
  products: ['shop', 'other'],
  orders: [order('000-scaffold', ['src/main.ts']), order('001-cart', ['src/cart/**'])],
  verdicts: new Map([['000-scaffold', true], ['001-cart', true]]),
  src: ['src/main.ts', 'src/cart/index.ts'],
  imports: new Map([['src/main.ts', ['./cart/index.ts', '../../intent/blocks/objects/index.ts']]]),
  ci: true,
};

test('a product made order by order, every order accepted, is from the floor', () => {
  assert.deepEqual(judge(good), []);
});

test('planted: a product directory with no floor record', () => {
  const why = judge({ ...good, orders: null, verdicts: new Map() });
  assert.ok(why.some((w) => /no floor record/.test(w)), why.join('\n'));
  assert.ok(judge({ ...good, verdicts: new Map([['000-scaffold', true]]) }).some((w) => /001-cart has no record from the floor runner/.test(w)));
});

test('planted: a src file no accepted order produced', () => {
  assert.ok(judge({ ...good, src: [...good.src, 'src/extra.ts'] }).some((w) => /src\/extra\.ts was produced by no order/.test(w)));
  assert.ok(judge({ ...good, verdicts: new Map([['000-scaffold', true], ['001-cart', false]]) }).some((w) => /src\/cart\/index\.ts was produced by no accepted order/.test(w)));
});

test('planted: a product importing another product', () => {
  const why = judge({ ...good, imports: new Map([['src/main.ts', ['../../other/src/gcs.ts']]]) });
  assert.ok(why.some((w) => /imports \.\.\/\.\.\/other\/src\/gcs\.ts from the product other/.test(w)), why.join('\n'));
});

test('planted: a product no CI tests', () => {
  assert.ok(judge({ ...good, ci: false }).some((w) => /no CI workflow runs its tests/.test(w)));
});

test('every product on this tree came off the floor', () => {
  const all = facts();
  assert.ok(['cpl', 'files', 'intake'].every((p) => all.some((f) => f.name === p)), 'every product is judged');
  const why = all.flatMap(judge);
  assert.deepEqual(why, []);
});
