import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { assertOnce, buildPackage } from './index.ts';

const p = (n: number, text: string, tag: TaggedPassage['tag'] = 'learning'): TaggedPassage => ({ n, text, tag, facets: [], cues: [] });

test('each passage is credited to one course only, and a course needs half its outcomes', () => {
  const passages = [
    p(1, 'I learned to evaluate business problems with information systems and data.'),
    p(2, 'I managed the project and analyzed the data quantitatively.'),
    p(3, 'I communicate clear, professional messages to stakeholders as the organization goes through change.'),
    p(4, 'I learned to analyze workplace behavior of individuals and groups.'),
    p(5, 'For six years I worked the help desk.', 'experience'),
  ];
  const pkg = buildPackage(sampleMap, ['BUSN 3122', 'MGMT 4030', 'HRMS 4015'], passages);
  assertOnce(pkg);
  const all = pkg.parts.flatMap((x) => x.passages);
  assert.equal(new Set(all).size, all.length, 'no passage placed twice');
  assert.ok(pkg.unused.includes(5), 'experience is never credited');
  assert.ok(pkg.parts.find((x) => x.code === 'BUSN 3122')!.included);
  assert.ok(pkg.parts.find((x) => x.code === 'HRMS 4015')!.included);
  assert.equal(pkg.credits, pkg.parts.filter((x) => x.included).reduce((t, x) => t + x.credits, 0));
});

test('a package that credits one passage twice is refused', () => {
  assert.throws(() => assertOnce({ parts: [{ code: 'A', title: '', credits: 1, passages: [3], met: [], gaps: [], included: true }, { code: 'B', title: '', credits: 1, passages: [3], met: [], gaps: [], included: true }] }), /passage 3 is credited to both A and B/);
});
