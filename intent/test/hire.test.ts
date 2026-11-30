import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intake } from '../src/intake/index.ts';
import { prepare } from '../src/pipeline.ts';

const HIRE = `# Bill help

The job I am hiring this for: keep students from losing power over a missed bill
I would know it is doing a good job when: no student on the program has a shut-off
At the end of the year it was a good hire if: more of these students finished the year housed and enrolled
- It is for: students on emergency aid
`;

test("the hiring questions (Christensen's jobs to be done) land in their slots, as the person's own words", () => {
  const m = intake([{ path: 'h.md', text: HIRE }]);
  assert.equal(m.end, 'more of these students finished the year housed and enrolled');
  assert.deepEqual(
    m.labelled.map((l) => [l.slot, l.text, l.origin.line]),
    [
      ['problem', 'keep students from losing power over a missed bill', 3],
      ['measures', 'no student on the program has a shut-off', 4],
      ['people', 'students on emergency aid', 6],
    ],
  );
  assert.deepEqual(m.context, [], 'a labelled line needs no reading');
});

test('labelled lines need no model: no reading is asked for, and every one is confirmed', () => {
  const p = prepare({ files: [{ path: 'h.md', text: HIRE }] });
  assert.deepEqual(p.unread, []);
  const mine = p.statements.filter((s) => s.supplied.kind === 'person');
  assert.ok(mine.every((s) => s.state === 'confirmed'));
  assert.ok(p.questions.some((q) => q.id.startsWith('pair:tolerance')), 'a measure without a tolerance still gets asked how close is close enough');
});

test('planted: a label with nothing after it is not a statement, and a label mid-sentence is not a label', () => {
  const m = intake([{ path: 'h.md', text: '# T\n\nThe job I am hiring this for:\nWe talked about why: it was late\n' }]);
  assert.deepEqual(m.labelled, []);
  assert.equal(m.context.length, 2);
});

test('many answers to one hiring question are many statements, each its own line, never joined into one', () => {
  const text = `# Bill help

The job I am hiring this for: keep students from losing power over a missed bill
The job I am hiring this for: get bills paid before the shut-off notice
I would know it is doing a good job when: no student on the program has a shut-off
I would know it is doing a good job when: staff spend less than an hour a week chasing bills
At the end of the year it was a good hire if: more of these students finished the year housed and enrolled
At the end of the year it was a good hire if: the college kept the program funded
It is for: students on emergency aid
It is for: financial aid staff
It is for: utility companies, as the other side
`;
  const m = intake([{ path: 'h.md', text }]);
  const of = (slot: string) => m.labelled.filter((l) => l.slot === slot).map((l) => l.text);
  assert.deepEqual(of('problem'), ['keep students from losing power over a missed bill', 'get bills paid before the shut-off notice']);
  assert.deepEqual(of('measures'), ['no student on the program has a shut-off', 'staff spend less than an hour a week chasing bills']);
  assert.deepEqual(of('people'), ['students on emergency aid', 'financial aid staff', 'utility companies, as the other side'], 'a comma inside one answer stays one answer');
  assert.equal(m.end, 'more of these students finished the year housed and enrolled', 'the first good-hire answer is the end');
  assert.deepEqual(of('outcome'), ['the college kept the program funded'], 'a further good-hire answer is an outcome of its own, not run on into the end');
  const p = prepare({ files: [{ path: 'h.md', text }] });
  const people = p.statements.filter((x) => x.slot === 'people' && x.supplied.kind === 'person');
  assert.equal(people.length, 3, 'each person named is a statement of its own on the schematic');
  assert.equal(p.statements.filter((x) => x.slot === 'measures' && x.supplied.kind === 'person').length, 2);
});
