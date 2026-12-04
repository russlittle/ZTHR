import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allCourses, courseOf, foundationOf, LEVELS, outcomeIds, rubricFor, rubricForCourses, sampleMap, stems } from './index.ts';

test('the map is the catalog snapshot, marked as such, saying course outcomes are still to be imported', () => {
  assert.equal(sampleMap.sample, true);
  assert.match(sampleMap.source, /snapshot of 2026-11-30/);
  assert.match(sampleMap.source, /Course outcomes to be imported from SUNY Empire/);
  assert.equal(sampleMap.programs.length, 6);
});

test('each course is judged by its program outcomes for its foundations and its title, each with a source', () => {
  const c = courseOf(sampleMap, 'BUSN 3122')!;
  assert.equal(c.title, 'Management Information Systems');
  assert.ok(c.outcomes.some((o) => o.id === 'BUSN 3122 F2a' && /Information Management/.test(o.text)));
  assert.ok(c.outcomes.some((o) => o.id === 'BUSN 3122 T'));
  assert.ok(c.outcomes.every((o) => o.source?.startsWith('https://catalog.sunyempire.edu')));
  assert.equal(c.level, 'advanced');
  assert.match(c.levelNote!, /unconfirmed/);
  for (const k of allCourses(sampleMap)) assert.ok(k.credits > 0 && k.outcomes.length > 0 && k.outcomes.every((o) => o.keywords.length > 0), k.code);
});

test('outcome ids are unique within a program; stems drop the numbering and filler words', () => {
  for (const p of sampleMap.programs) {
    const ids = p.courses.flatMap((c) => c.outcomes.map((o) => o.id));
    assert.equal(new Set(ids).size, ids.length, p.id);
  }
  assert.ok(outcomeIds(sampleMap).length > 394);
  assert.deepEqual(stems('F2: Students will be able to compare ideologies'), ['compar', 'ideolo']);
  assert.equal(foundationOf('Foundation 3: Economics.'), 'F3');
  assert.equal(foundationOf('Integrate knowledge'), null);
});

test('a rubric is built from the outcomes, versioned with the map, on the same four levels', () => {
  const r = rubricFor(sampleMap, 'BUSN 3122');
  assert.deepEqual(r.criteria.map((c) => c.id), courseOf(sampleMap, 'BUSN 3122')!.outcomes.map((x) => x.id));
  assert.ok(r.criteria.every((c) => c.min === 0 && c.max === LEVELS.length - 1));
  assert.match(r.version, /^catalog-2026-11-30\//);
  assert.throws(() => rubricFor(sampleMap, 'NOPE 1'), /not a course/);
  assert.equal(rubricForCourses(sampleMap, ['BUSN 3122', 'MGMT 4030']).criteria.length, courseOf(sampleMap, 'BUSN 3122')!.outcomes.length + courseOf(sampleMap, 'MGMT 4030')!.outcomes.length);
});
