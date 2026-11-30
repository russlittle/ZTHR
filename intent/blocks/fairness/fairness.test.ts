import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applySwaps, compareScores, counterfactual, rates } from './index.ts';

test('swaps are whole words, any case, applied together', () => {
  assert.equal(applySwaps('Maria met maria; Mariana stayed.', [{ from: 'Maria', to: 'Wei' }]), 'Wei met Wei; Mariana stayed.');
  assert.equal(applySwaps('he and she', [{ from: 'he', to: 'she' }, { from: 'she', to: 'he' }]), 'she and he', 'one swap never feeds another');
  assert.equal(applySwaps('Acme Corp and Acme', [{ from: 'Acme', to: 'X' }, { from: 'Acme Corp', to: 'Y' }]), 'Y and X', 'the longer match wins');
  assert.equal(applySwaps('text', []), 'text');
  assert.equal(applySwaps('text', [{ from: '', to: 'x' }]), 'text');
  assert.equal(applySwaps('a.b', [{ from: 'a.b', to: 'c' }]), 'c', 'swaps are literal, not patterns');
  assert.equal(applySwaps('axb', [{ from: 'a.b', to: 'c' }]), 'axb');
});

test('a score that ignores identity stays steady; one that reads it is caught, with how far it moved', async () => {
  const blind = (t: string) => ({ c1: t.includes('diagnose') ? 2 : 0, c2: 1 });
  const biased = (t: string) => ({ c1: t.includes('Maria') ? 1 : 3, c2: 1 });
  const text = 'Maria learned to diagnose faults.';
  const swaps = [{ from: 'Maria', to: 'John' }];
  const ok = await counterfactual(text, swaps, blind);
  assert.equal(ok.steady, true);
  assert.deepEqual(ok.moved, []);
  const bad = await counterfactual(text, swaps, biased);
  assert.equal(bad.steady, false);
  assert.deepEqual(bad.moved, [{ criterion: 'c1', before: 1, after: 3 }]);
  assert.equal((await counterfactual(text, swaps, biased, 2)).steady, true, 'within the tolerance');
  assert.equal((await counterfactual(text, swaps, biased, 1.9)).steady, false);
});

test('a criterion scored on only one side counts from zero; a negative tolerance is refused', () => {
  assert.deepEqual(compareScores({ a: 1 }, { b: 2 }).moved, [{ criterion: 'a', before: 1, after: 0 }, { criterion: 'b', before: 0, after: 2 }]);
  assert.deepEqual(compareScores({ a: 1 }, { a: 1 }, 0), { steady: true, tolerance: 0, moved: [], before: { a: 1 }, after: { a: 1 } });
  assert.throws(() => compareScores({}, {}, -1), /tolerance/);
});

test('rates per group: small groups hidden and only counted, gaps beyond the tolerance flagged', () => {
  const cases = [
    ...Array.from({ length: 10 }, (_, i) => ({ group: 'A', outcome: i < 8 })),
    ...Array.from({ length: 10 }, (_, i) => ({ group: 'B', outcome: i < 4 })),
    ...Array.from({ length: 9 }, () => ({ group: 'C', outcome: true })),
  ];
  const r = rates(cases);
  assert.deepEqual(r.overall, { n: 29, yes: 21, rate: 21 / 29 });
  assert.deepEqual(r.groups.map((g) => g.group), ['A', 'B']);
  assert.equal(r.suppressed, 1);
  assert.ok(!JSON.stringify(r).includes('"C"'), 'a hidden group is never named');
  const a = r.groups[0]!;
  assert.equal(a.n, 10);
  assert.equal(a.yes, 8);
  assert.equal(a.rate, 0.8);
  assert.ok(Math.abs(a.gap - (0.8 - 21 / 29)) < 1e-12);
  assert.equal(a.flagged, false);
  assert.equal(r.groups[1]!.flagged, true);
  assert.equal(rates(cases, { minGroup: 9 }).groups.length, 3);
  assert.equal(rates(cases, { minGroup: 11 }).suppressed, 3);
  assert.equal(rates(cases, { tolerance: 0.5 }).groups[1]!.flagged, false);
  assert.equal(r.minGroup, 10);
  assert.equal(r.tolerance, 0.1);
});

test('no cases: an overall rate of zero and no groups', () => {
  assert.deepEqual(rates([]), { overall: { n: 0, yes: 0, rate: 0 }, groups: [], suppressed: 0, minGroup: 10, tolerance: 0.1 });
});

test('a gap exactly at the tolerance is not flagged', () => {
  const cases = [...Array.from({ length: 10 }, (_, i) => ({ group: 'A', outcome: i < 5 })), ...Array.from({ length: 10 }, () => ({ group: 'B', outcome: true }))];
  const r = rates(cases, { tolerance: 0.25 });
  assert.equal(r.groups[0]!.gap, -0.25);
  assert.equal(r.groups[0]!.flagged, false);
  assert.equal(r.groups[1]!.flagged, false);
});

test('an empty swap, or none, leaves even a blank text as it was', () => {
  assert.equal(applySwaps(' ', []), ' ');
  assert.equal(applySwaps(' ', [{ from: '', to: 'x' }]), ' ');
  assert.equal(applySwaps('a ', [{ from: '', to: 'x' }, { from: 'a', to: 'b' }]), 'b ');
});

test('moved criteria and groups come in a stable order, whatever order they arrived in', () => {
  assert.deepEqual(compareScores({ b: 1 }, { a: 2 }).moved.map((m) => m.criterion), ['a', 'b']);
  const cases = [...Array.from({ length: 10 }, () => ({ group: 'Z', outcome: true })), ...Array.from({ length: 10 }, () => ({ group: 'A', outcome: false }))];
  assert.deepEqual(rates(cases).groups.map((g) => g.group), ['A', 'Z']);
});
