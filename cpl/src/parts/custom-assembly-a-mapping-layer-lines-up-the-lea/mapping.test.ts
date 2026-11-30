import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { mapLearning, shows, suggest } from './index.ts';

const p = (n: number, text: string, tag: TaggedPassage['tag'] = 'learning'): TaggedPassage => ({ n, text, tag, facets: [], cues: [] });
const passages = [p(1, 'I learned to diagnose problems by isolating one layer.'), p(2, 'I compared cost and risk over three years.'), p(3, 'I ran the budget office for years.', 'experience')];

test('outcomes met and gaps, side by side, from learning only', () => {
  const [ism, pm] = mapLearning(sampleMap, ['BME-2105', 'BME-3120'], passages);
  assert.deepEqual(ism!.met.map((m) => m.outcome), ['BME-2105.1', 'BME-2105.2']);
  assert.ok(ism!.gaps.some((g) => g.outcome === 'BME-2105.5'), 'budget is a gap: the passage naming it is experience');
  assert.equal(pm!.met.length + pm!.gaps.length, 4);
});

test('keywords match the start of a word, not the inside', () => {
  assert.equal(shows('we tested it', ['test']), true);
  assert.equal(shows('the contest', ['test']), false);
});

test('suggestions rank a program\'s courses by how much is met; unknown courses are refused', () => {
  assert.equal(suggest(sampleMap, 'BME-BS', passages)[0]!.code, 'BME-2105');
  assert.throws(() => mapLearning(sampleMap, ['XX-1'], passages), /not in curricular map/);
});
