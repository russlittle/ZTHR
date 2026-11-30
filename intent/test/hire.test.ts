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

import { draftHire, hireLines, MAX_OPTIONS, recommendedHire, withHire } from '../src/hire.ts';
import { review } from '../src/review.ts';

const LINE = { serves: 'students seeking credit for prior learning', end: 'students start their program with the credit their learning has earned' };
const started = (hire = hireLines(draftHire(LINE.serves, LINE.end))) =>
  withHire(`# Credit help\n\n## The end in mind\n\n${LINE.end}\n\n## What it should do\n\n- \n`, hire);

test('the hire is drafted for the product: every answer comes with no more than five options, a recommendation and where it comes from', () => {
  const d = draftHire(LINE.serves, LINE.end);
  for (const q of [d.job, d.good]) {
    assert.ok(q.options.length >= 2 && q.options.length <= MAX_OPTIONS);
    assert.ok(q.recommended.length >= 1 && q.recommended.every((id) => q.options.some((o) => o.id === id)));
    assert.ok(q.options.every((o) => o.from.trim().length > 0), 'each draft says where it comes from');
  }
  assert.equal(d.year, LINE.end, "the end of the year is the line's end in mind");
  assert.match(d.job.options[0]!.text, /students seeking credit for prior learning/);
});

test('the default leads to success: a product started on the recommended hire has its job and measures, each measure held to a tolerance, and nothing asked', () => {
  const p = prepare({ files: [{ path: 'c.md', text: started() }] });
  const mine = p.statements.filter((s) => s.supplied.kind === 'person');
  assert.ok(mine.some((s) => s.slot === 'problem'), 'the job is stated');
  const measures = mine.filter((s) => s.slot === 'measures');
  assert.equal(measures.length, 3);
  assert.ok(measures.every((s) => s.tolerance), 'each recommended measure carries its tolerance');
  assert.ok(!p.questions.some((q) => q.id.startsWith('pair:tolerance')), 'no measure is left asking how close is close enough');
  assert.equal(p.model.end, LINE.end);
  const r = review(p);
  const product = r.panel.find((x) => x.id === 'product')!;
  for (const id of ['end', 'measured', 'tolerances', 'hire']) assert.ok(product.checks.find((c) => c.id === id)!.holds, `${id} holds on the defaults`);
});

test('planted: an answer left empty takes the recommended one, so a hire is never saved without a job or a measure', () => {
  const d = draftHire(LINE.serves, LINE.end);
  assert.deepEqual(hireLines(d, { job: [], good: [] }), hireLines(d, recommendedHire(d)));
  const own = hireLines(d, { job: [], good: [], own: { good: ['  a faculty member reviews each essay within ten days (nine times in ten)  '] } });
  assert.ok(own.includes('I would know it is doing a good job when: a faculty member reviews each essay within ten days (nine times in ten)'));
  assert.ok(own.some((l) => l.startsWith('The job I am hiring this for: help students')), 'the empty job still takes the recommendation');
});

test('the hire has one section: setting it again replaces it, and the end in mind is never said twice', () => {
  const once = started();
  const twice = withHire(once, hireLines(draftHire(LINE.serves, LINE.end), { job: ['fair'], good: ['explained'] }));
  assert.equal(twice.match(/^## The hire$/gm)?.length, 1);
  assert.match(twice, /make every decision traceable/);
  assert.doesNotMatch(twice, /help students seeking credit/);
  assert.doesNotMatch(twice, /At the end of the year it was a good hire if/, 'the end in mind section already says it');
  assert.match(twice, /## What it should do\n\n- \n/, 'the rest of the words are kept');
  const bare = withHire('# T\n', hireLines(draftHire('', '')));
  assert.match(bare, /help the people it serves do what they came to do/, 'with nothing said, the draft still stands');
});

test("every starter in the studio's words box is a label the intake knows: no model is needed for any of them", async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../studio/index.html', import.meta.url), 'utf8');
  const starters = [...html.matchAll(/data-starter="([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(starters.length >= 3);
  for (const s of starters) {
    const m = intake([{ path: 's.md', text: `# T\n\n${s} an answer\n` }]);
    assert.equal(m.labelled.length, 1, `"${s}" is read as a label`);
    assert.deepEqual(m.context, [], `"${s}" needs no reading`);
  }
  assert.ok(!starters.some((s) => /hiring|good hire/.test(s)), 'the hire is asked of the product line, not of each intent');
});
