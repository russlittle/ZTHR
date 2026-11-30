import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { type Answer, agreement, answerSchema, buildPrompt, canonical, check, creditOnly, disagreement, median, Panel, type PanelInput, type PanelOptions, PanelRefused, type Seat, type SeatRequest, sha256, squash } from './index.ts';

const input: PanelInput = {
  passages: [
    { n: 1, text: 'I ran the payroll office for six years.' },
    { n: 2, text: 'I can reconcile a general ledger and explain  accrual\naccounting to new staff.' },
    { n: 3, text: 'I designed the month-end close checklist.' },
  ],
  rubric: {
    id: 'acct-101',
    version: '2026.1',
    criteria: [
      { id: 'depth', min: 0, max: 4 },
      { id: 'breadth', min: 1, max: 5 },
    ],
  },
  targets: ['ACC-101.1', 'ACC-101.2'],
};

const good = (depth: number, breadth: number): Answer => ({
  claims: [
    { text: 'Reconciles a general ledger', kind: 'learning', passages: [2], quotes: [{ passage: 2, text: 'reconcile a general ledger' }], targets: ['ACC-101.1'] },
    { text: 'Ran payroll', kind: 'experience', passages: [1], targets: [] },
  ],
  scores: { depth, breadth },
});

const seat = (id: string, family: string, reply: (r: SeatRequest) => unknown): Seat => ({ id, model: `${id}-model`, version: 'v1', family, call: async (r) => reply(r) });

const options = (seats: readonly Seat[], o: Partial<PanelOptions> = {}): PanelOptions => {
  let t = 1000;
  return { seats, instructions: 'Score the learning.', kinds: ['learning', 'experience', 'both'], thresholds: { perCriterion: 1, overall: 2 }, now: () => t++, ...o };
};

const three = (a: (r: SeatRequest) => unknown, b: (r: SeatRequest) => unknown, c: (r: SeatRequest) => unknown) => [seat('a', 'Anthropic', a), seat('b', 'OpenAI', b), seat('c', 'Google', c)];

test('three seats that agree give an agreed result with the median per criterion and every answer recorded', async () => {
  const p = new Panel(options(three(() => JSON.stringify(good(2, 3)), () => good(3, 3), () => JSON.stringify(good(3, 4)))));
  const r = await p.run(input);
  assert.equal(r.status, 'agreed');
  assert.deepEqual(r.consensus, { depth: 3, breadth: 3 });
  assert.equal(r.rounds.length, 1);
  assert.equal(r.rounds[0]!.outcome, 'agreed');
  assert.equal(r.rounds[0]!.why, undefined);
  assert.deepEqual(r.rounds[0]!.agreement, { perCriterion: { depth: 1, breadth: 1 }, totals: [5, 6, 7], overall: 2 });
  assert.equal(r.answers.length, 3);
  const a = r.answers[0]!;
  assert.deepEqual(
    { round: a.round, seat: a.seat, model: a.model, version: a.version, family: a.family, rubricId: a.rubricId, rubricVersion: a.rubricVersion, at: a.at },
    { round: 1, seat: 'a', model: 'a-model', version: 'v1', family: 'Anthropic', rubricId: 'acct-101', rubricVersion: '2026.1', at: 1000 },
  );
  assert.deepEqual(a.answer, good(2, 3));
  assert.deepEqual(a.problems, []);
  assert.equal(a.raw, JSON.stringify(good(2, 3)), 'the reply is kept as received');
  assert.deepEqual(r.answers[1]!.raw, good(3, 3));
  assert.equal(a.promptHash, r.promptHash);
  assert.match(r.promptHash, /^[0-9a-f]{64}$/);
  assert.equal(r.rubricId, 'acct-101');
  assert.equal(r.rubricVersion, '2026.1');
});

test('every seat gets the same prompt, its hash, its own model and the round number', async () => {
  const seen: SeatRequest[] = [];
  const reply = (r: SeatRequest) => (seen.push(r), good(2, 3));
  const p = new Panel(options(three(reply, reply, reply)));
  const r = await p.run(input);
  assert.equal(seen.length, 3);
  assert.deepEqual(new Set(seen.map((s) => s.prompt)).size, 1);
  const prompt = seen[0]!.prompt;
  assert.equal(seen[0]!.promptHash, createHash('sha256').update(prompt).digest('hex'));
  assert.equal(r.promptHash, sha256(prompt));
  assert.deepEqual(seen.map((s) => [s.seat, s.model, s.version, s.round]), [['a', 'a-model', 'v1', 1], ['b', 'b-model', 'v1', 1], ['c', 'c-model', 'v1', 1]]);
  assert.equal(prompt, buildPrompt('Score the learning.', input, ['learning', 'experience', 'both'], answerSchema(['learning', 'experience', 'both'])));
  assert.ok(prompt.startsWith('Score the learning.\n\nINPUT\n{"kinds":["learning","experience","both"],"passages":[{"n":1,'));
  assert.ok(prompt.includes('\n\nREPLY WITH JSON ONLY, MATCHING THIS SCHEMA\n{"additionalProperties":false,'));
  const again = new Panel(options(three(reply, reply, reply)));
  assert.equal((await again.run({ ...input, passages: [...input.passages] })).promptHash, r.promptHash, 'the same input gives the same hash');
  assert.notEqual((await again.run({ ...input, rubric: { ...input.rubric, version: '2026.2' } })).promptHash, r.promptHash, 'a new rubric version gives a new hash');
});

test('a panel with fewer distinct families than required refuses to start, before calling anyone', () => {
  let called = 0;
  const reply = () => (called++, good(1, 1));
  assert.throws(() => new Panel(options([seat('a', 'OpenAI', reply), seat('b', 'openai ', reply), seat('c', 'Google', reply)])), (e: unknown) => {
    assert.ok(e instanceof PanelRefused);
    assert.equal(e.name, 'PanelRefused');
    assert.equal(e.message, 'the panel will not run: it has 2 distinct model families (google, openai), and needs 3');
    return true;
  });
  assert.throws(() => new Panel(options([seat('a', 'OpenAI', reply)], { minFamilies: 2 })), /it has 1 distinct model family \(openai\), and needs 2/);
  assert.throws(() => new Panel(options([seat('a', 'OpenAI', reply), seat('a', 'Google', reply), seat('c', 'Meta', reply)])), /two seats share an id/);
  assert.equal(called, 0);
  assert.ok(new Panel(options([seat('a', 'OpenAI', reply), seat('b', 'Google', reply)], { minFamilies: 2 })));
  assert.ok(new Panel(options(three(reply, reply, reply))));
});

test('a rubric with no criteria is refused', async () => {
  const p = new Panel(options(three(() => good(1, 1), () => good(1, 1), () => good(1, 1))));
  await assert.rejects(p.run({ ...input, rubric: { ...input.rubric, criteria: [] } }), /the panel will not run: the rubric has no criteria/);
});

test('disagreement beyond the threshold reruns the whole panel, and agreement on a rerun is accepted', async () => {
  const rounds: number[] = [];
  const p = new Panel(options(three((r) => (rounds.push(r.round), r.round === 1 ? good(0, 3) : good(3, 3)), () => good(3, 3), () => good(3, 3))));
  const r = await p.run(input);
  assert.equal(r.status, 'agreed');
  assert.deepEqual(rounds, [1, 2]);
  assert.equal(r.rounds.length, 2);
  assert.equal(r.rounds[0]!.outcome, 'disagreed');
  assert.equal(r.rounds[0]!.why, 'criterion depth is 3 apart, more than 1');
  assert.deepEqual(r.answers.map((a) => a.round), [2, 2, 2]);
});

test('still disagreeing after the reruns gives a split that keeps every seat answer of every round', async () => {
  const calls: number[] = [];
  const p = new Panel(options(three((r) => (calls.push(r.round), good(0, 1)), () => good(4, 1), () => good(2, 1)), { maxReruns: 1 }));
  const r = await p.run(input);
  assert.equal(r.status, 'split');
  assert.deepEqual(calls, [1, 2]);
  assert.equal(r.rounds.length, 2);
  assert.ok(r.rounds.every((x) => x.outcome === 'disagreed' && x.answers.length === 3));
  assert.deepEqual(r.answers.map((a) => a.answer?.scores['depth']), [0, 4, 2]);
  assert.equal(r.consensus, undefined);
  assert.equal(r.rubricVersion, '2026.1');
  assert.equal(r.rubricId, 'acct-101');
  assert.match(r.promptHash, /^[0-9a-f]{64}$/);
});

test('the default is two reruns, three rounds in all', async () => {
  let n = 0;
  const p = new Panel(options(three(() => (n++, good(0, 1)), () => good(4, 1), () => good(2, 1))));
  assert.equal((await p.run(input)).rounds.length, 3);
  assert.equal(n, 3);
  n = 0;
  const none = new Panel(options(three(() => (n++, good(0, 1)), () => good(4, 1), () => good(2, 1)), { maxReruns: 0 }));
  assert.equal((await none.run(input)).status, 'split');
  assert.equal(n, 1);
});

test('too few valid answers is incomplete, not split, and a failed transport is recorded, not thrown', async () => {
  const p = new Panel(options(three(() => good(2, 2), () => 'not json {', () => Promise.reject(new Error('timed out'))), { maxReruns: 0 }));
  const r = await p.run(input);
  assert.equal(r.status, 'incomplete');
  assert.equal(r.rounds[0]!.outcome, 'too-few-valid');
  assert.equal(r.rounds[0]!.why, 'valid answers came from 1 of the 3 families needed');
  assert.equal(r.rounds[0]!.agreement, undefined);
  assert.deepEqual(r.answers[1]!.problems, [{ path: '', code: 'not-json', message: 'the reply is not JSON' }]);
  assert.equal(r.answers[1]!.raw, 'not json {');
  assert.equal(r.answers[1]!.answer, undefined);
  assert.deepEqual(r.answers[2]!.problems, [{ path: '', code: 'transport', message: 'timed out' }]);
  assert.equal(r.answers[2]!.raw, undefined);
  assert.equal(r.answers[2]!.model, 'c-model');
  assert.equal(typeof r.answers[2]!.at, 'number');
  const s = new Panel(options(three(() => good(2, 2), () => good(2, 2), () => Promise.reject('plain')), { maxReruns: 0 }));
  assert.equal((await s.run(input)).answers[2]!.problems[0]!.message, 'plain');
});

test('two valid seats of the same family do not count as two families', async () => {
  const p = new Panel(options([seat('a', 'OpenAI', () => good(2, 2)), seat('a2', 'openai', () => good(2, 2)), seat('b', 'Google', () => good(2, 2)), seat('c', 'Meta', () => 'x')], { maxReruns: 0 }));
  const r = await p.run(input);
  assert.equal(r.status, 'incomplete');
  assert.equal(r.rounds[0]!.why, 'valid answers came from 2 of the 3 families needed');
  const ok = new Panel(options([seat('a', 'OpenAI', () => good(2, 2)), seat('b', 'Google', () => good(2, 2))], { minFamilies: 2, maxReruns: 0 }));
  assert.equal((await ok.run(input)).status, 'agreed');
});

test('an invalid answer is left out of the agreement measure', async () => {
  const p = new Panel(options([...three(() => good(2, 2), () => good(2, 2), () => good(2, 2)), seat('d', 'Meta', () => ({ ...good(0, 1), scores: { depth: 9, breadth: 1 } }))]));
  const r = await p.run(input);
  assert.equal(r.status, 'agreed');
  assert.deepEqual(r.rounds[0]!.agreement, { perCriterion: { depth: 0, breadth: 0 }, totals: [4, 4, 4], overall: 0 });
  assert.equal(r.answers[3]!.problems[0]!.code, 'score-out-of-range');
  assert.equal(r.answers[3]!.answer, undefined);
});

test('the reply must meet the schema exactly: unknown fields, wrong kinds and empty citations are refused', async () => {
  const run = async (reply: unknown, o: Partial<PanelOptions> = {}) => (await new Panel(options(three(() => reply, () => good(1, 1), () => good(1, 1)), { maxReruns: 0, ...o })).run(input)).answers[0]!;
  const extra = await run({ ...good(1, 1), note: 'hi' });
  assert.equal(extra.problems[0]!.code, 'schema');
  assert.equal(extra.answer, undefined);
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], kind: 'vibes' }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.code === 'schema' && p.path === 'claims[0].kind'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], passages: [] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].passages'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], passages: [1.5] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].passages[0]'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], text: '' }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].text'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], quotes: [{ passage: 2 }] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].quotes[0].text'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], quotes: [{ passage: 2, text: '' }] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].quotes[0].text'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], quotes: [{ passage: '2', text: 'x' }] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].quotes[0].passage'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], quotes: [{ passage: 2, text: 'reconcile', page: 1 }] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.code === 'schema'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], targets: [1] }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0].targets[0]'));
  assert.ok((await run({ claims: [{ ...good(1, 1).claims[0], extra: 1 }], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.code === 'schema'));
  for (const field of ['text', 'kind', 'passages', 'targets']) {
    const { [field as 'text']: _gone, ...rest } = good(1, 1).claims[0]!;
    assert.ok((await run({ claims: [rest], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.code === 'schema'), field);
  }
  assert.ok((await run({ claims: 'none', scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims'));
  assert.ok((await run({ claims: ['x'], scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.path === 'claims[0]'));
  assert.ok((await run({ claims: [], scores: { depth: '1', breadth: 1 } })).problems.some((p) => p.path === 'scores.depth'));
  assert.ok((await run({ claims: [], scores: [] })).problems.some((p) => p.path === 'scores'));
  assert.ok((await run({ scores: { depth: 1, breadth: 1 } })).problems.some((p) => p.code === 'schema'));
  assert.ok((await run({ claims: [] })).problems.some((p) => p.code === 'schema'));
  assert.ok((await run([good(1, 1)])).problems.some((p) => p.code === 'schema'));
  assert.deepEqual((await run({ claims: [], scores: { depth: 1, breadth: 1 } })).problems, [], 'an answer with no claims is valid');
});

test('a recommendation schema, when given, makes the field required and checks it', async () => {
  const recommendation = { type: 'object', additionalProperties: false, required: ['credits'], properties: { credits: { type: 'integer', minimum: 0 } } };
  const run = async (reply: unknown) => (await new Panel(options(three(() => reply, () => ({ ...good(1, 1), recommendation: { credits: 3 } }), () => ({ ...good(1, 1), recommendation: { credits: 3 } })), { maxReruns: 0, recommendation })).run(input)).answers[0]!;
  assert.deepEqual((await run({ ...good(1, 1), recommendation: { credits: 3 } })).problems, []);
  assert.ok((await run(good(1, 1))).problems.some((p) => p.code === 'schema'));
  assert.ok((await run({ ...good(1, 1), recommendation: { credits: -1 } })).problems.some((p) => p.path === 'recommendation.credits'));
  assert.ok((await new Panel(options(three(() => ({ ...good(1, 1), recommendation: 1 }), () => good(1, 1), () => good(1, 1)), { maxReruns: 0 })).run(input)).answers[0]!.problems.some((p) => p.code === 'schema'), 'without a schema the field is not allowed');
});

test('check: citations must exist, quotes must occur in a cited passage, targets must be allowed', () => {
  assert.deepEqual(check(good(1, 1), input), []);
  const claim = good(1, 1).claims[0]!;
  const a = (c: object): Answer => ({ claims: [{ ...claim, ...c }], scores: { depth: 1, breadth: 1 } });
  assert.deepEqual(check(a({ passages: [2, 9] }), input), [{ path: 'claims[0].passages', code: 'citation-missing', message: 'passage 9 does not exist' }]);
  assert.deepEqual(check(a({ quotes: [{ passage: 3, text: 'month-end close' }] }), input), [{ path: 'claims[0].quotes[0]', code: 'quote-uncited', message: 'the quote is from passage 3, which the claim does not cite' }]);
  assert.deepEqual(check(a({ quotes: [{ passage: 2, text: 'audited the books' }] }), input), [{ path: 'claims[0].quotes[0]', code: 'quote-not-found', message: 'the quoted words do not occur in passage 2' }]);
  assert.deepEqual(check(a({ quotes: [{ passage: 2, text: '   ' }] }), input).map((p) => p.code), ['quote-not-found'], 'a quote of only spaces is not a quote');
  assert.deepEqual(check(a({ quotes: [{ passage: 2, text: 'explain accrual accounting' }] }), input), [], 'whitespace differences do not matter');
  assert.deepEqual(check(a({ quotes: [{ passage: 2, text: ' explain\taccrual  accounting ' }] }), input), []);
  assert.deepEqual(check(a({ quotes: [{ passage: 2, text: 'Explain accrual accounting' }] }), input).map((p) => p.code), ['quote-not-found'], 'case matters');
  assert.deepEqual(check(a({ passages: [9], quotes: [{ passage: 9, text: 'anything' }] }), input).map((p) => p.code), ['citation-missing'], 'a quote from a passage that does not exist is reported once');
  assert.deepEqual(check(a({ quotes: undefined }), input), []);
  assert.deepEqual(check(a({ targets: ['ACC-101.2', 'ACC-999'] }), input), [{ path: 'claims[0].targets', code: 'target-unknown', message: 'ACC-999 is not one of the allowed targets' }]);
  const two: Answer = { claims: [claim, { ...claim, passages: [7], quotes: [] }], scores: { depth: 1, breadth: 1 } };
  assert.deepEqual(check(two, input).map((p) => p.path), ['claims[1].passages']);
  assert.deepEqual(check({ claims: [{ ...claim, quotes: [claim.quotes![0]!, { passage: 2, text: 'nope' }] }], scores: { depth: 1, breadth: 1 } }, input).map((p) => p.path), ['claims[0].quotes[1]']);
});

test('check: every criterion scored once, within its range, and nothing else scored', () => {
  const s = (scores: Record<string, number>) => check({ claims: [], scores }, input);
  assert.deepEqual(s({ depth: 0, breadth: 1 }), [], 'the lower ends');
  assert.deepEqual(s({ depth: 4, breadth: 5 }), [], 'the upper ends');
  assert.deepEqual(s({ depth: 5, breadth: 1 }), [{ path: 'scores.depth', code: 'score-out-of-range', message: '5 is outside 0 to 4' }]);
  assert.deepEqual(s({ depth: -1, breadth: 1 }), [{ path: 'scores.depth', code: 'score-out-of-range', message: '-1 is outside 0 to 4' }]);
  assert.deepEqual(s({ depth: 1, breadth: 0 }), [{ path: 'scores.breadth', code: 'score-out-of-range', message: '0 is outside 1 to 5' }]);
  assert.deepEqual(s({ depth: 1, breadth: 6 }), [{ path: 'scores.breadth', code: 'score-out-of-range', message: '6 is outside 1 to 5' }]);
  assert.deepEqual(s({ depth: 1 }), [{ path: 'scores.breadth', code: 'score-missing', message: 'criterion breadth is not scored' }]);
  assert.deepEqual(s({ depth: 1, breadth: 1, charm: 3 }), [{ path: 'scores.charm', code: 'score-unknown', message: 'charm is not a criterion of rubric acct-101' }]);
  const odd = { ...input, rubric: { ...input.rubric, criteria: [{ id: 'toString', min: 0, max: 1 }] } };
  assert.deepEqual(check({ claims: [], scores: {} }, odd).map((p) => p.code), ['score-missing'], 'a criterion named like an object property is still required');
});

test('creditOnly refuses experience credited toward a target, and the panel applies rules', async () => {
  const rule = creditOnly(['experience']);
  assert.deepEqual(rule(good(1, 1), input), []);
  const bad: Answer = { claims: [good(1, 1).claims[0]!, { text: 'Ran payroll', kind: 'experience', passages: [1], targets: ['ACC-101.1', 'ACC-101.2'] }], scores: { depth: 1, breadth: 1 } };
  assert.deepEqual(rule(bad, input), [{ path: 'claims[1].targets', code: 'not-creditable', message: 'a claim of kind experience is credited toward ACC-101.1, ACC-101.2' }]);
  assert.deepEqual(creditOnly([])(bad, input), []);
  const p = new Panel(options(three(() => bad, () => good(1, 1), () => good(1, 1)), { rules: [rule], maxReruns: 0 }));
  const r = await p.run(input);
  assert.equal(r.status, 'incomplete');
  assert.deepEqual(r.answers[0]!.problems.map((x) => x.code), ['not-creditable']);
  const both = new Panel(options(three(() => ({ ...bad, scores: { depth: 1, breadth: 9 } }), () => good(1, 1), () => good(1, 1)), { rules: [rule, () => [{ path: '', code: 'house', message: 'house rule' }]], maxReruns: 0 }));
  assert.deepEqual((await both.run(input)).answers[0]!.problems.map((x) => x.code), ['score-out-of-range', 'not-creditable', 'house'], 'checks first, then rules in order');
});

test('agreement and disagreement: spreads per criterion and of the totals, against per-criterion and overall limits', () => {
  const g = agreement([good(1, 2), good(3, 2), good(2, 5)], input.rubric);
  assert.deepEqual(g, { perCriterion: { depth: 2, breadth: 3 }, totals: [3, 5, 7], overall: 4 });
  assert.deepEqual(agreement([good(1, 2)], input.rubric), { perCriterion: { depth: 0, breadth: 0 }, totals: [3], overall: 0 });
  assert.equal(disagreement(g, {}), null, 'no limits, no disagreement');
  assert.equal(disagreement(g, { perCriterion: 3, overall: 4 }), null, 'at the limit is within it');
  assert.equal(disagreement(g, { perCriterion: 2 }), 'criterion breadth is 3 apart, more than 2');
  assert.equal(disagreement(g, { perCriterion: { depth: 1 } }), 'criterion depth is 2 apart, more than 1');
  assert.equal(disagreement(g, { perCriterion: { breadth: 3 } }), null, 'criteria not listed are not limited');
  assert.equal(disagreement(g, { overall: 3 }), 'the totals are 4 apart, more than 3');
  assert.equal(disagreement(g, { perCriterion: 1, overall: 0 }), 'criterion depth is 2 apart, more than 1', 'criteria are reported before the total');
});

test('the overall limit alone can send the panel to a rerun', async () => {
  const p = new Panel(options(three(() => good(1, 1), () => good(2, 2), () => good(1, 2)), { thresholds: { perCriterion: 1, overall: 1 }, maxReruns: 0 }));
  const r = await p.run(input);
  assert.equal(r.status, 'split');
  assert.equal(r.rounds[0]!.why, 'the totals are 2 apart, more than 1');
});

test('median, canonical, squash and the schema', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([5]), 5);
  assert.equal(median([2, 10]), 6);
  const xs = [3, 1, 2];
  median(xs);
  assert.deepEqual(xs, [3, 1, 2], 'the input is not reordered');
  assert.equal(median([10, 9, 1]), 9, 'numbers are sorted as numbers');
  assert.equal(canonical({ b: [1, { d: null, c: 'x' }], a: true }), '{"a":true,"b":[1,{"c":"x","d":null}]}');
  assert.equal(canonical([]), '[]');
  assert.equal(canonical({}), '{}');
  assert.equal(canonical(null), 'null');
  assert.equal(squash('  a \n\t b  '), 'a b');
  assert.deepEqual((answerSchema(['learning']) as { required: string[] }).required, ['claims', 'scores']);
  assert.deepEqual((answerSchema(['learning'], true) as { required: string[] }).required, ['claims', 'scores', 'recommendation']);
  assert.equal('recommendation' in (answerSchema(['learning']) as { properties: object }).properties, false);
});

test('times come from the clock passed in, one reading per answer', async () => {
  let t = 0;
  const p = new Panel(options(three(() => good(1, 1), () => good(1, 1), () => good(1, 1)), { now: () => (t += 10) }));
  const r = await p.run(input);
  assert.deepEqual(r.answers.map((a) => a.at), [10, 20, 30]);
});
