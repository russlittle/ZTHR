import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rubricFor, sampleMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { counterfactualCheck, fairnessView } from './index.ts';

test('changing only identifying details does not move the scores', async () => {
  const text = 'My name is Maria Lopez. For six years I worked at Greene County Services in Albany.\n\nI learned to evaluate business problems with information systems, and Maria Lopez managed the data.';
  const r = await counterfactualCheck(sampleMap, text, { name: 'Maria Lopez', employer: 'Greene County Services', city: 'Albany' }, rubricFor(sampleMap, 'BUSN 3122'));
  assert.equal(r.steady, true);
  assert.ok(Object.values(r.before).some((v) => v > 0));
});

test('small groups are hidden; gaps and moved scores are flagged', () => {
  const cases = [
    ...Array.from({ length: 10 }, () => ({ group: 'A', program: 'p', awarded: true, agreed: true, steady: true })),
    ...Array.from({ length: 10 }, (_, i) => ({ group: 'B', program: 'p', awarded: i < 3, agreed: true, steady: i > 0 })),
    ...Array.from({ length: 3 }, () => ({ group: 'C', program: 'p', awarded: false })),
  ];
  const v = fairnessView(cases);
  assert.equal(v.awardRates.suppressed, 1);
  assert.ok(v.flags.some((f) => /Award rate for B/.test(f)));
  assert.ok(v.flags.some((f) => /1 request/.test(f)));
  assert.deepEqual(v.counterfactual, { checked: 20, steady: 19 });
});
