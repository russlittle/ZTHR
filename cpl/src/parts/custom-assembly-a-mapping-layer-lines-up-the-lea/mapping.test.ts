import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { mapLearning, shows, suggest } from './index.ts';

const p = (n: number, text: string, tag: TaggedPassage['tag'] = 'learning'): TaggedPassage => ({ n, text, tag, facets: [], cues: [] });
const passages = [p(1, 'I learned to evaluate problems with data and analytical tools.'), p(2, 'I led the project and managed its schedule.'), p(3, 'For years I ran the information systems office.', 'experience')];

test('outcomes met and gaps, side by side, from learning only', () => {
  const [mis, pm] = mapLearning(sampleMap, ['BUSN 3122', 'MGMT 4030'], passages);
  assert.deepEqual(mis!.met.map((m) => m.outcome), ['BUSN 3122 F2a', 'BUSN 3122 T']);
  assert.deepEqual(mis!.met[0]!.passages, [1, 2]);
  assert.deepEqual(mis!.met[1]!.passages, [2], 'the title outcome is met by "managed", not by the experience passage');
  assert.equal(pm!.met.length + pm!.gaps.length, 2);
});

test('keywords match the start of a word, not the inside', () => {
  assert.equal(shows('we tested it', ['test']), true);
  assert.equal(shows('the contest', ['test']), false);
});

test('suggestions rank a program\'s courses by how much is met; unknown courses are refused', () => {
  assert.ok(suggest(sampleMap, 'bme', passages)[0]!.met.length > 0);
  assert.throws(() => mapLearning(sampleMap, ['XX 1'], passages), /not in curricular map/);
});
