import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pipeline, Assigner, checkPipeline, scoreLead, CrmError, Duplicate, Refused, stageOf } from './index.ts';
import type { PipelineDef, ScoreRule, Scoring } from './index.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 10);
const def: PipelineDef = {
  name: 'sales',
  stages: [
    { id: 'new', name: 'New', probability: 0.1, rotAfterDays: 7 },
    { id: 'qualified', name: 'Qualified', probability: 0.3, rotAfterDays: 14 },
    { id: 'proposal', name: 'Proposal', probability: 0.6, requires: ['proposalUrl'], rotAfterDays: 14 },
    { id: 'negotiation', name: 'Negotiation', probability: 0.8, requires: ['proposalUrl', 'budget'] },
    { id: 'won', name: 'Won', probability: 1, kind: 'won' },
    { id: 'lost', name: 'Lost', probability: 0, kind: 'lost' },
  ],
};
const S = ['sales'];
const M = ['manager'];
function mk(): { p: Pipeline; clock: { t: number } } {
  const clock = { t: T0 };
  return { p: new Pipeline(def, { now: () => clock.t }), clock };
}
const deal = (p: Pipeline, amount = 100_00, close = '2026-02-15', owner = 'ana') => p.createDeal({ title: 'Acme', amount, currency: 'USD', owner, expectedClose: close });

test('a sound pipeline has no problems; bad ones are reported', () => {
  assert.deepEqual(checkPipeline(def), []);
  const bad = checkPipeline({ name: 'x', stages: [{ id: 'a', name: 'A', probability: 0.5 }, { id: 'b', name: 'B', probability: 0.2 }, { id: 'w', name: 'W', probability: 0.9, kind: 'won' }, { id: 'a', name: 'dup', probability: 2 }] });
  const t = bad.join('\n');
  for (const s of ['lower probability', 'probability 1', 'exactly one lost', 'share the id', 'probability is 0 to 1']) assert.match(t, new RegExp(s));
  assert.throws(() => new Pipeline({ name: 'x', stages: [] }), CrmError);
});

test('leads keep the name as written, normalise phone, and refuse a repeated email', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'Zoë  Okafor', callMe: 'Zo', email: ' Zoe@Example.COM ', phone: '(415) 555-0132', company: 'Acme' });
  assert.equal(l.name.full, 'Zoë Okafor');
  assert.equal(l.email, 'zoe@example.com');
  assert.equal(l.phone, '+14155550132');
  assert.throws(() => p.createLead({ name: 'Other', email: 'ZOE@example.com' }), (e: unknown) => e instanceof Duplicate && e.existing === l.id);
  assert.throws(() => p.createLead({ name: 'X', email: 'nope' }), CrmError);
  assert.throws(() => p.createLead({ name: 'X', phone: 'abc' }), CrmError);
  assert.throws(() => p.createLead({ name: '' }), CrmError);
});

const scoring: Scoring = {
  rules: [
    { field: 'emailDomain', cmp: 'in', value: ['gmail.com', 'yahoo.com'], points: -10, why: 'free email' },
    { field: 'company', cmp: 'present', points: 15, why: 'has company' },
    { field: 'employees', cmp: 'gte', value: 100, points: 30, why: '100+ employees' },
    { field: 'source', cmp: 'eq', value: 'referral', points: 25 },
    { field: 'title', cmp: 'contains', value: 'director', points: 20, why: 'senior' },
  ],
  perActivity: 5,
  activityCap: 15,
  halfLifeDays: 30,
};

test('scoring explains itself, caps activity points and clamps to 0..100', () => {
  const { p, clock } = mk();
  const l = p.createLead({ name: 'A', email: 'a@acme.com', company: 'Acme', source: 'Referral', attrs: { employees: 250, title: 'Director of Ops' } });
  for (let i = 0; i < 5; i++) p.touchLead(l.id);
  const r = scoreLead(l, scoring, clock.t);
  assert.deepEqual(r.parts.map((x) => x.points), [15, 30, 25, 20, 15]);
  assert.equal(r.score, 100);
  assert.equal(r.grade, 'A');
  const free = p.createLead({ name: 'B', email: 'b@gmail.com' });
  assert.equal(scoreLead(free, scoring, clock.t).score, 0);
});

test('points fade by half every half-life of silence', () => {
  const { p, clock } = mk();
  const l = p.createLead({ name: 'A', company: 'Acme', source: 'referral' });
  assert.equal(scoreLead(l, scoring, clock.t).score, 40);
  assert.equal(scoreLead(l, scoring, clock.t + 30 * DAY).score, 20);
  assert.equal(scoreLead(l, scoring, clock.t + 60 * DAY).score, 10);
  assert.equal(scoreLead(l, scoring, clock.t + 30 * DAY).grade, 'C');
});

const owners = [{ id: 'ana' }, { id: 'bo' }, { id: 'cy', capacity: 1 }, { id: 'dee', away: true }, { id: 'boss' }];

test('assignment: first matching rule, fixed owner, round robin skipping the away', () => {
  const { p } = mk();
  const a = new Assigner([{ when: [{ field: 'country', cmp: 'eq', value: 'DE' }], to: 'boss' }, { to: { pool: ['ana', 'dee', 'bo'], by: 'round-robin' } }], owners, 'boss');
  const mkLead = (n: string, country?: string) => p.createLead({ name: n, ...(country ? { country } : {}) });
  assert.deepEqual(a.assign(mkLead('1', 'DE')), { owner: 'boss', rule: 0 });
  assert.deepEqual(['2', '3', '4', '5'].map((n) => a.assign(mkLead(n)).owner), ['ana', 'bo', 'ana', 'bo']);
});

test('assignment: least loaded, capacity and fallback', () => {
  const { p } = mk();
  const a = new Assigner([{ to: { pool: ['ana', 'bo', 'cy'], by: 'least-loaded' } }], owners, 'boss');
  a.setLoad('ana', 3);
  a.setLoad('bo', 2);
  const l = () => p.createLead({ name: 'x' });
  assert.deepEqual([1, 2, 3, 4].map(() => a.assign(l()).owner), ['cy', 'bo', 'ana', 'bo']);
  const full = new Assigner([{ to: 'cy' }], [{ id: 'cy', capacity: 1 }], undefined);
  full.assign(l());
  assert.throws(() => full.assign(l()), CrmError);
  assert.throws(() => new Assigner([{ to: 'ghost' }], owners), CrmError);
  assert.throws(() => new Assigner([{ to: { pool: [], by: 'round-robin' } }], owners), CrmError);
});

test('convert a lead once, with an owner, carrying the lead link and touching activity', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', company: 'Acme' });
  assert.throws(() => p.convertLead(l.id, { amount: 5000, currency: 'USD' }), /owner/);
  p.assignLead(l.id, new Assigner([{ to: 'ana' }], owners));
  const d = p.convertLead(l.id, { amount: 5000, currency: 'USD', expectedClose: '2026-03-01' });
  assert.equal(d.title, 'Acme deal');
  assert.equal(d.leadId, l.id);
  assert.equal(p.lead(l.id).status, 'converted');
  assert.throws(() => p.convertLead(l.id, { amount: 1, currency: 'USD' }), /already converted/);
  p.addActivity(d.id, { kind: 'call', by: 'ana', summary: 'intro' });
  assert.equal(p.lead(l.id).activityCount, 1);
});

test('deal validation: whole cents, currency code, real dates', () => {
  const { p } = mk();
  assert.throws(() => p.createDeal({ title: 'x', amount: 10.5, currency: 'USD', owner: 'a' }), /whole number/);
  assert.throws(() => p.createDeal({ title: 'x', amount: -1, currency: 'USD', owner: 'a' }), CrmError);
  assert.throws(() => p.createDeal({ title: 'x', amount: 1, currency: 'usd', owner: 'a' }), /currency/);
  assert.throws(() => p.createDeal({ title: 'x', amount: 1, currency: 'USD', owner: 'a', expectedClose: '2026-02-30' }), /real date/);
  assert.throws(() => p.createDeal({ title: ' ', amount: 1, currency: 'USD', owner: 'a' }), CrmError);
});

test('stages move forward, back one, and are guarded by required fields', () => {
  const { p } = mk();
  const d = deal(p);
  p.move(d.id, 'qualified', 'ana', S);
  assert.throws(() => p.move(d.id, 'proposal', 'ana', S), /needs: proposalUrl/);
  p.setField(d.id, 'proposalUrl', 'https://example.invalid/p');
  p.move(d.id, 'proposal', 'ana', S);
  assert.throws(() => p.move(d.id, 'negotiation', 'ana', S), /needs: budget/);
  p.move(d.id, 'qualified', 'ana', S);
  assert.equal(stageOf(d), 'qualified');
  assert.throws(() => p.move(d.id, 'new', 'ana', ['intern']), Refused);
  assert.throws(() => p.move(d.id, 'nowhere', 'ana', S), CrmError);
  assert.ok(p.moves(d.id, S).some((m) => m.action === 'to:proposal' && m.ok));
});

test('winning needs an amount; losing needs a reason; reopening is for managers', () => {
  const { p, clock } = mk();
  const z = deal(p, 0);
  assert.throws(() => p.win(z.id, 'ana', S), /amount/);
  const d = deal(p);
  assert.throws(() => p.lose(d.id, 'ana', S, '  '), /why/);
  assert.equal(stageOf(d), 'new');
  clock.t += DAY;
  p.lose(d.id, 'ana', S, 'went with a competitor');
  assert.equal(d.lostReason, 'went with a competitor');
  assert.equal(d.closedAt, clock.t);
  assert.throws(() => p.reopen(d.id, 'ana', S), Refused);
  p.reopen(d.id, 'boss', M);
  assert.equal(stageOf(d), 'new');
  assert.equal(d.lostReason, undefined);
  assert.equal(d.closedAt, undefined);
  p.win(d.id, 'ana', S);
  assert.throws(() => p.update(d.id, { amount: 1 }), /closed/);
});

test('rotting: idle beyond the stage limit, reset by activity and by moving', () => {
  const { p, clock } = mk();
  const a = deal(p);
  const b = deal(p, 200_00, '2026-02-20', 'bo');
  clock.t += 8 * DAY;
  assert.deepEqual(p.rotting().map((r) => [r.deal, r.idleDays, r.limit]), [[a.id, 8, 7], [b.id, 8, 7]]);
  p.addActivity(a.id, { kind: 'call', by: 'ana', summary: 'checked in' });
  p.move(b.id, 'qualified', 'bo', S);
  assert.deepEqual(p.rotting(), []);
  clock.t += 15 * DAY;
  assert.equal(p.rotting().length, 2);
});

test('tasks: need a due time, show as overdue until done', () => {
  const { p, clock } = mk();
  const d = deal(p);
  assert.throws(() => p.addActivity(d.id, { kind: 'task', by: 'a', summary: 'send' }), /due/);
  assert.throws(() => p.addActivity(d.id, { kind: 'note', by: 'a', summary: ' ' }), CrmError);
  const t = p.addActivity(d.id, { kind: 'task', by: 'a', summary: 'send quote', dueAt: clock.t + DAY });
  assert.deepEqual(p.overdueTasks(), []);
  clock.t += 4 * DAY;
  assert.equal(p.overdueTasks()[0]!.lateByDays, 3);
  p.completeTask(d.id, t.id);
  assert.deepEqual(p.overdueTasks(), []);
  assert.throws(() => p.completeTask(d.id, 'nope'), CrmError);
});

test('forecast weights each open deal by its stage probability, rounded once per deal', () => {
  const { p } = mk();
  const a = deal(p, 100_01, '2026-02-10', 'ana');
  const b = deal(p, 50_00, '2026-02-20', 'bo');
  const c = deal(p, 20_00, '2026-03-05', 'ana');
  deal(p, 99_00, '2026-06-01', 'ana');
  p.move(b.id, 'qualified', 'bo', S);
  p.setField(c.id, 'proposalUrl', 'u');
  p.move(c.id, 'qualified', 'ana', S);
  p.move(c.id, 'proposal', 'ana', S);
  const f = p.forecast({ from: '2026-02-01', to: '2026-03-31' });
  assert.equal(f.open, 100_01 + 50_00 + 20_00);
  assert.equal(f.weighted, Math.round(100_01 * 0.1) + Math.round(50_00 * 0.3) + Math.round(20_00 * 0.6));
  assert.equal(f.byMonth['2026-02']!.weighted, Math.round(100_01 * 0.1) + Math.round(50_00 * 0.3));
  assert.equal(f.byOwner['ana']!.open, 100_01 + 20_00);
  assert.deepEqual(f.byStage['qualified'], { count: 1, open: 50_00, weighted: 15_00 });
  void a;
});

test('forecast: commit, best case, won in range, quota attainment, no close date', () => {
  const { p, clock } = mk();
  const w = deal(p, 40_00, '2026-02-01');
  p.win(w.id, 'ana', S);
  clock.t = Date.UTC(2026, 1, 5);
  const w2 = deal(p, 60_00, '2026-02-01');
  p.win(w2.id, 'ana', S);
  const hot = deal(p, 30_00, '2026-02-25');
  p.setField(hot.id, 'proposalUrl', 'u');
  p.setField(hot.id, 'budget', 1);
  p.move(hot.id, 'negotiation', 'ana', S);
  p.createDeal({ title: 'no date', amount: 5_00, currency: 'USD', owner: 'ana' });
  const f = p.forecast({ from: '2026-01-01', to: '2026-02-28', quota: 200_00 });
  assert.equal(f.won, 100_00);
  assert.equal(f.commit, 30_00);
  assert.equal(f.bestCase, 130_00);
  assert.equal(f.attainment, 0.5);
  assert.equal(f.noCloseDate, 1);
  assert.deepEqual([f.byMonth['2026-01']!.won, f.byMonth['2026-02']!.won], [40_00, 60_00]);
});

test('forecast refuses mixed currencies without a rate and converts with one; bad ranges refused', () => {
  const { p } = mk();
  deal(p, 100_00, '2026-02-10');
  p.createDeal({ title: 'eu', amount: 100_00, currency: 'EUR', owner: 'ana', expectedClose: '2026-02-11' });
  assert.throws(() => p.forecast({ from: '2026-02-01', to: '2026-02-28', currency: 'USD' }), /rate/);
  const f = p.forecast({ from: '2026-02-01', to: '2026-02-28', currency: 'USD', rates: { EUR: 1.1 } });
  assert.equal(f.open, 100_00 + 110_00);
  assert.throws(() => p.forecast({ from: '2026-03-01', to: '2026-02-01' }), CrmError);
});

// ---------------------------------------------------------------------------------------------------------------
// Pipeline definition

const st = (id: string, probability: number, kind?: 'open' | 'won' | 'lost') => ({ id, name: id.toUpperCase(), probability, ...(kind ? { kind } : {}) });
const W = st('w', 1, 'won');
const L = st('l', 0, 'lost');

test('checkPipeline reports each kind of problem in words', () => {
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), st('b', 0.5), W, L] }), [], 'equal probabilities do not fall');
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), W, L] }), [], 'one open stage is enough');
  assert.deepEqual(checkPipeline({ name: 'x', stages: [W, L] }), ['a pipeline needs at least one open stage']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), L] }), ['a pipeline has exactly one won stage']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), W] }), ['a pipeline has exactly one lost stage']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), W, st('l', 0.4, 'lost')] }), ['the lost stage has probability 0']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), st('w', 0.9, 'won'), L] }), ['the won stage has probability 1']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), st('b', 0.4), W, L] }), ['b has a lower probability than the stage before it']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), W, st('b', 0.6), L] }), ['won and lost come after the open stages']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [W, st('a', 0.5), L] }), ['won and lost come after the open stages']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', -0.5), W, L] }), ['a: probability is 0 to 1']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 1.5), W, L] }), ['a: probability is 0 to 1']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5), st('a', 0.5), W, L] }), ['two stages share the id a']);
});

test('stage ids are short lowercase words; the message shows at most the first 20 characters', () => {
  for (const bad of ['A', '1a', '_a', 'a b', 'a!', 'a'.repeat(32), '!a']) {
    const out = checkPipeline({ name: 'x', stages: [st(bad, 0.5), W, L] });
    assert.equal(out.length, 1, bad);
    assert.match(out[0]!, /^stage id ".*" is not allowed$/);
  }
  assert.equal(checkPipeline({ name: 'x', stages: [st('a'.repeat(40), 0.5), W, L] })[0], `stage id "${'a'.repeat(20)}" is not allowed`);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a'.repeat(31), 0.5), W, L] }), []);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a_b-9', 0.5), W, L] }), []);
});

test('a pipeline has a bounded number of stages, and a bad definition names its pipeline in the error', () => {
  const many = Array.from({ length: 60 }, (_, i) => st(`s${i}`, 0.5));
  assert.match(checkPipeline({ name: 'x', stages: [...many, W, L] }).join(), /at most 50 stages/);
  assert.throws(() => new Pipeline({ name: 'sales', stages: [W, L] }), /^CrmError: sales: a pipeline needs at least one open stage$|sales: a pipeline needs at least one open stage/);
  assert.throws(() => new Pipeline({ name: 'sales', stages: [st('a', 0.5), st('a', 0.5), st('b', 0.1), W, L] }), /sales: two stages share the id a; b has a lower probability/);
});

// ---------------------------------------------------------------------------------------------------------------
// Scoring rules

const holds = (l: ReturnType<Pipeline['createLead']>, r: ScoreRule, now = T0) => scoreLead(l, { rules: [r] }, now).parts.length === 1;

test('score rules read every lead field, and nothing inherited', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', email: 'a@Acme.com', phone: '(415) 555-0132', company: 'Acme', source: 'web', country: 'us', attrs: { employees: 50, vip: true, tier: 'Gold', blank: '', nothing: null as never } });
  const parts = scoreLead(l, { rules: [
    { field: 'email', cmp: 'eq', value: 'a@acme.com', points: 1 },
    { field: 'phone', cmp: 'eq', value: '+14155550132', points: 2 },
    { field: 'company', cmp: 'eq', value: 'acme', points: 4 },
    { field: 'source', cmp: 'eq', value: 'WEB', points: 8 },
    { field: 'country', cmp: 'eq', value: 'US', points: 16 },
    { field: 'emailDomain', cmp: 'eq', value: 'acme.com', points: 32 },
    { field: 'vip', cmp: 'eq', value: true, points: 64 },
    { field: 'tier', cmp: 'neq', value: 'silver', points: 128 },
  ] }, T0).parts.map((x) => x.points);
  assert.deepEqual(parts, [1, 2, 4, 8, 16, 32, 64, 128]);
  assert.equal(holds(l, { field: 'emailDomain', cmp: 'eq', value: 'a@acme.com', points: 1 }), false, 'the domain is after the @');
  for (const f of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(holds(l, { field: f, cmp: 'present', points: 1 }), false, f);
  const bare = p.createLead({ name: 'B' });
  for (const f of ['email', 'phone', 'company', 'source', 'country', 'emailDomain', 'nope']) assert.equal(holds(bare, { field: f, cmp: 'present', points: 1 }), false, f);
});

test('score comparisons: present, eq, neq, gte, lte, in, contains, with their edges', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', attrs: { n: 5, s: 'Hello World', blank: '', nothing: null as never, t: 'x' } });
  const h = (field: string, cmp: ScoreRule['cmp'], value?: ScoreRule['value']) => holds(l, { field, cmp, ...(value !== undefined ? { value } : {}), points: 1 });
  assert.deepEqual([h('n', 'present'), h('blank', 'present'), h('nothing', 'present'), h('missing', 'present')], [true, false, false, false]);
  assert.deepEqual([h('n', 'eq', 5), h('n', 'eq', '5'), h('n', 'eq', 6), h('s', 'eq', 'hello world'), h('s', 'eq', 'hello'), h('missing', 'eq', 'x'), h('nothing', 'eq', 'null'), h('blank', 'eq', '')], [true, true, false, true, false, false, false, true]);
  assert.deepEqual([h('n', 'neq', 6), h('n', 'neq', 5), h('s', 'neq', 'HELLO WORLD'), h('s', 'neq', 'other'), h('missing', 'neq', 'x'), h('nothing', 'neq', 'x'), h('n', 'neq', '5')], [true, false, false, true, false, false, false]);
  assert.deepEqual([h('n', 'gte', 5), h('n', 'gte', 6), h('n', 'gte', 4), h('s', 'gte', 1), h('n', 'gte', '1'), h('missing', 'gte', 1)], [true, false, true, false, false, false]);
  assert.deepEqual([h('n', 'lte', 5), h('n', 'lte', 4), h('n', 'lte', 6), h('s', 'lte', 1), h('n', 'lte', '9'), h('missing', 'lte', 1)], [true, false, true, false, false, false]);
  assert.deepEqual([h('s', 'in', ['hello world', 'b']), h('s', 'in', ['x', 'y']), h('s', 'in', 'hello world'), h('n', 'in', [5]), h('n', 'in', ['4', 6]), h('t', 'in', ['X'])], [true, false, false, true, false, true]);
  assert.deepEqual([h('s', 'contains', 'WORLD'), h('s', 'contains', 'xyz'), h('n', 'contains', '5'), h('s', 'contains', 5 as never), h('missing', 'contains', 'a')], [true, false, false, false, false]);
});

test('score parts say why; the default reason shows the field, comparison and value', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', company: 'Acme', attrs: { n: 5 } });
  const r = scoreLead(l, { rules: [{ field: 'company', cmp: 'present', points: 3 }, { field: 'n', cmp: 'gte', value: 5, points: 4 }, { field: 'n', cmp: 'in', value: [5, 6], points: 1, why: 'listed' }] }, T0);
  assert.deepEqual(r.parts, [{ why: 'company present', points: 3 }, { why: 'n gte 5', points: 4 }, { why: 'listed', points: 1 }]);
});

test('activity points: per activity, capped, none when there are none; decay and grades', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', attrs: { n: 1 } });
  assert.deepEqual(scoreLead(l, { rules: [], perActivity: 5 }, T0).parts, []);
  p.touchLead(l.id);
  p.touchLead(l.id);
  assert.deepEqual(scoreLead(l, { rules: [], perActivity: 5 }, T0).parts, [{ why: '2 activities', points: 10 }]);
  assert.deepEqual(scoreLead(l, { rules: [], perActivity: 5, activityCap: 7 }, T0).parts, [{ why: '2 activities', points: 7 }]);
  assert.equal(scoreLead(l, { rules: [], perActivity: 20 }, T0).score, 20, 'the default cap is 20');
  const at = (points: number, s: Partial<Scoring> = {}, now = T0) => scoreLead(l, { rules: [{ field: 'n', cmp: 'present', points }], ...s }, now);
  assert.deepEqual([at(70).grade, at(69).grade, at(40).grade, at(39).grade, at(15).grade, at(14).grade, at(0).grade], ['A', 'B', 'B', 'C', 'C', 'D', 'D']);
  assert.equal(at(100, { halfLifeDays: 30 }, T0 + 10 * DAY).decay, 0.794);
  assert.equal(at(100, { halfLifeDays: 0 }, T0 + 10 * DAY).decay, 1);
  assert.equal(at(100, { halfLifeDays: -5 }, T0 + 10 * DAY).decay, 1);
  assert.equal(at(100, { halfLifeDays: 30 }, T0 - 10 * DAY).decay, 1, 'no negative idleness');
  const custom = [{ grade: 'low', min: 0 }, { grade: 'high', min: 50 }, { grade: 'mid', min: 20 }];
  assert.deepEqual([60, 50, 49, 20, 5].map((n) => at(n, { grades: custom }).grade), ['high', 'high', 'mid', 'mid', 'low']);
  assert.equal(at(10, { grades: [{ grade: 'only', min: 50 }] }).grade, 'only', 'below every grade, the lowest one');
});

// ---------------------------------------------------------------------------------------------------------------
// Assignment

const pool = (ids: string[], by: 'round-robin' | 'least-loaded') => ({ pool: ids, by });
const own = (ids: string[], cap?: number) => ids.map((id) => ({ id, ...(cap ? { capacity: cap } : {}) }));

test('assigner: bad setups are refused in words', () => {
  assert.throws(() => new Assigner([{ to: pool([], 'round-robin') }], owners), /a pool has at least one owner/);
  assert.throws(() => new Assigner([{ to: 'ghost' }], owners), /ghost is not a known owner/);
  assert.throws(() => new Assigner([{ to: pool(['ana', 'spook'], 'round-robin') }], owners), /spook is not a known owner/);
  assert.throws(() => new Assigner([], owners, 'nobody'), /nobody is not a known owner/);
  assert.doesNotThrow(() => new Assigner([], owners, 'ana'));
});

test('assigner: rules need all conditions; a fixed owner is used while free; load is counted', () => {
  const { p } = mk();
  const a = new Assigner([{ when: [{ field: 'company', cmp: 'present' }, { field: 'country', cmp: 'eq', value: 'DE' }], to: 'boss' }, { when: [{ field: 'company', cmp: 'present' }], to: 'ana' }, { to: 'bo' }], owners);
  const mkL = (o: { company?: string; country?: string }) => p.createLead({ name: 'x', ...o });
  assert.deepEqual(a.assign(mkL({ company: 'C', country: 'DE' })), { owner: 'boss', rule: 0 });
  assert.deepEqual(a.assign(mkL({ company: 'C' })), { owner: 'ana', rule: 1 });
  assert.deepEqual(a.assign(mkL({ country: 'DE' })), { owner: 'bo', rule: 2 });
  assert.deepEqual([a.loadOf('boss'), a.loadOf('ana'), a.loadOf('bo'), a.loadOf('dee')], [1, 1, 1, 0]);
});

test('assigner: round robin follows its own cursor, least-loaded follows load then pool order', () => {
  const { p } = mk();
  const l = () => p.createLead({ name: 'x' });
  const rr = new Assigner([{ to: pool(['ana', 'bo', 'boss'], 'round-robin') }], owners);
  rr.setLoad('ana', 5);
  assert.deepEqual([1, 2, 3, 4].map(() => rr.assign(l()).owner), ['ana', 'bo', 'boss', 'ana'], 'round robin ignores load');
  const ll = new Assigner([{ to: pool(['bo', 'ana', 'boss'], 'least-loaded') }], owners);
  assert.deepEqual([1, 2, 3, 4].map(() => ll.assign(l()).owner), ['bo', 'ana', 'boss', 'bo'], 'ties go to the first in the pool');
  const three = own(['x', 'y', 'z'], 1);
  const cur = new Assigner([{ to: pool(['x', 'y', 'z'], 'round-robin') }], three);
  cur.setLoad('x', 1);
  cur.setLoad('z', 1);
  assert.equal(cur.assign(l()).owner, 'y', 'only y is free');
  for (const id of ['x', 'y', 'z']) cur.setLoad(id, 0);
  assert.equal(cur.assign(l()).owner, 'x', 'a pool with one free member does not move the cursor');
});

test('assigner: the fallback takes what no rule can place, and counts it; with none, it refuses', () => {
  const { p } = mk();
  const l = () => p.createLead({ name: 'x' });
  const a = new Assigner([{ to: 'cy' }], [{ id: 'cy', capacity: 1 }, { id: 'boss' }], 'boss');
  assert.deepEqual(a.assign(l()), { owner: 'cy', rule: 0 });
  assert.deepEqual(a.assign(l()), { owner: 'boss', rule: 'fallback' });
  assert.equal(a.loadOf('boss'), 1);
  assert.deepEqual(a.assign(l()), { owner: 'boss', rule: 'fallback' });
  assert.equal(a.loadOf('boss'), 2);
  const none = new Assigner([{ to: 'cy' }], [{ id: 'cy', capacity: 1 }]);
  none.assign(l());
  assert.throws(() => none.assign(l()), /no owner is free and there is no fallback/);
  const away = new Assigner([{ to: pool(['dee', 'ana'], 'least-loaded') }], owners);
  assert.equal(away.assign(l()).owner, 'ana');
});

// ---------------------------------------------------------------------------------------------------------------
// Leads

test('leads: defaults, ids, trimming, country case, and clear errors', () => {
  const clock = { t: T0 };
  const p = new Pipeline(def, { now: () => clock.t });
  const l = p.createLead({ name: 'Zoë Okafor', callMe: 'Zo', company: '  Acme  ', country: 'de', source: 'web' });
  assert.equal(l.id, 'lead-1');
  assert.deepEqual([l.company, l.country, l.source, l.status, l.createdAt, l.lastActivityAt, l.activityCount], ['Acme', 'DE', 'web', 'new', T0, T0, 0]);
  assert.equal(l.name.callMe, 'Zo');
  assert.equal(p.createLead({ name: 'B' }).name.callMe, undefined);
  assert.equal(p.createDeal({ title: 'd', amount: 1, currency: 'USD', owner: 'a' }).id, 'deal-3');
  assert.equal(p.addActivity('deal-3', { kind: 'note', by: 'a', summary: 's' }).id, 'activity-4');
  assert.equal(p.addActivity('deal-3', { kind: 'note', by: 'a', summary: 's' }).id, 'activity-5');
  assert.throws(() => p.lead('lead-99'), /no lead lead-99/);
  assert.throws(() => p.createLead({ name: 'X', email: 'a b@c.de' }), /does not look like an email address/);
  assert.throws(() => p.createLead({ name: 'X', email: 'a@b.cd e' }), /does not look like an email address/);
  assert.throws(() => p.createLead({ name: 'X', email: 'junk a@b.cd' }), /does not look like an email address/);
  assert.throws(() => p.createLead({ name: 'X', phone: 'abc' }), /^CrmError: phone: |phone: /);
  assert.throws(() => p.createLead({ name: 'X', email: 'z@example.com' }) && p.createLead({ name: 'Y', email: 'Z@example.com' }), /z@example.com is already a lead \(lead-/);
  p.createLead({ name: 'N1' });
  p.createLead({ name: 'N2' });
});

test('touching a lead moves new to working and never undoes a conversion', () => {
  const { p, clock } = mk();
  const l = p.createLead({ name: 'A', company: 'Acme' });
  clock.t += DAY;
  p.touchLead(l.id);
  assert.deepEqual([l.status, l.activityCount, l.lastActivityAt], ['working', 1, T0 + DAY]);
  p.touchLead(l.id);
  assert.equal(l.status, 'working');
  p.assignLead(l.id, new Assigner([{ to: 'ana' }], owners));
  const d = p.convertLead(l.id, { amount: 100, currency: 'USD', expectedClose: '2026-04-01' });
  assert.deepEqual([l.status, d.expectedClose, d.wf.data.expectedClose, d.owner], ['converted', '2026-04-01', '2026-04-01', 'ana']);
  p.addActivity(d.id, { kind: 'note', by: 'ana', summary: 'after' });
  assert.equal(l.status, 'converted');
  const q = p.createLead({ name: 'Q Person' });
  q.owner = 'ana';
  q.status = 'disqualified';
  assert.throws(() => p.convertLead(q.id, { amount: 1, currency: 'USD' }), /was disqualified/);
  const r = p.createLead({ name: 'R Person' });
  r.owner = 'ana';
  assert.equal(p.convertLead(r.id, { amount: 1, currency: 'USD' }).title, 'R Person deal');
  const noClose = p.createLead({ name: 'S Person' });
  noClose.owner = 'ana';
  assert.equal(Object.hasOwn(p.convertLead(noClose.id, { amount: 1, currency: 'USD' }), 'expectedClose'), false);
});

// ---------------------------------------------------------------------------------------------------------------
// Deals

test('deals: amount limits, currency shape, title, and what the workflow holds', () => {
  const { p } = mk();
  const mkD = (o: Partial<Parameters<Pipeline['createDeal']>[0]> = {}) => p.createDeal({ title: ' T ', amount: 1, currency: 'USD', owner: 'a', ...o });
  assert.equal(mkD().title, 'T');
  assert.equal(mkD({ amount: 0 }).amount, 0);
  assert.equal(mkD({ amount: 9_007_199_254_740 }).amount, 9_007_199_254_740);
  assert.throws(() => mkD({ amount: 9_007_199_254_741 }), /whole number/);
  assert.throws(() => mkD({ amount: 1e15 }), /whole number/);
  assert.throws(() => mkD({ amount: Infinity }), /whole number/);
  for (const c of ['USDX', 'XUSD', 'US', '']) assert.throws(() => mkD({ currency: c }), /three-letter code/, c);
  assert.throws(() => mkD({ title: '  ' }), /a deal has a title/);
  assert.throws(() => mkD({ title: 'x'.repeat(201) }), /at most 200 characters/);
  assert.equal(mkD({ title: 'x'.repeat(200) }).title.length, 200);
  for (const bad of ['x2026-02-10', '2026-02-10x', '2026-2-10', '2026-02-30', '2026-13-01', '2026-00-10']) assert.throws(() => mkD({ expectedClose: bad }), /real date/, bad);
  const d = mkD({ expectedClose: '2026-02-10', amount: 7 });
  assert.deepEqual(d.wf.data, { amount: 7, expectedClose: '2026-02-10' });
  assert.deepEqual(mkD().wf.data, { amount: 1 });
  assert.throws(() => p.deal('nope'), /no deal nope/);
});

test('setField: names are plain words, the money fields keep their own way, and nothing inherited counts as set', () => {
  const { p } = mk();
  const d = deal(p);
  for (const f of ['amount', 'expectedClose', 'lostReason']) assert.throws(() => p.setField(d.id, f, 5), new RegExp(`${f} has its own way to change`));
  for (const f of ['__proto__', 'constructor', 'prototype', '', '1a', 'a b', 'x'.repeat(65)]) assert.throws(() => p.setField(d.id, f, 'x'), CrmError, f);
  assert.equal(Object.getPrototypeOf(d.wf.data), Object.prototype);
  p.setField(d.id, 'budget', 0);
  assert.equal(d.wf.data['budget'], 0);
  const odd = new Pipeline({ name: 'x', stages: [{ id: 'a', name: 'A', probability: 0.1 }, { id: 'b', name: 'B', probability: 0.2, requires: ['toString', 'constructor'] }, W, L] }, { now: () => T0 });
  const e = odd.createDeal({ title: 't', amount: 1, currency: 'USD', owner: 'o' });
  assert.throws(() => odd.move(e.id, 'b', 'o', S), /B needs: toString, constructor/);
  assert.equal(stageOf(e), 'a');
});

test('required fields: empty text and null count as missing; every missing one is named', () => {
  const { p } = mk();
  const d = deal(p);
  p.move(d.id, 'qualified', 'ana', S);
  assert.throws(() => p.move(d.id, 'negotiation', 'ana', S), /^Refused: Negotiation needs: proposalUrl, budget$|Negotiation needs: proposalUrl, budget$/);
  p.setField(d.id, 'proposalUrl', '');
  p.setField(d.id, 'budget', 0);
  assert.throws(() => p.move(d.id, 'negotiation', 'ana', S), /needs: proposalUrl$/);
  d.wf.data['proposalUrl'] = null;
  assert.throws(() => p.move(d.id, 'negotiation', 'ana', S), /needs: proposalUrl$/);
  p.setField(d.id, 'proposalUrl', 'u');
  assert.equal(p.move(d.id, 'negotiation', 'ana', S).wf.state, 'negotiation');
});

test('moves: any later stage, one back, never itself or further back; managers may do all of it', () => {
  const { p, clock } = mk();
  const d = deal(p);
  p.setField(d.id, 'proposalUrl', 'u');
  p.setField(d.id, 'budget', 1);
  const acts = (roles: string[]) => p.moves(d.id, roles).map((m) => m.action);
  assert.deepEqual(acts(S), ['to:qualified', 'to:proposal', 'to:negotiation', 'win', 'lose']);
  assert.deepEqual(acts(M), ['to:qualified', 'to:proposal', 'to:negotiation', 'win', 'lose']);
  assert.equal(p.moves(d.id, ['intern']).every((m) => !m.ok), true);
  p.move(d.id, 'negotiation', 'boss', M);
  assert.deepEqual(acts(S), ['to:new'.replace('new', 'proposal'), 'win', 'lose']);
  assert.throws(() => p.move(d.id, 'qualified', 'ana', S), Refused);
  assert.throws(() => p.move(d.id, 'negotiation', 'ana', S), Refused);
  clock.t += DAY;
  p.move(d.id, 'proposal', 'boss', M);
  assert.equal(d.stageEnteredAt, clock.t);
  assert.equal(d.closedAt, undefined);
  assert.equal(p.move(d.id, 'qualified', 'boss', M).wf.state, 'qualified');
  assert.equal(p.lose(d.id, 'boss', M, 'gone').wf.state, 'lost');
  const e = deal(p);
  assert.equal(p.win(e.id, 'boss', M).wf.state, 'won');
  assert.throws(() => p.move(e.id, 'new', 'boss', M), Refused, 'a won deal does not move');
  assert.throws(() => p.move(e.id, 'lost', 'boss', M), Refused);
  assert.throws(() => p.win(d.id, 'boss', M), Refused, 'a lost deal is reopened, not won');
});

test('lose: the reason is kept trimmed; a refused loss leaves the earlier reason as it was', () => {
  const { p } = mk();
  const d = deal(p);
  p.lose(d.id, 'ana', S, '  too dear  ');
  assert.equal(d.lostReason, 'too dear');
  assert.throws(() => p.lose(d.id, 'ana', S, 'second try'), Refused);
  assert.equal(d.lostReason, 'too dear');
  assert.equal(d.wf.data.lostReason, 'too dear');
  const e = deal(p);
  assert.throws(() => p.lose(e.id, 'ana', ['intern'], 'x'), Refused);
  assert.equal(Object.hasOwn(e.wf.data, 'lostReason'), false);
  assert.throws(() => p.move(e.id, 'nowhere', 'a', S), /no stage nowhere/);
});

test('update: open deals only; amount, date, title and owner each checked; the workflow sees the new amount', () => {
  const { p } = mk();
  const d = deal(p, 0);
  p.update(d.id, { amount: 0 });
  assert.throws(() => p.update(d.id, { amount: -1 }), /whole number of minor units, 0 or more/);
  assert.throws(() => p.update(d.id, { amount: 1.5 }), /whole number/);
  assert.throws(() => p.update(d.id, { amount: 9_007_199_254_741 }), /whole number/);
  assert.equal(d.amount, 0);
  p.update(d.id, { amount: 250, expectedClose: '2026-05-05', title: '  New  ', owner: 'bo' });
  assert.deepEqual([d.amount, d.wf.data.amount, d.expectedClose, d.wf.data.expectedClose, d.title, d.owner], [250, 250, '2026-05-05', '2026-05-05', 'New', 'bo']);
  assert.throws(() => p.update(d.id, { expectedClose: '2026-13-01' }), /real date/);
  assert.equal(d.expectedClose, '2026-05-05');
  p.update(d.id, { title: '   ' });
  assert.equal(d.title, 'New');
  assert.throws(() => p.update(d.id, { title: 'x'.repeat(201) }), /at most 200/);
  p.update(d.id, {});
  assert.deepEqual([d.amount, d.title, d.owner], [250, 'New', 'bo']);
  p.win(d.id, 'ana', S);
  assert.throws(() => p.update(d.id, { title: 'x' }), /closed deal cannot be changed/);
  const e = deal(p);
  p.lose(e.id, 'ana', S, 'no');
  assert.throws(() => p.update(e.id, { title: 'x' }), /closed deal cannot be changed/);
  const z = deal(p, 0);
  assert.throws(() => p.win(z.id, 'ana', S), /a won deal has an amount/);
  p.update(z.id, { amount: 5 });
  assert.equal(p.win(z.id, 'ana', S).wf.state, 'won');
});

// ---------------------------------------------------------------------------------------------------------------
// Activities, tasks, rotting

test('activities: each kind, trimmed summary, only tasks carry done, no undefined keys, bounded per deal', () => {
  const { p, clock } = mk();
  const d = deal(p);
  for (const kind of ['call', 'email', 'meeting', 'note'] as const) {
    const a = p.addActivity(d.id, { kind, by: 'a', summary: ` ${kind} ` });
    assert.deepEqual(a, { id: a.id, kind, by: 'a', at: clock.t, summary: kind });
  }
  const t = p.addActivity(d.id, { kind: 'task', by: 'a', summary: 'do', dueAt: 5, at: 7 });
  assert.deepEqual(t, { id: t.id, kind: 'task', by: 'a', at: 7, summary: 'do', dueAt: 5, done: false });
  assert.deepEqual(p.addActivity(d.id, { kind: 'note', by: 'a', summary: 'n', dueAt: 9 }).dueAt, 9);
  assert.throws(() => p.addActivity(d.id, { kind: 'chat' as never, by: 'a', summary: 'x' }), /unknown activity chat/);
  assert.throws(() => p.addActivity(d.id, { kind: 'note', by: 'a', summary: ' ' }), /an activity has a summary/);
  p.createDeal({ title: 'ghost link', amount: 1, currency: 'USD', owner: 'a', leadId: 'ghost' });
  const g = [...p.deals.values()].at(-1)!;
  assert.doesNotThrow(() => p.addActivity(g.id, { kind: 'note', by: 'a', summary: 'fine' }));
  const full = deal(p);
  for (let i = 0; i < 5000; i++) full.activities.push({ id: `x${i}`, kind: 'note', by: 'a', at: 0, summary: 's' });
  assert.throws(() => p.addActivity(full.id, { kind: 'note', by: 'a', summary: 'one more' }), /at most 5000 activities/);
});

test('completeTask: only a task can be completed', () => {
  const { p } = mk();
  const d = deal(p);
  const n = p.addActivity(d.id, { kind: 'note', by: 'a', summary: 'n' });
  assert.throws(() => p.completeTask(d.id, n.id), /no such task/);
  assert.throws(() => p.completeTask('nope', n.id), /no deal nope/);
});

test('overdue tasks: only undone tasks past due (not at the due moment), worst first, then by deal', () => {
  const { p, clock } = mk();
  const a = deal(p);
  const b = deal(p);
  const c = deal(p);
  const task = (id: string, due: number, kind: 'task' | 'note' = 'task') => p.addActivity(id, { kind, by: 'x', summary: 's', dueAt: due });
  task(c.id, clock.t - 3 * DAY);
  task(b.id, clock.t - 3 * DAY);
  task(a.id, clock.t - DAY);
  task(a.id, clock.t - 9 * DAY, 'note');
  task(a.id, clock.t);
  task(a.id, clock.t + DAY);
  assert.deepEqual(p.overdueTasks().map((o) => [o.deal, o.lateByDays]), [[b.id, 3], [c.id, 3], [a.id, 1]]);
  assert.equal(p.overdueTasks().length, 3);
  const first = p.overdueTasks()[0]!;
  p.completeTask(first.deal, first.task.id);
  assert.deepEqual(p.overdueTasks().map((o) => o.deal), [c.id, a.id]);
});

test('rotting: exactly the limit is not rotting; closed, limitless stages and undone tasks do not count; worst first', () => {
  const { p, clock } = mk();
  const a = deal(p);
  const b = deal(p);
  const c = deal(p);
  clock.t += 7 * DAY;
  assert.deepEqual(p.rotting(), [], 'idle 7 days with a limit of 7');
  clock.t += DAY;
  assert.deepEqual(p.rotting().map((r) => r.deal), [a.id, b.id, c.id], 'ties by deal id');
  p.addActivity(a.id, { kind: 'task', by: 'x', summary: 's', dueAt: clock.t });
  assert.equal(p.rotting().length, 3, 'a task not done is not a touch');
  p.completeTask(a.id, a.activities[0]!.id);
  assert.deepEqual(p.rotting().map((r) => r.deal), [b.id, c.id], 'a task done counts as a touch');
  p.win(b.id, 'x', S);
  p.setField(c.id, 'proposalUrl', 'u');
  p.setField(c.id, 'budget', 1);
  p.move(c.id, 'negotiation', 'x', S);
  clock.t += 100 * DAY;
  assert.deepEqual(p.rotting().map((r) => r.deal), [a.id], 'won is closed; negotiation has no limit');
  const r = p.rotting()[0]!;
  assert.deepEqual([r.stage, r.limit, r.idleDays], ['new', 7, 100]);
});

test('rotting: the oldest first when stages differ', () => {
  const { p, clock } = mk();
  const a = deal(p);
  clock.t += 3 * DAY;
  const b = deal(p);
  clock.t += 20 * DAY;
  assert.deepEqual(p.rotting().map((r) => [r.deal, r.idleDays]), [[a.id, 23], [b.id, 20]]);
});

// ---------------------------------------------------------------------------------------------------------------
// Forecast

test('forecast: ranges are checked in words; a one-day range is fine; ends are inclusive', () => {
  const { p } = mk();
  assert.throws(() => p.forecast({ from: 'nope', to: '2026-02-01' }), /from and to are real dates, from not after to/);
  assert.throws(() => p.forecast({ from: '2026-02-01', to: '2026-02-31' }), /real dates/);
  assert.throws(() => p.forecast({ from: '2026-02-02', to: '2026-02-01' }), /real dates/);
  deal(p, 10_00, '2026-02-10');
  deal(p, 20_00, '2026-02-20');
  deal(p, 40_00, '2026-02-09');
  deal(p, 80_00, '2026-02-21');
  assert.equal(p.forecast({ from: '2026-02-10', to: '2026-02-20' }).open, 30_00);
  assert.equal(p.forecast({ from: '2026-02-10', to: '2026-02-10' }).open, 10_00);
});

test('forecast: currency defaults, rates must be positive, conversion is rounded once', () => {
  const { p } = mk();
  assert.equal(p.forecast({ from: '2026-01-01', to: '2026-01-02' }).currency, 'USD');
  p.createDeal({ title: 'e', amount: 10_01, currency: 'EUR', owner: 'a', expectedClose: '2026-02-11' });
  const f0 = p.forecast({ from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual([f0.currency, f0.open], ['EUR', 10_01]);
  deal(p, 1_00, '2026-02-12');
  for (const r of [0, -1, Number.NaN]) assert.throws(() => p.forecast({ from: '2026-02-01', to: '2026-02-28', currency: 'USD', rates: { EUR: r } }), /is in EUR; give a rate to USD or forecast one currency/);
  assert.throws(() => p.forecast({ from: '2026-02-01', to: '2026-02-28', currency: 'USD', rates: { GBP: 1.2 } }), /deal-\d+ is in EUR/);
  const f = p.forecast({ from: '2026-02-01', to: '2026-02-28', currency: 'USD', rates: { EUR: 1.1 } });
  assert.equal(f.open, Math.round(10_01 * 1.1) + 1_00);
});

test('forecast: won, lost and open are kept apart; won counts on the day it closed; everything adds up as asked', () => {
  const { p, clock } = mk();
  const a = deal(p, 100_00, '2026-02-10', 'ana');
  const b = deal(p, 50_00, '2026-02-11', 'bo');
  const c = deal(p, 30_00, '2026-02-12', 'ana');
  const e = deal(p, 20_00, '2026-02-13', 'ana');
  clock.t = Date.UTC(2026, 1, 5, 23, 59);
  p.win(a.id, 'ana', S);
  p.lose(b.id, 'bo', S, 'no');
  p.setField(c.id, 'proposalUrl', 'u');
  p.setField(c.id, 'budget', 1);
  p.move(c.id, 'negotiation', 'ana', S);
  const f = p.forecast({ from: '2026-02-01', to: '2026-02-05', commitAt: 0.8 });
  assert.deepEqual([f.won, f.lost, f.open, f.weighted, f.commit], [100_00, 50_00, 0, 0, 0], 'only what closed on the 5th lies in the range');
  const g = p.forecast({ from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual([g.won, g.lost, g.open, g.weighted, g.commit, g.bestCase], [100_00, 50_00, 50_00, 24_00 + 2_00, 30_00, 150_00]);
  assert.deepEqual(g.byOwner['ana'], { weighted: 26_00, open: 50_00, won: 100_00 });
  assert.deepEqual(g.byOwner['bo'], { weighted: 0, open: 0, won: 0 });
  assert.deepEqual(g.byMonth['2026-02'], { weighted: 26_00, open: 50_00, won: 100_00 });
  assert.deepEqual(g.byStage['negotiation'], { count: 1, open: 30_00, weighted: 24_00 });
  assert.deepEqual(g.byStage['new'], { count: 1, open: 20_00, weighted: 2_00 });
  assert.equal(p.forecast({ from: '2026-02-01', to: '2026-02-28', commitAt: 0.8 }).commit, 30_00, 'a probability equal to the threshold commits');
  assert.equal(p.forecast({ from: '2026-02-01', to: '2026-02-28', commitAt: 0.81 }).commit, 0);
  assert.equal(p.forecast({ from: '2026-02-01', to: '2026-02-28' }).attainment, undefined);
  assert.equal(p.forecast({ from: '2026-02-01', to: '2026-02-28', quota: 300_00 }).attainment, 0.333);
  void e;
});

test('forecast: deals without a close date are counted, closed ones are not; no date means not in the figures', () => {
  const { p } = mk();
  p.createDeal({ title: 'a', amount: 5_00, currency: 'USD', owner: 'o' });
  const b = p.createDeal({ title: 'b', amount: 5_00, currency: 'USD', owner: 'o' });
  p.lose(b.id, 'o', S, 'x');
  const f = p.forecast({ from: '2026-01-01', to: '2026-12-31' });
  assert.deepEqual([f.noCloseDate, f.open, f.lost], [1, 0, 5_00]);
});

test('forecast: owner and stage names that are also object keys are just names', () => {
  const { p } = mk();
  for (const owner of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) deal(p, 10_00, '2026-02-10', owner);
  const f = p.forecast({ from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(Object.keys(f.byOwner).sort(), ['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(f.byOwner, '__proto__')!.value, { weighted: 1_00, open: 10_00, won: 0 });
  assert.equal(f.byOwner['constructor'], Object.getOwnPropertyDescriptor(f.byOwner, 'constructor')!.value);
  assert.equal(({} as Record<string, unknown>)['open'], undefined, 'Object.prototype is untouched');
  assert.equal(Object.getPrototypeOf(f.byOwner), Object.prototype);
  const odd = new Pipeline({ name: 'x', stages: [{ id: 'constructor', name: 'C', probability: 0.5 }, W, L] }, { now: () => T0 });
  odd.createDeal({ title: 't', amount: 10_00, currency: 'USD', owner: 'o', expectedClose: '2026-02-10' });
  const g = odd.forecast({ from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(Object.getOwnPropertyDescriptor(g.byStage, 'constructor')!.value, { count: 1, open: 10_00, weighted: 5_00 });
  assert.equal((Object as unknown as Record<string, unknown>)['count'], undefined);
});

test('final stages are recognised wherever they stand: a lost stage first, or none at all', () => {
  assert.deepEqual(checkPipeline({ name: 'x', stages: [L, st('a', 0.5), W] }), ['won and lost come after the open stages']);
  assert.deepEqual(checkPipeline({ name: 'x', stages: [st('a', 0.5)] }), ['a pipeline has exactly one won stage', 'a pipeline has exactly one lost stage']);
});

test('score comparisons that need numbers do not coerce text', () => {
  const { p } = mk();
  const l = p.createLead({ name: 'A', attrs: { s: '9' } });
  assert.equal(holds(l, { field: 's', cmp: 'gte', value: 1, points: 1 }), false);
  assert.equal(holds(l, { field: 's', cmp: 'lte', value: 99, points: 1 }), false);
});

test('rotting: a closed stage never rots even if it carries a limit; order is idle days, then deal id', () => {
  const clock = { t: T0 };
  const ids = ['deal-b', 'deal-a', 'deal-c', 'deal-d'];
  let n = 0;
  const p = new Pipeline({ name: 'x', stages: [{ id: 'a', name: 'A', probability: 0.1, rotAfterDays: 1 }, { ...W, rotAfterDays: 1 }, { ...L, rotAfterDays: 1 }] }, { now: () => clock.t, id: (k) => (k === 'deal' ? ids[n++]! : `${k}-x`) });
  const mkD = () => p.createDeal({ title: 't', amount: 1, currency: 'USD', owner: 'o' });
  clock.t = T0 + 5 * DAY;
  const b = mkD();
  const a = mkD();
  clock.t = T0;
  const c = mkD();
  const d = mkD();
  clock.t = T0 + 10 * DAY;
  p.win(d.id, 'o', S);
  clock.t = T0 + 20 * DAY;
  assert.deepEqual(p.rotting().map((r) => [r.deal, r.idleDays]), [[c.id, 20], [a.id, 15], [b.id, 15]]);
  assert.equal(p.rotting().some((r) => r.deal === d.id), false);
});
