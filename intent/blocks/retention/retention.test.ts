import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restore, sweep, trash, withDependents, type Item, type Policy } from './index.ts';

const DAY = 86_400_000;
const items: Item[] = [
  { kind: 'student', id: 's1', createdAt: 0 },
  { kind: 'bill', id: 'b1', parents: [{ kind: 'student', id: 's1' }], createdAt: 0 },
  { kind: 'reminder', id: 'r1', parents: [{ kind: 'bill', id: 'b1' }], createdAt: 0 },
  { kind: 'bill', id: 'b2', createdAt: 0, closedAt: 0 },
];

test('a record goes to the trash with everything that depends on it, and comes back the same way', () => {
  assert.deepEqual(withDependents(items, { kind: 'student', id: 's1' }).map((x) => x.id).sort(), ['b1', 'r1', 's1']);
  const t = trash(items, { kind: 'student', id: 's1' }, 5);
  assert.deepEqual(t.filter((x) => x.trashedAt).map((x) => x.id).sort(), ['b1', 'r1', 's1']);
  const r = restore(t, { kind: 'student', id: 's1' });
  assert.equal(r.filter((x) => x.trashedAt).length, 0);
  assert.deepEqual(restore(items, { kind: 'bill', id: 'b2' }), items, 'restoring what is not in the trash changes nothing');
});

test('restore brings back only what went into the trash together', () => {
  const once = trash(items, { kind: 'reminder', id: 'r1' }, 1);
  const twice = trash(once, { kind: 'student', id: 's1' }, 2);
  const back = restore(twice, { kind: 'student', id: 's1' });
  assert.equal(back.find((x) => x.id === 'r1')!.trashedAt, 1, 'the reminder deleted on its own stays deleted');
});

test('the sweep says what to purge or archive, and why, and respects holds', () => {
  const policies = { bill: { keepDays: 365, then: 'archive' as const, trashDays: 30 }, reminder: { keepDays: 90, then: 'purge' as const, trashDays: 7 } };
  const now = 400 * DAY;
  const t = trash(items, { kind: 'reminder', id: 'r1' }, now - 8 * DAY);
  const plan = sweep([...t, { kind: 'bill', id: 'b3', createdAt: 0, closedAt: 0, hold: true }], policies, now);
  assert.deepEqual(plan.steps, [
    { kind: 'reminder', id: 'r1', action: 'purge', why: 'in the trash 7 days' },
    { kind: 'bill', id: 'b2', action: 'archive', why: 'closed more than 365 days' },
  ]);
  assert.equal(plan.held, 1);
  assert.deepEqual(plan.noPolicy, ['student'], 'a kind with no policy is named, never swept by default');
});

const ref = (kind: string, id: string) => ({ kind, id });
const ids = (xs: readonly Item[]) => xs.map((x) => x.id).sort();

test('dependents: only records that depend on the root, through any one of several parents, and cycles end', () => {
  const g: Item[] = [
    { kind: 'k', id: 'root', createdAt: 0 },
    { kind: 'k', id: 'other', createdAt: 0 },
    { kind: 'k', id: 'both', createdAt: 0, parents: [ref('k', 'other'), ref('k', 'root')] },
    { kind: 'k', id: 'child', createdAt: 0, parents: [ref('k', 'both')] },
    { kind: 'k', id: 'unrelated', createdAt: 0, parents: [ref('k', 'other')] },
    { kind: 'k', id: 'loner', createdAt: 0 },
  ];
  assert.deepEqual(ids(withDependents(g, ref('k', 'root'))), ['both', 'child', 'root']);
  assert.deepEqual(withDependents(g, ref('k', 'ghost')), [], 'a record that does not exist has no dependents and is not invented');
  const cyc: Item[] = [
    { kind: 'k', id: 'a', createdAt: 0, parents: [ref('k', 'b')] },
    { kind: 'k', id: 'b', createdAt: 0, parents: [ref('k', 'a')] },
  ];
  assert.deepEqual(ids(withDependents(cyc, ref('k', 'a'))), ['a', 'b']);
});

test('restore finds its own root, ignores unknown roots, and returns whole records', () => {
  const g: Item[] = [
    { kind: 'k', id: 'x', createdAt: 1, trashedAt: 7 },
    { kind: 'k', id: 'y', createdAt: 2, closedAt: 3 },
    { kind: 'k', id: 'z', createdAt: 4, trashedAt: 9 },
  ];
  assert.deepEqual(restore(g, ref('k', 'z')), [g[0], g[1], { kind: 'k', id: 'z', createdAt: 4, trashedAt: null }]);
  assert.deepEqual(restore(g, ref('k', 'nope')), g, 'an unknown record changes nothing');
  assert.deepEqual(restore(g, ref('k', 'y')), g);
});

const P: Policy = { keepDays: 10, then: 'archive', trashDays: 5 };
const plan = (it: Partial<Item>, p = P, now = 100 * DAY) => sweep([{ kind: 'k', id: 'i', createdAt: 0, ...it }], { k: p }, now).steps;

test('trash purge is due exactly when the trash period is over, and only for trashed records', () => {
  assert.equal(plan({ trashedAt: 95 * DAY }).length, 1, 'due on the last day');
  assert.equal(plan({ trashedAt: 95 * DAY + 1 }).length, 0, 'one millisecond early is too early');
  assert.equal(plan({ trashedAt: 50 * DAY })[0]!.action, 'purge');
  assert.equal(plan({ trashedAt: 99 * DAY }).length, 0);
  assert.equal(plan({ trashedAt: 0, closedAt: 0 }, { ...P, keepDays: 1 }).length, 1);
  assert.deepEqual(plan({ trashedAt: 0, closedAt: 0 }, { ...P, keepDays: 1, then: 'archive' })[0]!.action, 'purge', 'a trashed record is purged, not archived');
  assert.equal(plan({ trashedAt: 200 * DAY }).length, 0, 'a trash date in the future is not due');
  assert.equal(plan({ trashedAt: 0 }, { ...P, trashDays: 0.5 }, 0.5 * DAY).length, 1, 'durations are in days');
});

test('closed records are archived or purged exactly when keepDays is over, never when open, trashed, or kept for good', () => {
  assert.deepEqual(plan({ closedAt: 90 * DAY }), [{ kind: 'k', id: 'i', action: 'archive', why: 'closed more than 10 days' }]);
  assert.equal(plan({ closedAt: 90 * DAY + 1 }).length, 0);
  assert.equal(plan({ closedAt: 91 * DAY }).length, 0);
  assert.equal(plan({ closedAt: 0 }, { ...P, then: 'purge' })[0]!.action, 'purge');
  assert.equal(plan({}).length, 0, 'open records are kept');
  assert.equal(plan({ closedAt: 0 }, { ...P, keepDays: null }).length, 0, 'null keeps for good');
  assert.equal(plan({ closedAt: 0, trashedAt: 99 * DAY }).length, 0, 'a trashed record waits out its trash period');
  assert.equal(plan({ closedAt: 100 * DAY - 1 }, { ...P, keepDays: 1 }, 100 * DAY).length, 0, 'durations are in days');
  assert.equal(plan({ closedAt: 0 }, { ...P, keepDays: 0 }, 0).length, 1, 'keepDays 0 applies at the moment of closing');
});

test('kinds with no policy are named once each, in order', () => {
  const r = sweep([{ kind: 'zeta', id: '1', createdAt: 0 }, { kind: 'alpha', id: '1', createdAt: 0 }, { kind: 'zeta', id: '2', createdAt: 0 }], {}, 0);
  assert.deepEqual(r.noPolicy, ['alpha', 'zeta']);
});

test('a hold on a record also protects what it depends on from being purged out from under it', () => {
  const g: Item[] = [
    { kind: 'k', id: 'parent', createdAt: 0, trashedAt: 0 },
    { kind: 'k', id: 'child', createdAt: 0, trashedAt: 0, parents: [ref('k', 'parent')], hold: true },
    { kind: 'k', id: 'free', createdAt: 0, trashedAt: 0 },
  ];
  const r = sweep(g, { k: P }, 100 * DAY);
  assert.deepEqual(r.steps.map((s) => s.id), ['free']);
  assert.equal(r.held, 2);
  const deep: Item[] = [
    { kind: 'k', id: 'a', createdAt: 0, closedAt: 0 },
    { kind: 'k', id: 'b', createdAt: 0, closedAt: 0, parents: [ref('k', 'a')] },
    { kind: 'k', id: 'c', createdAt: 0, closedAt: 0, parents: [ref('k', 'b')], hold: true },
  ];
  assert.deepEqual(sweep(deep, { k: P }, 100 * DAY).steps, [], 'the hold reaches every ancestor');
  const loop: Item[] = [
    { kind: 'k', id: 'a', createdAt: 0, parents: [ref('k', 'b')] },
    { kind: 'k', id: 'b', createdAt: 0, parents: [ref('k', 'a')], hold: true },
  ];
  assert.equal(sweep(loop, { k: P }, 0).held, 2, 'a cycle of ancestors ends');
});

test('a policy with a negative or non-numeric duration deletes nothing and is reported', () => {
  const old: Item[] = [{ kind: 'k', id: 'i', createdAt: 0, closedAt: 0 }, { kind: 'k', id: 't', createdAt: 0, trashedAt: 0 }];
  for (const bad of [{ ...P, trashDays: -1 }, { ...P, trashDays: NaN }, { ...P, keepDays: -1 }, { ...P, keepDays: NaN }, { ...P, trashDays: Infinity }]) {
    const r = sweep(old, { k: bad }, 100 * DAY);
    assert.deepEqual(r.steps, []);
    assert.deepEqual(r.invalid, ['k']);
  }
  assert.deepEqual(sweep(old, { k: { ...P, keepDays: null } }, 100 * DAY).invalid, []);
});
