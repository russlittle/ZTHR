import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffReadings } from '../src/diff.ts';
import type { Reading } from '../src/frame.ts';
import { prepare } from '../src/pipeline.ts';
import { shaped } from '../src/questions.ts';

const words = `# Bill help

Students lose power when a bill is missed. Remind them before the due date.
`;
const claude: Reading = {
  family: 'claude',
  problem: 'students lose power after a missed bill',
  why: 'students stay housed and in school',
  outcomes: ['no shut-off from a missed due date', 'students pay on time', 'staff see who is behind'],
  people: [{ name: 'student', side: 'primary' }],
  measures: [{ text: 'shut-offs avoided', tolerance: 'none in a term' }],
  constraints: ['never message during quiet hours'],
  nonGoals: [],
};

test('one reading: every question carries what the studio would answer, why, and which reading said it', () => {
  const p = prepare({ files: [{ path: 'i.md', text: words }], readings: [claude] });
  const problem = p.questions.find((q) => q.id === 'one:problem')!;
  assert.deepEqual(problem.suggest?.picks, [claude.problem]);
  assert.match(problem.suggest!.why, /claude’s reading says this/);
  const outcomes = p.questions.find((q) => q.id === 'one:outcomes')!;
  assert.equal(outcomes.answer?.kind, 'multi', 'several can be right, so it is pick-any, never one of');
  assert.deepEqual(outcomes.suggest?.picks, claude.outcomes, 'everything the reading listed is recommended, to untick what it got wrong');
  assert.deepEqual(outcomes.suggest?.from?.[claude.outcomes[1]!], ['claude']);
});

test('planted: a recommendation is never the person’s answer; only what they confirm settles a question', () => {
  const open = prepare({ files: [{ path: 'i.md', text: words }], readings: [claude] });
  const q = open.questions.find((x) => x.id === 'one:outcomes')!;
  assert.ok(q.suggest?.picks.length, 'there is a recommendation');
  assert.ok(!open.statements.some((s) => s.supplied.kind === 'person' && s.slot === 'outcome' && claude.outcomes.includes(s.text)), 'no recommended outcome is on the schematic as the person’s');
  const settled = prepare({ files: [{ path: 'i.md', text: words }], readings: [claude], answers: { 'one:outcomes': { picks: q.suggest!.picks } } });
  assert.ok(!settled.questions.some((x) => x.id === 'one:outcomes'), 'confirming it settles it');
  assert.equal(settled.statements.filter((s) => s.slot === 'outcome' && claude.outcomes.includes(s.text)).length, 3);
  const none = prepare({ files: [{ path: 'i.md', text: words }], readings: [claude], answers: { 'one:outcomes': { picks: [] } } });
  assert.ok(!none.questions.some((x) => x.id === 'one:outcomes'), 'none of these, said by the person, is an answer');
  assert.ok(!none.statements.some((s) => s.slot === 'outcome' && claude.outcomes.includes(s.text)), 'and nothing recommended goes on the schematic with it');
});

test('two readings that split: the fuller wording is recommended as an assumption, and each family’s answer is shown beside the other', () => {
  const deepseek: Reading = { ...claude, family: 'deepseek', problem: 'the college cannot see who is behind on bills', outcomes: ['no shut-off from a missed due date', 'bills are paid by the college'] };
  const r = diffReadings(claude, deepseek);
  const problem = r.questions.find((q) => q.slot === 'problem')!;
  assert.deepEqual(problem.suggest?.picks, [deepseek.problem], 'the fuller wording: more words that carry meaning');
  assert.equal(problem.suggest?.assumption, true, 'the recommendation is marked as the studio’s assumption');
  assert.match(problem.suggest!.why, /assumption/);
  const first = diffReadings({ ...claude, problem: 'students lose their power after one missed bill' }, deepseek).questions.find((q) => q.slot === 'problem')!;
  assert.deepEqual(first.suggest?.picks, ['students lose their power after one missed bill'], 'equally full: the first reading’s wording');
  assert.deepEqual(problem.suggest?.from, { [claude.problem]: ['claude'], [deepseek.problem]: ['deepseek'] });
  const outcomes = r.questions.find((q) => q.slot === 'outcome')!;
  assert.deepEqual(outcomes.suggest?.from?.['bills are paid by the college'], ['deepseek']);
  assert.deepEqual(outcomes.suggest?.from?.['students pay on time'], ['claude']);
});

test('a rule table’s recommended option becomes the recommendation, with why', () => {
  const [q] = shaped([{ id: 'pair:tolerance:x', origin: 'pairing', text: 'How close?', answer: { kind: 'single', options: ['every time', 'nine times in ten'], other: true, recommended: 'nine times in ten' }, protects: 'that it can pass or fail', consequence: 'medium' }]);
  assert.deepEqual(q!.suggest?.picks, ['nine times in ten']);
  assert.match(q!.suggest!.why, /usual target/);
});
