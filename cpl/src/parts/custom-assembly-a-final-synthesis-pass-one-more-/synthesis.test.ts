import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rubricForCourses, sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { review } from '../custom-assembly-all-three-ai-scores-are-shown-si/index.ts';
import { checkSynthesis, synthesize } from './index.ts';

const passages = [
  { n: 1, text: 'I learned to evaluate business problems with information systems and analytical tools.' },
  { n: 2, text: 'I compared cost and risk of two mail systems.' },
  { n: 3, text: 'I managed the cutover and tested it with a pilot group.' },
  { n: 4, text: 'I keep a record of every outage and use the data to set priorities.' },
];
let t = 0;

test('course by course, citing real passages and real courses, never awarding', async () => {
  const r = await review(sampleMap, passages, rubricForCourses(sampleMap, ['BUSN 3122', 'ECET 3035']), { now: () => ++t });
  const s = synthesize(r, sampleMap, ['BUSN 3122', 'ECET 3035']);
  assert.deepEqual(s.courses.map((c) => c.course), ['BUSN 3122']);
  assert.deepEqual(checkSynthesis(s, passages, sampleMap), []);
  assert.equal(s.awards, false);
});

test('plain code rejects a made-up course, a made-up passage and an award', () => {
  const bad = { seat: 's', agreement: '', differences: [], courses: [{ course: 'XX-9', credits: 3, level: 'introductory' as const, liberalArts: false, cites: [42], why: '' }], awards: true as unknown as false };
  const p = checkSynthesis(bad, passages, sampleMap);
  assert.ok(p.some((x) => /XX-9 is not a course/.test(x)));
  assert.ok(p.some((x) => /passage 42/.test(x)));
  assert.ok(p.some((x) => /never award/.test(x)));
});
