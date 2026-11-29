import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Carts } from '../cart/index.ts';
import type { Address } from '../contact/index.ts';
import { Inventory } from '../inventory/index.ts';
import { money } from '../money/index.ts';
import { TEST_METHODS, TwinProvider, type Charge, type Provider } from '../payments/index.ts';
import { RedemptionLog, type Catalog } from '../pricing/index.ts';
import { CheckoutError, Checkouts, type Options, type Party } from './index.ts';

const usd = (n: number) => money(n, 'USD');
const MIN = 60_000;
let t = 0;

const home: Party = { name: 'Ada Lovelace', country: 'US', lines: ['1 Main St'], city: 'Dayton', region: 'OH', postcode: '45402' };

function setup(extra: Partial<Options> = {}, provider: Provider = new TwinProvider()) {
  t = Date.parse('2026-06-15T12:00:00Z');
  const cat: { c: Catalog } = {
    c: {
      lists: [{ id: 'retail', currency: 'USD', priority: 1, entries: { tee: [{ minQty: 1, unit: usd(2000) }], mug: [{ minQty: 1, unit: usd(999) }] } }],
      promotions: [],
      coupons: [],
    },
  };
  const inv = new Inventory({ now: () => new Date(t), currency: 'USD' });
  inv.addPlace({ id: 'supplier', kind: 'supplier' });
  inv.addPlace({ id: 'customer', kind: 'customer' });
  inv.addPlace({ id: 'main', kind: 'internal' });
  for (const sku of ['tee', 'mug']) inv.addProduct({ sku, tracking: 'none', valuation: 'fifo' });
  inv.receive({ sku: 'tee', qty: 5, to: 'main', unitCost: usd(500) });
  inv.receive({ sku: 'mug', qty: 5, to: 'main', unitCost: usd(300) });
  let n = 0;
  const carts = new Carts({ catalog: () => cat.c, now: () => t, newId: () => `cart${++n}`, currency: 'USD', inventory: inv, place: 'main', redemptions: new RedemptionLog() });
  let k = 0;
  let orderNo = 1000;
  const checkouts = new Checkouts({
    carts,
    provider,
    shippingOptions: (to, goods) => (to.country === 'ZZ' ? [] : [{ id: 'std', label: 'Standard', price: goods.minor >= 10_000n ? usd(0) : usd(500), etaDays: 5 }, ...(to.country === 'US' ? [{ id: 'exp', label: 'Express', price: usd(1500), etaDays: 2 }] : [])]),
    taxFor: (to) => (to.region === 'OH' ? { bps: 725, label: 'Ohio sales tax' } : { bps: 0, label: 'none' }),
    now: () => t,
    newId: () => `co${++k}`,
    newOrderNumber: () => `#${++orderNo}`,
    ...extra,
  });
  const basket = (lines: [string, number][] = [['tee', 2], ['mug', 1]], customer?: string) => {
    const c = customer ? carts.create({ customer }) : carts.create({ anon: `anon${n}` });
    for (const [sku, q] of lines) carts.add(c.id, sku, q);
    return c.id;
  };
  return { carts, checkouts, inv, provider: provider as TwinProvider, cat, basket, orders: () => orderNo - 1000 };
}
const code = async (p: unknown) => {
  try {
    await (typeof p === 'function' ? (p as () => unknown)() : p);
    return 'no error';
  } catch (e) {
    return e instanceof CheckoutError ? e.code : `other: ${(e as Error).message}`;
  }
};
async function toPayment(s: ReturnType<typeof setup>, cartId = s.basket(), opt = 'std') {
  const co = s.checkouts.start(cartId);
  s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
  s.checkouts.chooseShipping(co.id, opt);
  return co.id;
}

test('checkout starts from a priced cart, holds its stock, and starting again resumes the same checkout', () => {
  const s = setup();
  const cartId = s.basket();
  const co = s.checkouts.start(cartId);
  assert.deepEqual([co.step, co.cartId, co.payment.status], ['address', cartId, 'none']);
  assert.equal(s.inv.reserved('tee', 'main'), 2);
  assert.equal(s.checkouts.start(cartId).id, co.id);
  assert.equal(co.trail[0]!.note, 'started');
});

test('an empty cart, an unpriced product and short stock stop checkout at the start', async () => {
  const s = setup();
  const empty = s.carts.create({ anon: 'x' }).id;
  assert.equal(await code(() => s.checkouts.start(empty)), 'empty-cart');
  const low = s.basket([['tee', 5]]);
  s.inv.issue({ sku: 'tee', qty: 4, from: 'main' });
  assert.equal(await code(() => s.checkouts.start(low)), 'cart-problems');
  const gone = s.basket([['mug', 1]]);
  const fine = s.basket([['mug', 1]]);
  s.cat.c = { ...s.cat.c, lists: [{ ...s.cat.c.lists[0]!, entries: { tee: s.cat.c.lists[0]!.entries.tee! } }] };
  try {
    s.checkouts.start(gone);
    assert.fail('should refuse');
  } catch (e) {
    assert.equal((e as CheckoutError).code, 'cart-problems');
    assert.match((e as Error).message, /no price for mug/);
  }
  assert.equal(await code(() => s.checkouts.start(fine, { email: 'nope' })), 'bad-email');
  assert.equal(s.inv.reserved('mug', 'main'), 0, 'a refused start holds nothing');
});

test('the address is checked per country, with every problem named', async () => {
  const s = setup();
  const co = s.checkouts.start(s.basket());
  const bad = async (to: Partial<Party>, email = 'ada@example.com') => {
    try {
      s.checkouts.setAddress(co.id, { shippingTo: { ...home, ...to }, email });
      return 'ok';
    } catch (e) {
      return `${(e as CheckoutError).code}: ${(e as Error).message}`;
    }
  };
  assert.equal(await bad({ name: ' ' }), 'bad-address: shipping address: a name is needed');
  assert.equal(await bad({ postcode: 'ABCDE' }), 'bad-address: shipping address: ABCDE is not a United States postcode');
  assert.equal(await bad({ postcode: '' }), 'bad-address: shipping address: United States addresses need a postcode');
  assert.equal(await bad({ lines: [' '] }), 'bad-address: shipping address: add a street address');
  assert.equal(await bad({ city: ' ' }), 'bad-address: shipping address: add a city');
  assert.equal(await bad({ country: 'usa' }), 'bad-address: shipping address: the country is a two-letter code');
  assert.equal((await bad({}, 'not-an-email')).split(':')[0], 'bad-email');
  assert.equal(await bad({ country: 'ZZ', postcode: '1' }), 'no-shipping: we cannot ship to that address');
  assert.equal(await bad({}), 'ok');
  assert.equal(s.checkouts.checkout(co.id).step, 'shipping');
});

test('steps cannot be skipped', async () => {
  const s = setup();
  const co = s.checkouts.start(s.basket());
  assert.equal(await code(() => s.checkouts.chooseShipping(co.id, 'std')), 'out-of-order');
  assert.equal(await code(s.checkouts.pay(co.id, TEST_METHODS.ok)), 'out-of-order');
  assert.equal(await code(s.checkouts.place(co.id)), 'not-paid');
  s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
  assert.equal(await code(s.checkouts.pay(co.id, TEST_METHODS.ok)), 'out-of-order');
  assert.equal(await code(() => s.checkouts.chooseShipping(co.id, 'overnight')), 'bad-option');
  assert.equal(await code(() => s.checkouts.checkout('nope')), 'unknown-checkout');
});

test('totals are goods, shipping and tax worked out here, rounded half-even once', () => {
  const s = setup();
  const co = s.checkouts.start(s.basket([['tee', 2], ['mug', 1]]));
  s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
  const c = s.checkouts.chooseShipping(co.id, 'std');
  assert.deepEqual([c.totals!.goods.minor, c.totals!.shipping.minor, c.totals!.tax.minor, c.totals!.total.minor], [4999n, 500n, 362n, 5861n], '7.25% of 49.99 is 3.6243, rounded to 3.62; shipping untaxed');
  assert.deepEqual([c.totals!.taxRateBps, c.totals!.taxLabel, c.step], [725, 'Ohio sales tax', 'payment']);
  const t2 = setup({ taxShipping: true });
  const co2 = t2.checkouts.start(t2.basket([['tee', 2], ['mug', 1]]));
  t2.checkouts.setAddress(co2.id, { shippingTo: home, email: 'ada@example.com' });
  assert.equal(t2.checkouts.chooseShipping(co2.id, 'std').totals!.tax.minor, 399n, '7.25% of 54.99 is 3.9868');
  const free = setup();
  const co3 = free.checkouts.start(free.basket([['tee', 5]]));
  free.checkouts.setAddress(co3.id, { shippingTo: { ...home, region: 'IN' }, email: 'ada@example.com' });
  const f = free.checkouts.chooseShipping(co3.id, 'std');
  assert.deepEqual([f.totals!.shipping.minor, f.totals!.tax.minor, f.totals!.total.minor], [0n, 0n, 10_000n], 'free shipping over 100.00, no tax outside Ohio');
});

test('changing the address drops a shipping choice that is no longer offered, and says so', () => {
  const s = setup();
  const co = s.checkouts.start(s.basket());
  s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
  s.checkouts.chooseShipping(co.id, 'exp');
  const c = s.checkouts.setAddress(co.id, { shippingTo: { name: 'Bo', country: 'CA', lines: ['5 Rue'], city: 'Ottawa', region: 'ON', postcode: 'K1A 0B1' }, email: 'ada@example.com' });
  assert.deepEqual([c.step, c.shipping, c.totals, c.options.map((o) => o.id)], ['shipping', undefined, undefined, ['std']]);
  assert.deepEqual(c.notices, ['the Express option is not available for this address']);
});

test('paying charges the server-side total once; paying again is a no-op', async () => {
  const s = setup();
  const id = await toPayment(s);
  const c = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.deepEqual([c.step, c.payment.status, c.payment.amount!.minor], ['review', 'succeeded', 5861n]);
  assert.equal(s.provider.charges.get(c.payment.chargeId!)!.amount.amount, 5861);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(s.provider.calls, 1, 'no second charge');
  assert.equal(await code(() => s.checkouts.setAddress(id, { shippingTo: home })), 'payment-started');
});

test('a decline keeps the shopper on payment with the reason; another card works, as a new attempt', async () => {
  const s = setup();
  const id = await toPayment(s);
  const d = await s.checkouts.pay(id, TEST_METHODS.declined);
  assert.deepEqual([d.step, d.payment.status, d.payment.failure, d.payment.attempt], ['payment', 'failed', 'card_declined', 1]);
  const ok = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.deepEqual([ok.step, ok.payment.status, ok.payment.attempt], ['review', 'succeeded', 2]);
  assert.equal(s.provider.charges.size, 2);
});

test('a card that needs confirmation waits, and nothing else moves meanwhile', async () => {
  const s = setup();
  const id = await toPayment(s);
  const p = await s.checkouts.pay(id, TEST_METHODS.needsAction);
  assert.deepEqual([p.step, p.payment.status], ['payment', 'requires_action']);
  assert.equal(await code(s.checkouts.pay(id, TEST_METHODS.ok)), 'needs-confirmation');
  assert.equal(await code(s.checkouts.place(id)), 'not-paid');
  assert.equal(await code(() => s.checkouts.chooseShipping(id, 'exp')), 'payment-started');
  const c = await s.checkouts.confirmPayment(id);
  assert.deepEqual([c.step, c.payment.status], ['review', 'succeeded']);
  assert.equal(await code(s.checkouts.confirmPayment(id)), 'out-of-order');
});

test('if the cart changes before payment, nothing is charged and the new total is shown first', async () => {
  const s = setup();
  const cartId = s.basket();
  const id = await toPayment(s, cartId);
  s.carts.add(cartId, 'mug', 1);
  const c = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(s.provider.calls, 0);
  assert.equal(c.payment.status, 'none');
  assert.equal(c.totals!.total.minor, 6933n, '4999 + 999 goods, 500 shipping, 7.25% of 5998 is 435');
  assert.ok(c.notices.some((n) => n.startsWith('the total changed from 5861 to 6933')));
  const ok = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(ok.payment.amount!.minor, 6933n);
  assert.equal(s.provider.calls, 1);
});

test('placing the order is idempotent, by checkout and by key, even when called twice at once', async () => {
  const s = setup();
  const id = await toPayment(s, s.basket([['tee', 2], ['mug', 1]], 'ada'));
  await s.checkouts.pay(id, TEST_METHODS.ok);
  const [a, b] = await Promise.all([s.checkouts.place(id, 'k1'), s.checkouts.place(id, 'k1')]);
  assert.equal(a, b);
  assert.equal(s.orders(), 1, 'one order number was used');
  assert.deepEqual([a.number, a.email, a.customer, a.totals.total.minor, a.lines.map((l) => [l.sku, l.qty, l.total.minor])], ['#1001', 'ada@example.com', 'ada', 5861n, [['tee', 2, 4000n], ['mug', 1, 999n]]]);
  assert.deepEqual(a.holds, ['cart1#tee', 'cart1#mug']);
  assert.equal(await s.checkouts.place(id), a);
  assert.equal(await s.checkouts.place(id, 'k1'), a);
  assert.equal(s.checkouts.checkout(id).step, 'placed');
  assert.equal(s.carts.cart(a.cartId).status, 'converted');
  assert.equal(s.inv.reserved('tee', 'main'), 2, 'the stock stays held for the warehouse');
  const moves = s.inv.fulfil(a.holds[0]!, 'customer');
  assert.equal(moves[0]!.qty, 2);
  assert.equal(s.provider.charges.size, 1);
  const other = await toPayment(s, s.basket([['mug', 1]]));
  await s.checkouts.pay(other, TEST_METHODS.ok);
  assert.equal(await code(s.checkouts.place(other, 'k1')), 'key-conflict');
});

test('if the order cannot be placed after the money was taken, the money is returned', async () => {
  const s = setup();
  const id = await toPayment(s, s.basket([['tee', 5]]));
  const paid = await s.checkouts.pay(id, TEST_METHODS.ok);
  t += 20 * MIN;
  s.inv.sweep();
  s.inv.issue({ sku: 'tee', qty: 4, from: 'main' });
  const err = await s.checkouts.place(id).catch((e: unknown) => e as CheckoutError);
  assert.equal((err as CheckoutError).code, 'cart-problems');
  assert.match((err as Error).message, /only 1 of tee left/);
  assert.match((err as Error).message, /\(the payment was refunded\)/);
  const ch = s.provider.charges.get(paid.payment.chargeId!)!;
  assert.equal(ch.refunded, ch.amount.amount);
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.step, c.payment.status, c.orderId], ['payment', 'none', undefined]);
  assert.ok(c.notices.includes('the order could not be placed and the payment was refunded'));
});

test('cancelling releases the stock and refunds a payment already taken', async () => {
  const s = setup();
  const unpaid = await toPayment(s, s.basket([['mug', 2]]));
  assert.equal(s.inv.reserved('mug', 'main'), 2);
  const c1 = await s.checkouts.cancel(unpaid);
  assert.deepEqual([c1.step, s.inv.reserved('mug', 'main')], ['cancelled', 0]);
  assert.equal(await code(() => s.checkouts.chooseShipping(unpaid, 'std')), 'closed');
  assert.equal(await code(s.checkouts.place(unpaid)), 'closed');
  const paid = await toPayment(s, s.basket([['tee', 1]]));
  const p = await s.checkouts.pay(paid, TEST_METHODS.ok);
  await s.checkouts.cancel(paid);
  const ch = s.provider.charges.get(p.payment.chargeId!)!;
  assert.equal(ch.refunded, ch.amount.amount);
  assert.equal(s.inv.reserved('tee', 'main'), 0);
});

test('an idle checkout expires and gives the stock back', async () => {
  const s = setup({ ttlMs: 10 * MIN });
  const id = await toPayment(s);
  t += 9 * MIN;
  assert.equal(s.checkouts.checkout(id).step, 'payment');
  t += 2 * MIN;
  assert.equal(s.checkouts.checkout(id).step, 'expired');
  assert.equal(s.inv.reserved('tee', 'main'), 0);
  assert.equal(await code(s.checkouts.pay(id, TEST_METHODS.ok)), 'closed');
  assert.equal(s.checkouts.start(s.carts.cart('cart1').id).step, 'address', 'a new checkout can begin on the same cart');
});

test('a provider that is down leaves the checkout as it was', async () => {
  const flaky: Provider = {
    charge: async (): Promise<Charge> => {
      throw new Error('provider down');
    },
    confirm: async () => {
      throw new Error('provider down');
    },
    refund: async () => {
      throw new Error('provider down');
    },
  };
  const s = setup({}, flaky);
  const id = await toPayment(s);
  assert.equal(await code(s.checkouts.pay(id, TEST_METHODS.ok)), 'other: provider down');
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.step, c.payment.status], ['payment', 'none']);
});

// ---------------------------------------------------------------------------------------------- money safety

/** A provider that remembers every key it saw and can lose the answer to a charge (it took the money, the reply never came). */
function recording(lose = 0) {
  const twin = new TwinProvider();
  const keys: string[] = [];
  let lost = lose;
  const p: Provider = {
    charge: async (customer, method, amount, key) => {
      keys.push(key);
      const ch = await twin.charge(customer, method, amount, key);
      if (lost-- > 0) throw new Error('timeout');
      return ch;
    },
    confirm: (id) => twin.confirm(id),
    refund: (id, amount, key) => twin.refund(id, amount, key),
  };
  return { p, twin, keys };
}

test('a charge whose answer was lost is retried with the same key, so the provider cannot charge twice', async () => {
  const r = recording(1);
  const s = setup({}, r.p);
  const id = await toPayment(s);
  assert.equal(await code(s.checkouts.pay(id, TEST_METHODS.ok)), 'other: timeout');
  assert.equal(s.checkouts.checkout(id).payment.attempt, 0, 'an unanswered attempt is not counted');
  const c = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.deepEqual(r.keys, ['checkout:co1:1:5861:' + TEST_METHODS.ok, 'checkout:co1:1:5861:' + TEST_METHODS.ok]);
  assert.equal(r.twin.charges.size, 1, 'one charge exists at the provider');
  assert.deepEqual([c.payment.status, c.payment.attempt], ['succeeded', 1]);
});

test('two payments at once make one charge', async () => {
  const s = setup();
  const id = await toPayment(s);
  const [a, b] = await Promise.all([s.checkouts.pay(id, TEST_METHODS.ok), s.checkouts.pay(id, TEST_METHODS.ok)]);
  assert.equal(s.provider.calls, 1);
  assert.equal(s.provider.charges.size, 1);
  assert.deepEqual([a.payment.status, b.payment.attempt], ['succeeded', 1]);
});

test('a checkout whose payment was taken does not expire with the money held: it can still be placed, and starting again resumes it', async () => {
  const s = setup({ ttlMs: 5 * MIN });
  const cartId = s.basket();
  const id = await toPayment(s, cartId);
  const paid = await s.checkouts.pay(id, TEST_METHODS.ok);
  t += 10 * MIN;
  assert.equal(s.checkouts.checkout(id).step, 'review');
  assert.equal(s.checkouts.start(cartId).id, id, 'no second checkout on a cart that is already paid for');
  assert.equal(s.inv.reserved('tee', 'main'), 2, 'the hold stays');
  const o = await s.checkouts.place(id);
  assert.equal(o.chargeId, paid.payment.chargeId);
  assert.equal(s.provider.charges.size, 1);
});

test('a paid checkout that is cancelled long after is refunded', async () => {
  const s = setup({ ttlMs: 10 * MIN });
  const id = await toPayment(s);
  const p = await s.checkouts.pay(id, TEST_METHODS.ok);
  t += 60 * MIN;
  await s.checkouts.cancel(id);
  const ch = s.provider.charges.get(p.payment.chargeId!)!;
  assert.equal(ch.refunded, ch.amount.amount);
});

test('a placement that fails twice after two charges refunds both', async () => {
  const s = setup({
    newOrderNumber: () => {
      throw new Error('numbering is down');
    },
  });
  const id = await toPayment(s);
  const first = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(await code(s.checkouts.place(id)), 'other: numbering is down');
  assert.equal(s.checkouts.checkout(id).payment.status, 'none', 'refunded, back to payment');
  const second = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.notEqual(second.payment.chargeId, first.payment.chargeId);
  assert.equal(await code(s.checkouts.place(id)), 'other: numbering is down');
  for (const ch of s.provider.charges.values()) assert.equal(ch.refunded, ch.amount.amount, 'every charge was given back');
  assert.equal(s.provider.charges.size, 2);
  assert.ok(s.checkouts.checkout(id).trail.every((x) => !x.note.includes('REFUND FAILED')));
});

test('cancelling while a payment is being taken waits for it, and refunds it', async () => {
  const s = setup();
  const id = await toPayment(s);
  const [paid, cancelled] = await Promise.allSettled([s.checkouts.pay(id, TEST_METHODS.ok), s.checkouts.cancel(id)]);
  assert.equal(paid.status, 'fulfilled');
  assert.equal(cancelled.status, 'fulfilled');
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.step, c.payment.status], ['cancelled', 'none']);
  for (const ch of s.provider.charges.values()) assert.equal(ch.refunded, ch.amount.amount, 'nothing is left charged on a cancelled checkout');
});

test('one idempotency key cannot place two checkouts, even at the same moment, and a failed placement frees the key', async () => {
  const s = setup();
  const a = await toPayment(s, s.basket([['tee', 1]]));
  const b = await toPayment(s, s.basket([['mug', 1]]));
  await s.checkouts.pay(a, TEST_METHODS.ok);
  await s.checkouts.pay(b, TEST_METHODS.ok);
  const [pa, pb] = await Promise.allSettled([s.checkouts.place(a, 'k'), s.checkouts.place(b, 'k')]);
  assert.equal(pa.status, 'fulfilled');
  assert.equal(pb.status, 'rejected');
  assert.equal((pb as PromiseRejectedResult).reason.code, 'key-conflict');
  assert.equal(s.checkouts.checkout(b).step, 'review', 'the second checkout is untouched');
  const unpaid = await toPayment(s, s.basket([['mug', 1]]));
  assert.equal(await code(s.checkouts.place(unpaid, 'free')), 'not-paid');
  await s.checkouts.pay(unpaid, TEST_METHODS.ok);
  assert.equal((await s.checkouts.place(unpaid, 'free')).checkoutId, unpaid, 'the key of a failed placement is free to use again');
  assert.equal(await code(s.checkouts.place(b, 'free')), 'key-conflict');
});

test('a shipping option that cannot be charged (negative, or in another currency) is refused, never turned into free shipping', async () => {
  for (const price of [money(-500, 'USD'), money(500, 'EUR')]) {
    const s = setup({ shippingOptions: () => [{ id: 'odd', label: 'Odd', price }] });
    const co = s.checkouts.start(s.basket());
    assert.equal(await code(() => s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' })), 'bad-shipping');
  }
});

test('a tax rate that is not whole basis points from 0 to 10000 stops the total', async () => {
  for (const bps of [-1, 10_001, 7.5, Number.NaN]) {
    const s = setup({ taxFor: () => ({ bps, label: 'odd' }) });
    const co = s.checkouts.start(s.basket());
    s.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
    assert.equal(await code(() => s.checkouts.chooseShipping(co.id, 'std')), 'bad-tax', String(bps));
  }
  const edge = setup({ taxFor: () => ({ bps: 10_000, label: 'all' }) });
  const co = edge.checkouts.start(edge.basket([['mug', 1]]));
  edge.checkouts.setAddress(co.id, { shippingTo: home, email: 'ada@example.com' });
  assert.equal(edge.checkouts.chooseShipping(co.id, 'std').totals!.tax.minor, 999n);
  const zero = setup({ taxFor: () => ({ bps: 0, label: 'none' }) });
  const z = zero.checkouts.start(zero.basket([['mug', 1]]));
  zero.checkouts.setAddress(z.id, { shippingTo: home, email: 'ada@example.com' });
  assert.equal(zero.checkouts.chooseShipping(z.id, 'std').totals!.tax.minor, 0n);
});

// ---------------------------------------------------------------------------------------------- words and edges

const msg = (f: () => unknown) => {
  try {
    f();
    return 'no error';
  } catch (e) {
    return `${(e as CheckoutError).code}: ${(e as Error).message}`;
  }
};
const msgAsync = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'no error';
  } catch (e) {
    return `${(e as CheckoutError).code}: ${(e as Error).message}`;
  }
};
const addr = { shippingTo: home, email: 'ada@example.com' };
const noPrices = (s: ReturnType<typeof setup>) => {
  s.cat.c = { ...s.cat.c, lists: [{ ...s.cat.c.lists[0]!, entries: {} }] };
};

test('the error carries its name, code and (only when given) its details', () => {
  const plain = new CheckoutError('c', 'why');
  assert.deepEqual([plain.name, plain.code, plain.message, plain.details], ['CheckoutError', 'c', 'why', undefined]);
  assert.deepEqual(new CheckoutError('c', 'why', [1]).details, [1]);
  assert.ok(plain instanceof Error);
});

test('an email address must be all of one piece, at the start and at the end', () => {
  const s = setup();
  for (const bad of ['x ada@example.com', 'ada@example.com>', 'ada@example', 'ada@@example.com', 'ada@example.c']) assert.equal(msg(() => s.checkouts.start(s.basket(), { email: bad })), 'bad-email: that does not look like an email address', bad);
  assert.equal(msg(() => s.checkouts.start(s.basket(), { email: 'ada.l+x@example.co.uk' })), 'no error');
  const co = s.checkouts.start(s.basket());
  for (const bad of ['x ada@example.com', 'ada@example.com>']) assert.equal(msg(() => s.checkouts.setAddress(co.id, { shippingTo: home, email: bad })), 'bad-email: an email address is needed for the receipt', bad);
});

test('every refusal says what is wrong, in words', async () => {
  const s = setup();
  assert.equal(msg(() => s.checkouts.checkout('nope')), 'unknown-checkout: no checkout nope');
  const empty = s.carts.create({ anon: 'x' }).id;
  assert.equal(msg(() => s.checkouts.start(empty)), 'empty-cart: the cart is empty');
  assert.equal(msg(() => s.checkouts.start(s.basket(), { email: 'nope' })), 'bad-email: that does not look like an email address');
  const co = s.checkouts.start(s.basket());
  assert.equal(msg(() => s.checkouts.chooseShipping(co.id, 'std')), 'out-of-order: give the address first');
  assert.equal(await msgAsync(s.checkouts.pay(co.id, TEST_METHODS.ok)), 'out-of-order: choose shipping before paying (now at address)');
  assert.equal(await msgAsync(s.checkouts.confirmPayment(co.id)), 'out-of-order: no payment is waiting for confirmation');
  assert.equal(msg(() => s.checkouts.setAddress(co.id, { shippingTo: home })), 'bad-email: an email address is needed for the receipt');
  s.checkouts.setAddress(co.id, addr);
  assert.equal(msg(() => s.checkouts.chooseShipping(co.id, 'overnight')), 'bad-option: overnight is not offered for this address');
  assert.equal(await msgAsync(s.checkouts.place(co.id)), 'not-paid: the order is placed once payment has succeeded');
  assert.equal(await msgAsync(s.checkouts.place('nope')), 'unknown-checkout: no checkout nope');
});

test('a bad tax rate is named', async () => {
  const s = setup({ taxFor: () => ({ bps: 12.5, label: 'odd' }) });
  const co = s.checkouts.start(s.basket());
  s.checkouts.setAddress(co.id, addr);
  assert.equal(msg(() => s.checkouts.chooseShipping(co.id, 'std')), 'bad-tax: a tax rate is whole basis points from 0 to 10000');
});

test('a key that belongs to another checkout is refused in words', async () => {
  const s = setup();
  const a = await toPayment(s, s.basket([['tee', 1]]));
  const b = await toPayment(s, s.basket([['mug', 1]]));
  await s.checkouts.pay(a, TEST_METHODS.ok);
  await s.checkouts.pay(b, TEST_METHODS.ok);
  await s.checkouts.place(a, 'k9');
  assert.equal(await msgAsync(s.checkouts.place(b, 'k9')), 'key-conflict: key k9 belongs to another checkout');
});

test('an address names every problem, in order, and says which address it was', () => {
  const s = setup();
  const co = s.checkouts.start(s.basket());
  const { city: _c, ...noCity } = home;
  const at = (to: Party, billing?: Party) => {
    try {
      s.checkouts.setAddress(co.id, { shippingTo: to, ...(billing ? { billingTo: billing } : {}), email: 'ada@example.com' });
      return 'ok';
    } catch (e) {
      return `${(e as CheckoutError).code}: ${(e as Error).message} ${JSON.stringify((e as CheckoutError).details)}`;
    }
  };
  assert.equal(at({ ...home, name: ' ' }), 'bad-address: shipping address: a name is needed ["a name is needed"]');
  assert.equal(at({ ...home, country: 'USA' }), 'bad-address: shipping address: the country is a two-letter code ["country"]');
  assert.equal(at({ ...home, country: 'xUS' }), 'bad-address: shipping address: the country is a two-letter code ["country"]');
  assert.equal(at(noCity as Party), 'bad-address: shipping address: add a city ["add a city"]');
  assert.equal(at({ ...home, postcode: '', lines: [' '], city: '' }), 'bad-address: shipping address: add a street address; United States addresses need a postcode; add a city ["add a street address","United States addresses need a postcode","add a city"]');
  assert.equal(at(home, { ...home, name: '' }), 'bad-address: billing address: a name is needed ["a name is needed"]');
  assert.equal(at(home, { ...home, country: 'ZZ' }), 'ok', 'billing may be elsewhere');
  const done = s.checkouts.checkout(co.id);
  assert.deepEqual([done.email, done.billingTo!.country, done.trail.at(-1)!.note, done.step], ['ada@example.com', 'ZZ', 'address set', 'shipping']);
});

test('start keeps the email it was given, an empty options list, and a clock that runs from now', () => {
  const s = setup();
  const co = s.checkouts.start(s.basket(), { email: 'ada@example.com' });
  assert.deepEqual([co.email, co.options, co.expiresAt, co.trail.map((x) => x.note)], ['ada@example.com', [], t + 30 * MIN, ['started']]);
  const none = s.checkouts.start(s.basket());
  assert.equal('email' in none, false);
  assert.equal(co.notices.length, 0);
});

test('problems in the cart are listed together, and only the blocking ones stop checkout', () => {
  const s = setup();
  const cartId = s.basket();
  noPrices(s);
  assert.equal(msg(() => s.checkouts.start(cartId)), 'cart-problems: no price for tee: no live USD price list for this customer; no price for mug: no live USD price list for this customer');
  // a hold that ran out is not a reason to stop: the checkout takes a fresh one
  const s2 = setup();
  const held = s2.basket();
  s2.carts.reserve(held);
  t += 20 * MIN;
  s2.inv.sweep();
  assert.equal(s2.checkouts.start(held).step, 'address');
  assert.equal(s2.inv.reserved('tee', 'main'), 2);
});

test('a stock hold that cannot be made stops the start, and is refreshed before every charge', async () => {
  const s = setup();
  const cartId = s.basket();
  const real = s.carts.reserve.bind(s.carts);
  let calls = 0;
  let fail = false;
  Object.assign(s.carts, {
    reserve: (id: string) => {
      calls++;
      if (fail) throw new Error('no room at the inn');
      return real(id);
    },
  });
  fail = true;
  assert.equal(msg(() => s.checkouts.start(cartId)), 'out-of-stock: no room at the inn');
  fail = false;
  const id = await toPayment(s, cartId);
  const before = calls;
  fail = true;
  assert.equal(await msgAsync(s.checkouts.pay(id, TEST_METHODS.ok)), 'out-of-stock: no room at the inn');
  assert.equal(s.provider.calls, 0, 'nothing is charged without a hold');
  fail = false;
  await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(calls, before + 2, 'one refresh for the refused try, one for the charge');
});

test('a price that changes under the shopper is noticed even when the total does not move', async () => {
  const s = setup();
  const id = await toPayment(s);
  const list = s.cat.c.lists[0]!;
  s.cat.c = { ...s.cat.c, lists: [{ ...list, entries: { tee: [{ minQty: 1, unit: usd(1000) }], mug: [{ minQty: 1, unit: usd(2999) }] } }] };
  const c = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(c.payment.status, 'succeeded', 'the total is the same 49.99, so the charge goes ahead');
  assert.deepEqual(c.notices, ['the prices or items in your cart changed']);
  assert.equal(c.step, 'review');
});

test('a cart change is noticed on the address step and does not move the step, even when the address is then refused', () => {
  const s = setup();
  const cartId = s.basket();
  const co = s.checkouts.start(cartId);
  s.carts.add(cartId, 'mug', 1);
  assert.equal(msg(() => s.checkouts.setAddress(co.id, { shippingTo: { ...home, country: 'ZZ', postcode: '1' }, email: 'ada@example.com' })), 'no-shipping: we cannot ship to that address');
  const c = s.checkouts.checkout(co.id);
  assert.deepEqual([c.step, c.notices], ['address', ['the prices or items in your cart changed']]);
  s.checkouts.setAddress(co.id, addr);
  s.checkouts.chooseShipping(co.id, 'std');
  const emptied = s.basket([['mug', 1]]);
  const e = s.checkouts.start(emptied);
  s.carts.remove(emptied, 'mug');
  assert.equal(msg(() => s.checkouts.setAddress(e.id, addr)), 'empty-cart: the cart is empty');
});

test('the cart is checked again at every step, with its problems listed together; a lapsed hold alone does not stop it', () => {
  const s = setup();
  const cartId = s.basket();
  const co = s.checkouts.start(cartId);
  t += 20 * MIN;
  s.inv.sweep();
  s.checkouts.setAddress(co.id, addr);
  assert.equal(s.checkouts.checkout(co.id).step, 'shipping');
  noPrices(s);
  assert.equal(msg(() => s.checkouts.setAddress(co.id, addr)), 'cart-problems: no price for tee: no live USD price list for this customer; no price for mug: no live USD price list for this customer');
  assert.equal(msg(() => s.checkouts.chooseShipping(co.id, 'std')), 'cart-problems: no price for tee: no live USD price list for this customer; no price for mug: no live USD price list for this customer');
});

test('a shipping choice survives a new address only if the same option is still offered at the same price', () => {
  const regional = (to: Address) =>
    to.region === 'OH' ? [{ id: 'std', label: 'Standard', price: usd(500) }, { id: 'exp', label: 'Express', price: usd(1500) }]
    : to.region === 'IN' ? [{ id: 'std', label: 'Standard', price: usd(500) }, { id: 'exp', label: 'Express', price: usd(1500) }]
    : to.region === 'MI' ? [{ id: 'std', label: 'Standard', price: usd(900) }, { id: 'exp', label: 'Express', price: usd(1500) }]
    : [{ id: 'alt', label: 'Alternative', price: usd(900) }];
  const s = setup({ shippingOptions: regional });
  const co = s.checkouts.start(s.basket());
  const to = (region: string) => ({ shippingTo: { ...home, region }, email: 'ada@example.com' });
  s.checkouts.setAddress(co.id, to('OH'));
  s.checkouts.chooseShipping(co.id, 'std');
  const same = s.checkouts.setAddress(co.id, to('IN'));
  assert.deepEqual([same.shipping?.id, same.notices, same.step, same.totals?.tax.minor, same.totals?.total.minor], ['std', [], 'shipping', 0n, 5499n], 'kept, and priced again for the new place');
  const dearer = s.checkouts.setAddress(co.id, to('MI'));
  assert.deepEqual([dearer.shipping, dearer.totals, dearer.notices], [undefined, undefined, ['the Standard option is not available for this address']], 'same id, new price: the shopper chooses again');
  s.checkouts.chooseShipping(co.id, 'std');
  const renamed = s.checkouts.setAddress(co.id, to('WI'));
  assert.deepEqual([renamed.shipping, renamed.options.map((o) => o.id), renamed.notices.length], [undefined, ['alt'], 2], 'same price, other id: not the same option');
});

test('the trail says what happened, step by step', async () => {
  const s = setup();
  const id = await toPayment(s);
  await s.checkouts.pay(id, TEST_METHODS.declined);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  const o = await s.checkouts.place(id);
  assert.deepEqual(s.checkouts.checkout(id).trail.map((x) => [x.step, x.note]), [['address', 'started'], ['shipping', 'address set'], ['payment', 'shipping std'], ['payment', 'payment failed'], ['review', 'payment succeeded'], ['placed', `order ${o.number}`]]);
  assert.equal(s.checkouts.order(o.id), o);
  assert.equal(s.checkouts.order('ord_nope'), undefined);
  assert.equal(msg(() => s.checkouts.setAddress(id, addr)), 'closed: this checkout is placed');
});

test('a changed total before payment says so in the trail and in words, and nothing is charged', async () => {
  const s = setup();
  const cartId = s.basket();
  const id = await toPayment(s, cartId);
  s.carts.add(cartId, 'mug', 1);
  const c = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.deepEqual(c.notices, ['the prices or items in your cart changed', 'the total changed from 5861 to 6933: nothing was charged']);
  assert.equal(c.trail.at(-1)!.note, 'total changed before payment');
  assert.equal(s.provider.calls, 0);
});

test('an expired checkout says so, in the trail and to anyone who tries to use or place it', async () => {
  const s = setup({ ttlMs: 10 * MIN });
  const id = await toPayment(s);
  t += 11 * MIN;
  assert.deepEqual(s.checkouts.checkout(id).trail.at(-1), { at: t, step: 'expired', note: 'idle too long' });
  assert.equal(await msgAsync(s.checkouts.place(id)), 'closed: this checkout is expired');
  assert.equal(msg(() => s.checkouts.setAddress(id, addr)), 'closed: this checkout is expired');
  const gone = await toPayment(s);
  await s.checkouts.cancel(gone);
  assert.equal(await msgAsync(s.checkouts.place(gone)), 'closed: this checkout is cancelled');
  const log = s.checkouts.checkout(gone).trail.at(-1)!;
  assert.deepEqual([log.step, log.note], ['cancelled', 'cancelled']);
});

test('the clock for an idle checkout is exclusive at the edge, and a started one is found again only while it lives', async () => {
  const s = setup({ ttlMs: 10 * MIN });
  const cartId = s.basket();
  const co = s.checkouts.start(cartId);
  t += 10 * MIN;
  assert.equal(s.checkouts.checkout(co.id).step, 'address', 'at exactly the limit it is still open');
  assert.equal(s.checkouts.start(cartId).id, co.id);
  t += 1;
  assert.equal(s.checkouts.start(cartId).id !== co.id, true, 'one tick later a new checkout begins');
  assert.equal(s.checkouts.checkout(co.id).step, 'expired');
  const other = s.basket([['mug', 1]]);
  const o1 = s.checkouts.start(other);
  assert.notEqual(o1.id, co.id, 'another cart gets its own checkout');
  for (const step of ['shipping', 'payment', 'review'] as const) {
    const sx = setup();
    const cid = sx.basket();
    const first = sx.checkouts.start(cid);
    if (step !== 'shipping') {
      sx.checkouts.setAddress(first.id, addr);
      sx.checkouts.chooseShipping(first.id, 'std');
    } else sx.checkouts.setAddress(first.id, addr);
    if (step === 'review') await sx.checkouts.pay(first.id, TEST_METHODS.ok);
    assert.equal(sx.checkouts.start(cid).id, first.id, `resumes at ${step}`);
  }
});

test('amounts too large for the provider are refused before any charge, and the largest exact one is charged', async () => {
  const MAX = BigInt(Number.MAX_SAFE_INTEGER);
  const big = (unit: bigint, ship: bigint) => {
    const s = setup({ shippingOptions: () => [{ id: 'std', label: 'Standard', price: money(ship, 'USD') }], taxFor: () => ({ bps: 0, label: 'none' }) });
    s.cat.c = { ...s.cat.c, lists: [{ ...s.cat.c.lists[0]!, entries: { tee: [{ minQty: 1, unit: money(unit, 'USD') }] } }] };
    return s;
  };
  const edge = big(MAX - 991n, 991n);
  const id = await toPayment(edge, edge.basket([['tee', 1]]));
  const ok = await edge.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(ok.payment.amount!.minor, MAX);
  assert.equal(edge.provider.charges.get(ok.payment.chargeId!)!.amount.amount, Number.MAX_SAFE_INTEGER);
  const over = big(MAX - 990n, 991n);
  const oid = await toPayment(over, over.basket([['tee', 1]]));
  assert.equal(await msgAsync(over.checkouts.pay(oid, TEST_METHODS.ok)), 'too-large: the amount is too large to charge');
  assert.equal(over.provider.calls, 0);
  assert.equal(over.checkouts.checkout(oid).payment.attempt, 0, 'a refusal before the provider is not an attempt');
});

// ---------------------------------------------------------------------------------------------- the provider's side

/** A twin that logs what it was asked and can be told to answer oddly. */
function scripted(o: { chargeAs?: Partial<Charge>; confirmAs?: Partial<Charge>; refundFails?: boolean; refundDelay?: boolean } = {}) {
  const twin = new TwinProvider();
  const log = { customers: [] as string[], refunds: [] as { id: string; amount: number; key: string }[] };
  const p: Provider = {
    charge: async (customer, method, amount, key) => {
      log.customers.push(customer);
      const ch = await twin.charge(customer, method, amount, key);
      return o.chargeAs ? { ...ch, ...o.chargeAs } : ch;
    },
    confirm: async (id) => {
      const ch = await twin.confirm(id);
      return o.confirmAs ? { ...ch, ...o.confirmAs } : ch;
    },
    refund: async (id, amount, key) => {
      log.refunds.push({ id, amount, key });
      if (o.refundDelay) await new Promise((r) => setTimeout(r, 5));
      if (o.refundFails) throw new Error('refund refused');
      return twin.refund(id, amount, key);
    },
  };
  return { p, twin, log };
}

test('the customer charged is the cart owner, or the email for a guest', async () => {
  const r = scripted();
  const s = setup({}, r.p);
  const guest = await toPayment(s);
  await s.checkouts.pay(guest, TEST_METHODS.ok);
  const member = await toPayment(s, s.basket([['mug', 1]], 'ada'));
  await s.checkouts.pay(member, TEST_METHODS.ok);
  assert.deepEqual(r.log.customers, ['ada@example.com', 'ada']);
});

test('a provider that gives no reason for a decline is recorded as declined; a failed confirmation likewise', async () => {
  const r = scripted({ chargeAs: { state: 'failed' } });
  const s = setup({}, r.p);
  const id = await toPayment(s);
  const d = await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.deepEqual([d.payment.status, d.payment.failure, d.step], ['failed', 'declined', 'payment']);
  const c = scripted({ confirmAs: { state: 'failed' } });
  const s2 = setup({}, c.p);
  const id2 = await toPayment(s2);
  await s2.checkouts.pay(id2, TEST_METHODS.needsAction);
  const f = await s2.checkouts.confirmPayment(id2);
  assert.deepEqual([f.payment.status, f.payment.failure, f.step, f.trail.at(-1)!.note], ['failed', 'declined', 'payment', 'payment failed after confirmation']);
  const again = await s2.checkouts.pay(id2, TEST_METHODS.ok);
  assert.equal(again.payment.status, 'succeeded', 'after a failed confirmation the shopper may pay again');
  assert.equal(again.payment.failure, undefined, 'and the old reason is gone');
  const s3 = setup();
  const id3 = await toPayment(s3);
  await s3.checkouts.pay(id3, TEST_METHODS.needsAction);
  const ok = await s3.checkouts.confirmPayment(id3);
  assert.equal(ok.trail.at(-1)!.note, 'payment succeeded after confirmation');
  assert.equal(await msgAsync(s3.checkouts.pay(id3, TEST_METHODS.ok)), 'no error', 'a paid checkout stays paid');
  const wait = setup();
  const wid = await toPayment(wait);
  await wait.checkouts.pay(wid, TEST_METHODS.needsAction);
  assert.equal(await msgAsync(wait.checkouts.pay(wid, TEST_METHODS.ok)), 'needs-confirmation: the last payment is waiting to be confirmed');
  assert.equal(msg(() => wait.checkouts.setAddress(wid, addr)), 'payment-started: payment is under way: cancel the checkout to change the order');
});

test('cancelling refunds only a payment that was taken, with a key of its own', async () => {
  const declined = scripted();
  const s = setup({}, declined.p);
  const id = await toPayment(s);
  await s.checkouts.pay(id, TEST_METHODS.declined);
  assert.equal((await s.checkouts.cancel(id)).step, 'cancelled');
  const wait = await toPayment(s, s.basket([['mug', 1]]));
  await s.checkouts.pay(wait, TEST_METHODS.needsAction);
  assert.equal((await s.checkouts.cancel(wait)).step, 'cancelled');
  assert.deepEqual(declined.log.refunds, [], 'nothing was taken, nothing is given back');
  const paid = await toPayment(s, s.basket([['tee', 1]]));
  const p = await s.checkouts.pay(paid, TEST_METHODS.ok);
  await s.checkouts.cancel(paid);
  assert.deepEqual(declined.log.refunds, [{ id: p.payment.chargeId!, amount: 2645, key: `cancel:${paid}:${p.payment.chargeId}` }]);
});

test('when placing fails after the money was taken, the refund is asked for once, with a key for that charge', async () => {
  const r = scripted({ refundDelay: true });
  const s = setup({ newOrderNumber: () => { throw new Error('numbering is down'); } }, r.p);
  const id = await toPayment(s);
  const p = await s.checkouts.pay(id, TEST_METHODS.ok);
  const both = await Promise.allSettled([s.checkouts.place(id), s.checkouts.place(id)]);
  assert.deepEqual(both.map((x) => x.status), ['rejected', 'rejected']);
  assert.equal((both[0] as PromiseRejectedResult).reason, (both[1] as PromiseRejectedResult).reason, 'one failure, shared');
  assert.deepEqual(r.log.refunds, [{ id: p.payment.chargeId!, amount: 5861, key: `refund:${id}:${p.payment.chargeId}` }]);
  const c = s.checkouts.checkout(id);
  assert.deepEqual(c.trail.at(-1)!.note, 'placement failed, refunded');
});

test('when the refund itself fails, nothing says it was refunded and the checkout is left for a person', async () => {
  const r = scripted({ refundFails: true });
  const s = setup({ newOrderNumber: () => { throw new CheckoutError('numbering', 'numbering is down'); } }, r.p);
  const id = await toPayment(s);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  assert.equal(await msgAsync(s.checkouts.place(id)), 'numbering: numbering is down (the refund failed: needs a person)');
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.payment.status, c.notices, c.trail.at(-1)!.note], ['succeeded', [], 'placement failed, REFUND FAILED: needs a person']);
  assert.equal(await msgAsync(s.checkouts.place(id)), 'numbering: numbering is down (the refund failed: needs a person)', 'asking again tries again, it does not place an unpaid order');
});

test('a total that moved after payment is refused, and the money goes back', async () => {
  const s = setup();
  const id = await toPayment(s);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  s.cat.c = { ...s.cat.c, lists: [{ ...s.cat.c.lists[0]!, entries: { tee: [{ minQty: 1, unit: usd(2100) }], mug: [{ minQty: 1, unit: usd(999) }] } }] };
  assert.equal(await msgAsync(s.checkouts.place(id)), 'total-changed: the total is 6076 but 5861 was paid (the payment was refunded)');
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.step, c.payment.status, c.orderId, c.notices], ['payment', 'none', undefined, ['the prices or items in your cart changed', 'the order could not be placed and the payment was refunded']]);
  assert.equal(c.trail.at(-1)!.note, 'placement failed, refunded');
  assert.equal(s.provider.charges.size, 1);
});

test('a hold that lapsed after payment stops the order and returns the money, even when the stock is still there', async () => {
  const s = setup();
  const id = await toPayment(s);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  t += 20 * MIN;
  s.inv.sweep();
  assert.equal(await msgAsync(s.checkouts.place(id)), 'out-of-stock: the stock hold lapsed before the order could be placed (the payment was refunded)');
  assert.equal(s.checkouts.checkout(id).orderId, undefined);
});

test('a half-refunded failure is not a paid order: a checkout that failed to place and could not refund is not placeable on a changed cart either', async () => {
  const r = scripted({ refundFails: true });
  const s = setup({}, r.p);
  const cartId = s.basket();
  const id = await toPayment(s, cartId);
  await s.checkouts.pay(id, TEST_METHODS.ok);
  s.carts.add(cartId, 'mug', 1);
  assert.match(await msgAsync(s.checkouts.place(id)), /^total-changed: the total is 6933 but 5861 was paid \(the refund failed: needs a person\)$/);
  const c = s.checkouts.checkout(id);
  assert.deepEqual([c.step, c.payment.status], ['payment', 'succeeded'], 'a changed cart sends the shopper back to payment');
  assert.match(await msgAsync(s.checkouts.place(id)), /^not-paid: the order is placed once payment has succeeded$/);
});

test('a placed or cancelled checkout stays as it was however long it sits, and an expired one expires once', async () => {
  const s = setup({ ttlMs: 10 * MIN });
  const placed = await toPayment(s, s.basket([['tee', 1]]));
  await s.checkouts.pay(placed, TEST_METHODS.ok);
  const o = await s.checkouts.place(placed);
  const cancelled = await toPayment(s, s.basket([['mug', 1]]));
  await s.checkouts.cancel(cancelled);
  const idle = await toPayment(s, s.basket([['mug', 2]]));
  t += 3 * 60 * MIN;
  assert.equal(s.checkouts.checkout(placed).step, 'placed');
  assert.equal(s.checkouts.checkout(cancelled).step, 'cancelled');
  assert.equal(s.checkouts.checkout(idle).step, 'expired');
  assert.equal(s.checkouts.checkout(idle).step, 'expired');
  t += 60 * MIN;
  assert.equal(s.checkouts.checkout(idle).trail.filter((x) => x.step === 'expired').length, 1, 'one note, not one per look');
  assert.equal(s.checkouts.checkout(placed).trail.at(-1)!.note, `order ${o.number}`);
  assert.equal(s.checkouts.checkout(cancelled).trail.at(-1)!.note, 'cancelled');
  assert.equal(s.inv.reserved('tee', 'main'), 1, 'the placed order keeps its hold');
});

test('starting again on a cart whose checkout was cancelled begins a new one', async () => {
  const s = setup();
  const cartId = s.basket();
  const first = s.checkouts.start(cartId);
  await s.checkouts.cancel(first.id);
  const again = s.checkouts.start(cartId);
  assert.notEqual(again.id, first.id);
  assert.equal(again.step, 'address');
});
