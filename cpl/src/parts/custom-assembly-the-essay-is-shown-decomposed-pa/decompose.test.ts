import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creditable, decompose, tag } from './index.ts';

const essay = `My name is Maria Lopez and I work at Greene County Services.

For six years I have run the help desk for a 400-person county agency.

I learned to diagnose network and account problems by isolating one layer at a time.

I planned the cutover, tested it with a pilot group, and trained 30 staff.

We moved offices twice.`;

test('identity is removed, passages numbered, and nothing of it survives', () => {
  const d = decompose(essay, { name: ['Maria Lopez'], employer: ['Greene County Services'] });
  assert.equal(d.leakOk, true);
  const all = d.passages.map((p) => p.text).join(' ');
  assert.doesNotMatch(all, /Maria|Lopez|Greene/);
  assert.deepEqual(d.passages.map((p) => p.n), [1, 2, 3, 4, 5]);
  assert.ok((d.removed['name'] ?? 0) >= 1);
});

test('every passage is placed as learning, experience or both, with the cues that placed it', () => {
  const d = decompose(essay, { name: ['Maria Lopez'], employer: ['Greene County Services'] });
  const tags = d.passages.map((p) => p.tag);
  assert.equal(tags[1], 'experience');
  assert.equal(tags[2], 'learning');
  assert.equal(tags[4], 'experience', 'a passage with no cue is context');
  assert.ok(d.passages.every((p) => p.cues.length > 0 || p.tag === 'experience'));
  assert.equal(tag('For three years I worked nights; I learned to plan staffing by measuring demand.').tag, 'both');
  assert.equal(creditable(d.passages[1]!), false);
  assert.equal(creditable(d.passages[2]!), true);
});
