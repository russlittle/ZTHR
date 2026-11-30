import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { nextNextNext } from '../src/defaults.ts';
import { edges, keep } from '../src/loop.ts';

const DIR = join(import.meta.dirname, '..', 'examples');
const walk = (slug: string, extra = '') => {
  const raw = JSON.parse(readFileSync(join(DIR, slug, 'sample-readings.json'), 'utf8'));
  const w = nextNextNext({ files: [{ path: 'intent.md', text: readFileSync(join(DIR, slug, 'intent.md'), 'utf8').replace(/\n/, `\n${extra}`) }], readings: Array.isArray(raw) ? raw : [raw] });
  return { p: w.prepared, r: w.review };
};

test('the friction edges are the sharp ones: one per pair, scored by how much of the protecting rule the other side touches, never between generic names', () => {
  const clinic = walk('clinic-appointment-reminders');
  const e = edges(clinic.p, clinic.r);
  assert.deepEqual(e.map((x) => x.kind), ['reach']);
  assert.deepEqual([...e[0]!.sides].sort(), ['Care coordination staff, in the care team', 'patients']);
  assert.ok(e[0]!.balloons.length >= 2, 'the edge names the balloons on each side');
  assert.ok(e.every((x) => !x.sides.some((s) => /^staff\b/.test(s))), '"staff who see this" names no one in particular');
  const pantry = walk('food-pantry-volunteers');
  assert.deepEqual(edges(pantry.p, pantry.r), [], 'two words in common with a long rule is a brush, not an edge');
});

test('planted: a name is known by the word that names it, never by an article', async () => {
  const { nameHead } = await import('../src/names.ts');
  assert.equal(nameHead('the outside service and its owner'), 'outside');
  assert.equal(nameHead('Faculty mentors'), 'faculty');
  assert.equal(nameHead('libraries'), 'library');
  assert.equal(nameHead('the'), '');
});

test('a part no journey walks is an edge: is it needed at all?', () => {
  const { p, r } = walk('garden-tool-swap');
  assert.ok(edges(p, r).some((x) => x.kind === 'unneeded'));
});

test('the gauge keeps a change only when no one is worse off and someone is raised or something removed; a change it cannot see is not kept', () => {
  const plain = walk('food-pantry-volunteers');
  assert.equal(keep(plain, plain).keep, false, 'a change the gauge cannot see is not kept');
  const raised = { ...plain, r: { ...plain.r, people: plain.r.people.map((x, i) => (i === 0 ? { ...x, grade: 'A' } : x)) } };
  const lower = { ...plain, r: { ...plain.r, people: plain.r.people.map((x, i) => (i === 0 ? { ...x, grade: 'B' } : x)) } };
  assert.match(keep(lower, raised).why, /better for/);
  assert.equal(keep(lower, raised).keep, true);
});

test('planted: a cut that takes away what a person comes to do is never kept, however much it saves', () => {
  const more = walk('food-pantry-volunteers', '\nIt works when: the coordinator sees a weekly chart of every shift, every volunteer and every hour\n');
  const plain = walk('food-pantry-volunteers');
  const v = keep(more, plain);
  assert.equal(v.keep, false);
  assert.match(v.why, /takes away what people come to do/);
});

test('planted: a change that leaves anyone worse off is never kept, whatever else it improves', () => {
  const good = walk('food-pantry-volunteers');
  const worse = { ...good, r: { ...good.r, people: good.r.people.map((x, i) => (i === 0 ? { ...x, grade: 'C' } : x)) } };
  const v = keep(good, worse);
  assert.equal(v.keep, false);
  assert.match(v.why, /worse for/);
});
