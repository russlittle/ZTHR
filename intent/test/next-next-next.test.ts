/**
 * Next, next, next: a person who takes every recommendation still gets a product worth building. Every example is
 * walked as it is written and as it would start in its product line, taking every default and every suggested
 * journey, and none may stop the person to type, or land below the floor.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultAnswer, nextNextNext } from '../src/defaults.ts';
import { draftHire, hireLines, withHire } from '../src/hire.ts';

const DIR = join(import.meta.dirname, '..', 'examples');
const ORDER = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F'];
const atLeast = (g: string, floor: string) => ORDER.indexOf(g) >= 0 && ORDER.indexOf(g) <= ORDER.indexOf(floor);
const examples = readdirSync(DIR).filter((x) => !x.endsWith('.json'));
/** The research brief an example carries, as a workspace carries research.json. */
const researchOf = (slug: string) => (existsSync(join(DIR, slug, 'research.json')) ? { research: JSON.parse(readFileSync(join(DIR, slug, 'research.json'), 'utf8')) as unknown } : {});

for (const slug of examples) {
  const words = readFileSync(join(DIR, slug, 'intent.md'), 'utf8');
  const raw = JSON.parse(readFileSync(join(DIR, slug, 'sample-readings.json'), 'utf8'));
  const readings = Array.isArray(raw) ? raw : [raw];
  const line = JSON.parse(readFileSync(join(DIR, slug, 'meta.json'), 'utf8')).line as { serves: string; end: string };
  for (const [how, text] of [
    ['as written', words],
    ['started in its line', withHire(words, hireLines(draftHire(line.serves, line.end)))],
  ] as const)
    test(`next, next, next on ${slug}, ${how}: no stops, the review at A- or better, and every person at B or better`, () => {
      const w = nextNextNext({ files: [{ path: 'intent.md', text }], readings, ...researchOf(slug) });
      assert.deepEqual(w.stops.map((q) => q.text), [], 'every question offers a default to take');
      assert.deepEqual(w.prepared.questions.filter((q) => !w.answers[q.id]).map((q) => q.text), [], 'nothing is left open');
      assert.ok(atLeast(w.review.overall, 'A-'), `overall ${w.review.overall}`);
      for (const pr of w.review.people) assert.ok(atLeast(pr.grade, 'B'), `${pr.name}: ${pr.grade}`);
    });
}

test('planted: a question that offers nothing to take is a stop, never answered for the person', () => {
  assert.equal(defaultAnswer({ id: 'x', origin: 'missing', text: 'What is this for?', answer: { kind: 'text' }, protects: '', consequence: 'high' }), null);
  assert.equal(defaultAnswer({ id: 'y', origin: 'diff', text: 'Which?', answer: { kind: 'single', options: ['a', 'b'], other: true }, protects: '', consequence: 'high' }), null);
  const w = nextNextNext({ files: [{ path: 't.md', text: '# T\n\nIt should help people.\n' }] });
  assert.ok(w.stops.length > 0, 'rough words with no reading still stop the person, and say where');
});

test('the readings differ: the stricter tolerance and the fuller wording are recommended, and both readings are shown', () => {
  const r = (family: string, tol: string, problem: string) => ({ family, problem, why: '', outcomes: [], constraints: [], nonGoals: [], people: [], measures: [{ text: 'reminders arrive', tolerance: tol }] });
  const w = nextNextNext({ files: [{ path: 't.md', text: '# T\n\nReminders should arrive before the bill is due.\n' }], readings: [r('anthropic', 'nine times in ten', 'bills are missed'), r('google', 'every time', 'students miss bills and lose power')] as never });
  const strict = Object.entries(w.answers).find(([, g]) => g.pick === 'every time');
  assert.ok(strict, 'the stricter tolerance is the default');
  assert.ok(Object.values(w.answers).some((g) => g.pick === 'students miss bills and lose power'), 'the fuller problem is the default');
});

import { changesNothing, pedantic } from '../src/defaults.ts';

test('no example asks a pedantic question: every option of every question asked changes what is built', () => {
  for (const slug of examples) {
    const raw = JSON.parse(readFileSync(join(DIR, slug, 'sample-readings.json'), 'utf8'));
    const input = { files: [{ path: 'intent.md', text: readFileSync(join(DIR, slug, 'intent.md'), 'utf8') }], readings: Array.isArray(raw) ? raw : [raw], ...researchOf(slug) };
    assert.deepEqual(pedantic(input, nextNextNext(input)).map((q) => q.text), [], slug);
  }
});

test('planted: a question whose every answer builds the same thing is pedantic; one that changes anything is not', () => {
  assert.equal(changesNothing(['every time', 'nine times in ten'], () => 'same'), true);
  assert.equal(changesNothing(['every time', 'nine times in ten'], (o) => o), false);
  assert.equal(changesNothing(['only one'], () => 'same'), false, 'one option is a confirmation, not a choice');
});
