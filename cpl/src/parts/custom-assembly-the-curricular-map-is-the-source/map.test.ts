import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allCourses, courseOf, LEVELS, outcomeIds, rubricFor, rubricForCourses, sampleMap } from './index.ts';

test('the sample map is marked as sample and says where the real one comes from', () => {
  assert.equal(sampleMap.sample, true);
  assert.match(sampleMap.source, /SUNY Empire catalog/);
});

test('every course has outcomes with keywords, unique ids, and credits', () => {
  const ids = outcomeIds(sampleMap);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of allCourses(sampleMap)) {
    assert.ok(c.credits > 0 && c.outcomes.length > 0, c.code);
    for (const x of c.outcomes) assert.ok(x.keywords.length > 0, x.id);
  }
});

test('a rubric is built from the course outcomes, versioned with the map, on the same four levels', () => {
  const r = rubricFor(sampleMap, 'BME-2105');
  assert.deepEqual(r.criteria.map((c) => c.id), courseOf(sampleMap, 'BME-2105')!.outcomes.map((x) => x.id));
  assert.ok(r.criteria.every((c) => c.min === 0 && c.max === LEVELS.length - 1));
  assert.match(r.version, /^sample-2026\.3\//);
  assert.throws(() => rubricFor(sampleMap, 'NOPE-1'), /not a course/);
  assert.equal(rubricForCourses(sampleMap, ['BME-2105', 'BME-3120']).criteria.length, 9);
});
