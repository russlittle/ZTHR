import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelRefused } from '../../../../intent/blocks/model-panel/index.ts';
import { rubricForCourses, sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { panelRecommendation, review, SAMPLE_SEATS, sampleSeats, seatRows } from './index.ts';

const passages = [
  { n: 1, text: 'For six years I have run the help desk for a 400-person county agency.' },
  { n: 2, text: 'I learned to evaluate business problems by isolating one layer at a time, using information systems and analytical tools.' },
  { n: 3, text: 'I compared cost and risk of keeping the old mail server, using data to develop a solution.' },
  { n: 4, text: 'I managed the cutover and tested it with a pilot group.' },
  { n: 5, text: 'I keep a record of every outage and use the data to set priorities.' },
];
const rubric = rubricForCourses(sampleMap, ['BUSN 3122']);
let t = 0;
const now = () => ++t;

test('three families score side by side; every claim cites passages that exist; experience names no outcome', async () => {
  const r = await review(sampleMap, passages, rubric, { now });
  assert.equal(r.status, 'agreed');
  const rows = seatRows(r);
  assert.equal(new Set(rows.map((x) => x.family)).size, 3);
  assert.ok(rows.every((x) => x.valid));
  for (const a of r.answers) for (const c of a.answer!.claims) {
    assert.ok(c.passages.every((n) => passages.some((p) => p.n === n)));
    if (c.kind === 'experience') assert.deepEqual(c.targets, []);
  }
  assert.ok(rows[0]!.cites.includes(2));
  assert.equal(panelRecommendation(r)!.credits, 4);
});

test('a seat that cites a passage that does not exist is rejected by plain code', async () => {
  const seats = sampleSeats(sampleMap);
  seats[2] = { ...seats[2]!, call: async () => JSON.stringify({ claims: [{ text: 'x', kind: 'learning', passages: [99], targets: ['BUSN 3122 T'] }], scores: Object.fromEntries(rubric.criteria.map((c) => [c.id, 1])), recommendation: { credits: 4, level: 'introductory', liberalArts: false } }) };
  const r = await review(sampleMap, passages, rubric, { seats, now });
  assert.equal(r.status, 'incomplete');
  assert.match(seatRows(r)[2]!.problems.join(' '), /passage 99 does not exist/);
});

test('seats that keep disagreeing rerun, then show as split', async () => {
  const seats = sampleSeats(sampleMap);
  seats[2] = { ...seats[2]!, call: async () => JSON.stringify({ claims: [], scores: Object.fromEntries(rubric.criteria.map((c) => [c.id, 0])), recommendation: { credits: 4, level: 'introductory', liberalArts: false } }) };
  const r = await review(sampleMap, passages, rubric, { seats, now });
  assert.equal(r.status, 'split');
  assert.equal(r.rounds.length, 2, 'reran once');
});

test('a panel of fewer than three families will not run', async () => {
  const seats = sampleSeats(sampleMap, [SAMPLE_SEATS[0]!, { ...SAMPLE_SEATS[1]!, family: 'google' }, SAMPLE_SEATS[2]!]);
  await assert.rejects(review(sampleMap, passages, rubric, { seats, now }), PanelRefused);
});
