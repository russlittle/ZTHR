/**
 * Next, next, next: a person who takes every recommendation still gets a product worth building. Every example is
 * walked as it is written and as it would start in its product line, taking every default and every suggested
 * journey, and none may stop the person to type, or land below the floor.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { defaultAnswer, nextNextNext } from '../src/defaults.ts';
import { draftHire, hireLines, withHire } from '../src/hire.ts';

const DIR = join(import.meta.dirname, '..', 'examples');
const ORDER = ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D', 'F'];
const atLeast = (g: string, floor: string) => ORDER.indexOf(g) >= 0 && ORDER.indexOf(g) <= ORDER.indexOf(floor);
const examples = readdirSync(DIR).filter((x) => !x.endsWith('.json'));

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
      const w = nextNextNext({ files: [{ path: 'intent.md', text }], readings });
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
    const input = { files: [{ path: 'intent.md', text: readFileSync(join(DIR, slug, 'intent.md'), 'utf8') }], readings: Array.isArray(raw) ? raw : [raw] };
    assert.deepEqual(pedantic(input, nextNextNext(input)).map((q) => q.text), [], slug);
  }
});

test('planted: a question whose every answer builds the same thing is pedantic; one that changes anything is not', () => {
  assert.equal(changesNothing(['every time', 'nine times in ten'], () => 'same'), true);
  assert.equal(changesNothing(['every time', 'nine times in ten'], (o) => o), false);
  assert.equal(changesNothing(['only one'], () => 'same'), false, 'one option is a confirmation, not a choice');
});

import { holderSigns, splitFault, splitFaults } from '../src/defaults.ts';
import { prepare } from '../src/pipeline.ts';
import { release } from '../src/release.ts';

/**
 * Where the intent's words support two readings, the studio recommends the stricter tolerance and the fuller wording,
 * labels the recommendation as its assumption (intent Pattern 19), and the holder confirms or rejects it when signing
 * (intent Pattern 16). Nothing is decided silently.
 */
const reading = (family: string, tol: string, problem: string) => ({ family, problem, why: '', outcomes: [], constraints: [], nonGoals: [], people: [], measures: [{ text: 'reminders arrive', tolerance: tol }] });
const splitInput = { files: [{ path: 't.md', text: '# T\n\nReminders should arrive before the bill is due.\n' }], readings: [reading('anthropic', 'nine times in ten', 'bills are missed'), reading('google', 'every time', 'students miss bills and lose power')] as never };
const splits = () => prepare(splitInput).questions.filter((q) => q.origin === 'diff' && q.choices?.length === 2);
const tolQ = () => splits().find((q) => q.tolerates !== undefined)!;
const problemQ = () => splits().find((q) => q.slot === 'problem')!;

test('the readings split: each recommendation is labelled an assumption, and taking it leaves the studio’s assumption on the schematic, never the person’s word', () => {
  assert.equal(splits().length, 2);
  for (const q of splits()) assert.equal(q.suggest?.assumption, true, q.text);
  assert.deepEqual(tolQ().suggest?.picks, ['every time']);
  assert.deepEqual(problemQ().suggest?.picks, ['students miss bills and lose power']);
  const w = nextNextNext(splitInput);
  for (const q of splits()) assert.equal(w.answers[q.id]?.assumed, true, `${q.id} is taken as an assumption`);
  const taken = w.prepared.statements.filter((s) => s.text === 'students miss bills and lose power' || s.tolerance === 'every time');
  assert.equal(taken.length, 2);
  for (const s of taken) {
    assert.equal(s.state, 'assumed', s.text);
    assert.notEqual(s.supplied.kind, 'person', s.text);
  }
  assert.deepEqual(splitFaults(splitInput, w), []);
  const waiting = release(w.prepared, { revision: 1 }).problems.filter((x) => /the holder confirms or rejects it when signing/.test(x));
  assert.equal(waiting.length, 2, 'the release is not ready while an assumption waits for the holder');
});

test('planted: a split recommendation that is not labelled as an assumption is a fault', () => {
  const q = problemQ();
  const unlabelled = { ...q, suggest: { picks: q.suggest!.picks, why: q.suggest!.why, ...(q.suggest!.from ? { from: q.suggest!.from } : {}) } };
  assert.deepEqual(splitFault(unlabelled, undefined, []), ['not labelled an assumption']);
  assert.deepEqual(splitFault({ ...q, suggest: { ...q.suggest!, picks: [] } }, undefined, []), ['nothing recommended']);
  assert.deepEqual(splitFault(q, undefined, []), [], 'the real question is clean');
});

test('planted: a looser reading recommended is a fault, for a tolerance and for wording', () => {
  const t = tolQ();
  assert.deepEqual(splitFault({ ...t, suggest: { ...t.suggest!, picks: ['nine times in ten'] } }, undefined, []), ['the looser tolerance recommended']);
  const p = problemQ();
  assert.deepEqual(splitFault({ ...p, suggest: { ...p.suggest!, picks: ['bills are missed'] } }, undefined, []), ['the thinner wording recommended']);
  assert.deepEqual(splitFault(t, undefined, []), []);
});

test('planted: a recommendation applied without the holder is a fault', () => {
  const w = nextNextNext(splitInput);
  const t = tolQ();
  // The walk took the recommendation, but as though the person had chosen it.
  const silent = { ...w.answers, [t.id]: { pick: 'every time' } };
  const p = prepare({ ...splitInput, answers: silent });
  assert.deepEqual(splitFault(t, silent[t.id], p.statements), ['applied without the holder']);
  // Labelled on the answer, but put on the schematic as the person's own statement.
  assert.deepEqual(splitFault(t, { pick: 'every time', assumed: true }, p.statements), ['applied without the holder']);
  assert.deepEqual(splitFault(t, w.answers[t.id], w.prepared.statements), [], 'the real walk leaves it for the holder');
});

test('the holder confirms or rejects each assumption when signing; an undecided one blocks the signature', () => {
  const w = nextNextNext(splitInput);
  const [a, b] = splits().map((q) => q.id) as [string, string];
  assert.throws(() => holderSigns(w.answers, { [a]: 'confirm' }), new RegExp(b));
  const signed = holderSigns(w.answers, { [a]: 'confirm', [b]: 'reject' });
  assert.equal(signed[a]?.assumed, undefined, 'confirmed: the holder’s own answer');
  assert.equal(signed[a]?.pick, w.answers[a]?.pick);
  assert.equal(signed[b], undefined, 'rejected: the question is open again');
  const p = prepare({ ...splitInput, answers: signed });
  const mine = p.statements.filter((s) => s.id.startsWith(`A:${a}:`));
  assert.ok(mine.length > 0);
  for (const s of mine) {
    assert.equal(s.state, 'confirmed');
    assert.equal(s.supplied.kind, 'person');
  }
  assert.ok(p.questions.some((q) => q.id === b), 'the rejected one is asked again');
  assert.equal(release(p, { revision: 1 }).problems.filter((x) => /the holder confirms or rejects it when signing/.test(x)).length, 0);
});

test('no example decides a split silently: every split taken is labelled, stricter or fuller, and left for the holder', () => {
  for (const slug of examples) {
    const raw = JSON.parse(readFileSync(join(DIR, slug, 'sample-readings.json'), 'utf8'));
    const input = { files: [{ path: 'intent.md', text: readFileSync(join(DIR, slug, 'intent.md'), 'utf8') }], readings: Array.isArray(raw) ? raw : [raw] };
    assert.deepEqual(splitFaults(input, nextNextNext(input)), [], slug);
  }
});
