import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { assertOnce, buildPackage } from './index.ts';

const p = (n: number, text: string, tag: TaggedPassage['tag'] = 'learning'): TaggedPassage => ({ n, text, tag, facets: [], cues: [] });

test('each passage is credited to one course only, and a course needs half its outcomes', () => {
  const passages = [
    p(1, 'I learned to diagnose problems by isolating one layer, and kept a record of every outage to set priorities.'),
    p(2, 'I compared cost and risk of two mail systems.'),
    p(3, 'I planned the cutover, tested it with a pilot group, and trained 30 staff.'),
    p(4, 'I coordinated stakeholders and kept the team informed on the schedule.'),
    p(5, 'For six years I worked the help desk.', 'experience'),
  ];
  const pkg = buildPackage(sampleMap, ['BME-2105', 'BME-3120', 'BME-2240'], passages);
  assertOnce(pkg);
  const all = pkg.parts.flatMap((x) => x.passages);
  assert.equal(new Set(all).size, all.length, 'no passage placed twice');
  assert.ok(pkg.unused.includes(5), 'experience is never credited');
  const ism = pkg.parts.find((x) => x.code === 'BME-2105')!;
  assert.equal(ism.included, true);
  assert.equal(pkg.credits, pkg.parts.filter((x) => x.included).reduce((t, x) => t + x.credits, 0));
});

test('a package that credits one passage twice is refused', () => {
  assert.throws(() => assertOnce({ parts: [{ code: 'A', title: '', credits: 1, passages: [3], met: [], gaps: [], included: true }, { code: 'B', title: '', credits: 1, passages: [3], met: [], gaps: [], included: true }] }), /passage 3 is credited to both A and B/);
});
