/**
 * Mission control's arithmetic, over records made for the purpose. Each planted defect is a way the overview could
 * lie: a refused order counted as accepted, a seat shown live with no call, a product placed past its evidence, a
 * fleet total that disagrees with its products, a bottleneck ranked below a smaller one.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ageOf, bottlenecksOf, detailOf, floorOf, liveSeats, missionOf, movesOf, parseRecords, reachOf, waitsOf, type ProductIn, type Records } from '../src/console/mission-data.ts';
import { DEFAULT_LEVERS, READERS, parseLevers, rank } from '../src/levers.ts';
import { levers } from '../src/levers-file.ts';
import { gapsOf, libraryRecords } from '../tools/mission-records.ts';

const STATIONS = ['intent', 'design', 'process', 'factory', 'qa', 'shipping', 'fleet'].map((k) => ({ key: k, label: k, page: k }));
const S = (path: string) => ({ label: path, path });
const NOW = '2026-11-30T12:00:00.000Z';

const blank = (slug: string, x: Partial<ProductIn> = {}): ProductIn => ({ slug, name: slug.toUpperCase(), title: slug, intent: null, walk: null, research: null, floor: null, journeys: null, qa: null, release: null, inService: false, gaps: null, spend: [], lastActivity: null, ...x });

const cpl = blank('cpl', {
  intent: { readings: 1, families: ['claude'], questions: 0, signed: false, revisions: 0, since: '2026-11-29T00:00:00.000Z', src: S('ws') },
  walk: { overall: 'A', panel: [{ name: 'QA', grade: 'A' }], people: [], stops: 0, edges: [{ kind: 'reach', sides: ['a', 'b'] }, { kind: 'reach', sides: ['a', 'c'] }, { kind: 'behind', sides: [] }], src: S('ws') },
  floor: {
    planned: 10,
    kinds: { scaffold: 1, wire: 9 },
    log: [
      { order: '000', accepted: false, failed: 'node --test', at: '2026-11-30T06:00:00.000Z' },
      { order: '000', accepted: true, failed: null, at: '2026-11-30T06:05:00.000Z' },
      { order: '001', accepted: false, failed: 'tsc', at: '2026-11-30T07:00:00.000Z' },
      { order: '002', accepted: false, failed: 'tsc', at: '2026-11-30T07:10:00.000Z' },
    ],
    src: S('cpl/routing.md'),
    logSrc: S('cpl/floor.log.jsonl'),
  },
  journeys: { total: 5, implemented: 1, src: S('cpl/tests/journeys') },
  gaps: { open: [{ order: 'all', missing: 'x' }], fixed: 2, src: S('cpl/FLOOR-GAPS.md') },
  spend: [{ usd: 0.2, at: '2026-11-30T08:00:00.000Z', role: 'builder', model: 'deepseek-flash' }, { usd: 0.05, at: '2026-11-29T08:00:00.000Z', role: 'reader', model: 'deepseek-flash' }],
  lastActivity: '2026-11-30T07:10:00.000Z',
});
const files = blank('files', { qa: { reference: 'Nextcloud', steps: 44, tests: 9, since: '2026-11-26T00:00:00.000Z', src: S('files/oracle/nextcloud.json') }, lastActivity: '2026-11-30T02:00:00.000Z' });
const ref = blank('student-advocate', { release: { releases: 0, served: '/reference', since: '2026-11-14T00:00:00.000Z', src: S('docs/reference') } });
const ex = blank('example-x', { example: true, intent: { readings: 0, families: [], questions: 0, signed: false, revisions: 0, since: null, src: S('ex') } });

const records = (x: Partial<Records> = {}): Records => ({
  schema: 'zthr-mission/1',
  builtAt: NOW,
  revision: 'abc1234',
  stations: STATIONS,
  products: [ref, files, cpl, ex],
  crew: { queue: 500, oldest: '2026-11-28T00:00:00.000Z', done: 0, shifts: 0, spentUSD: 0, runner: false, src: S('intent/factory/queue') },
  blocks: [
    { block: 'a', score: 90, survived: 3 },
    { block: 'b', score: 100, survived: 0 },
    { block: 'c', score: 40, survived: 12 },
    { block: 'd', score: null, survived: 0 },
    { block: 'e', score: 40, survived: 20 },
  ],
  plan: { seats: { reader: ['flash', 'llama'], builder: ['qwen'], pipeline: [] }, models: { flash: { provider: 'vertex', family: 'deepseek', price: { in: 0.3, out: 1.2 } }, llama: { provider: 'ollama', family: 'llama', price: { in: 0, out: 0 } }, qwen: { provider: 'ollama', family: 'qwen', price: { in: 0, out: 0 } } }, checked: '2026-11-26', src: S('intent/catalog/models.json') },
  calls: [],
  budget: { dailyUSD: 1, caseUSD: 0.25, signedBy: null, src: S('intent/src/agents/cost.ts') },
  autonomy: { classII: null, personActs: ['sign'], people: 1, src: S('duties') },
  stopLine: { branches: [{ branch: 'main', stopOn: ['Intent'], required: ['Intent', 'Files'] }], src: S('control/live-rules.json') },
  levers: { levers: { ...DEFAULT_LEVERS, priority: ['cpl', 'files'] }, problems: [], found: true },
  readers: READERS,
  ...x,
});

test('the floor log: an order refused then accepted is accepted, and only the latest refusal of an unaccepted order holds', () => {
  const f = floorOf(cpl.floor!.log);
  assert.deepEqual([...f.accepted], ['000'], 'a refusal followed by an acceptance is not held against the order');
  assert.deepEqual([...f.refusedNow].sort(), [['001', 'tsc'], ['002', 'tsc']]);
  // Planted: the same entries out of order. Acceptance does not depend on the order lines were written in.
  assert.deepEqual([...floorOf([...cpl.floor!.log].reverse()).accepted], ['000']);
});

test('a product stands at the furthest station its evidence reaches, never past it', () => {
  assert.equal(reachOf(cpl, STATIONS).at(-1), 'factory', 'floor orders run: on the floor, though the intent is not signed');
  assert.equal(reachOf(files, STATIONS).at(-1), 'qa');
  assert.equal(reachOf(ref, STATIONS).at(-1), 'shipping', 'served, with no record of service in the fleet');
  assert.equal(reachOf({ ...ref, inService: true }, STATIONS).at(-1), 'fleet');
  // Planted: a planned floor with no order run has not reached the floor.
  assert.equal(reachOf({ ...cpl, floor: { ...cpl.floor!, log: [] } }, STATIONS).at(-1), 'process');
  // A station the plant does not have is skipped: R&D evidence places nothing past the stations that exist.
  assert.equal(reachOf(blank('r', { intent: cpl.intent, research: { brief: true, src: S('r') } }), STATIONS).at(-1), 'intent');
  assert.equal(reachOf(blank('r', { intent: cpl.intent, research: { brief: true, src: S('r') } }), [STATIONS[0]!, { key: 'research', label: 'R&D', page: 'research' }, ...STATIONS.slice(1)]).at(-1), 'research');
});

test('what a product waits on: the unsigned intent, the refusals by command, the pending orders, the journeys and the gaps', () => {
  const w = waitsOf(cpl, new Set());
  const causes = w.map((x) => x.cause);
  assert.ok(causes.includes('reading'), 'one family read it: the second reading is missing');
  assert.ok(causes.includes('refused:tsc'));
  assert.equal(w.find((x) => x.cause === 'refused:tsc')!.holds.orders, 2, 'two orders refused on the same command are one wait holding two');
  assert.equal(w.find((x) => x.cause === 'cloud')!.holds.orders, 10 - 1 - 2, 'pending is planned less accepted less refused');
  assert.equal(w.find((x) => x.cause === 'journeys')!.holds.journeys, 4);
  assert.ok(w[0]!.blocked, 'worst first: a blocked wait leads');
  // With a live builder the same orders wait on the builder, not on the cloud.
  assert.ok(waitsOf(cpl, new Set(['builder'])).some((x) => x.cause === 'builder' && !x.blocked));
  // Planted: two readings from the same family are still one family.
  assert.ok(waitsOf({ ...cpl, intent: { ...cpl.intent!, readings: 2, families: ['claude', 'claude'] } }, new Set()).some((x) => x.cause === 'reading'));
  // Two families and no questions: it waits on the holder's signature.
  assert.ok(waitsOf({ ...cpl, intent: { ...cpl.intent!, readings: 2, families: ['claude', 'deepseek'] } }, new Set()).some((x) => x.cause === 'sign' && x.on === 'person'));
});

test('a seat is live only on a recorded call to a model of a family it is seated with', () => {
  assert.equal(liveSeats(records()).size, 0);
  assert.deepEqual([...liveSeats(records({ calls: [{ role: 'reader', family: 'deepseek', at: NOW }] }))], ['reader']);
  // Planted: a call by a family the seat does not hold, and a supervisor's own bookkeeping, make nothing live.
  assert.equal(liveSeats(records({ calls: [{ role: 'reader', family: 'qwen', at: NOW }, { role: 'builder', family: 'supervisor', at: NOW }] })).size, 0);
});

test('the bottleneck holding the most work is first, with the action that clears it', () => {
  const m = missionOf(records());
  const top = m.bottlenecks[0]!;
  assert.equal(top.cause, 'cloud');
  assert.match(top.action, /Cloud Shell/);
  assert.equal(top.holds.orders, 7);
  assert.equal(top.holds.workOrders, 500, 'the crew’s queue waits on the same seats');
  assert.ok(top.stations.includes('factory') && top.stations.includes('maintenance'));
  const refused = m.bottlenecks.find((b) => b.cause === 'refused:tsc')!;
  assert.match(refused.title, /^2 orders refused on the same acceptance command/);
  for (let i = 1; i < m.bottlenecks.length; i++) assert.ok(m.bottlenecks[i - 1]!.weight >= m.bottlenecks[i]!.weight, 'ranked by the work each holds');
  // Planted: examples are the studio's, not the plant's; they hold nothing.
  assert.ok(!m.bottlenecks.some((b) => b.products.includes('example-x')));
  // Once a seat runs, the crew's queue is no longer stuck behind the cloud.
  const live = missionOf(records({ calls: [{ role: 'builder', family: 'qwen', at: NOW }] }));
  assert.ok(!live.bottlenecks.some((b) => b.cause === 'cloud'));
  assert.ok(bottlenecksOf([], { ...records().crew, blocked: true }, null).length === 1);
});

test('stations: work in progress, what each waits on, the oldest item, and the bottleneck lit', () => {
  const m = missionOf(records());
  const at = (k: string) => m.stations.find((s) => s.key === k)!;
  assert.equal(at('factory').wip, 1);
  assert.equal(at('factory').state, 'blocked');
  assert.equal(at('factory').oldest, '2026-11-29T00:00:00.000Z', 'its oldest wait: the unsigned intent');
  assert.ok(at('factory').bottleneck);
  assert.equal(at('qa').state, 'waiting');
  assert.equal(at('design').state, 'idle');
  assert.equal(at('intent').wip, 0, 'examples are counted apart');
  assert.equal(at('intent').examples, 1);
  assert.equal(m.stations.reduce((a, s) => a + s.wip, 0), m.products.filter((p) => !p.example).length, 'every product is at exactly one station');
});

test('one product is the same arithmetic over the same records: its figures match the fleet’s', () => {
  const fleet = missionOf(records());
  const one = missionOf(records(), 'cpl');
  assert.equal(one.focus, 'cpl');
  assert.deepEqual(one.products, fleet.products.filter((p) => p.slug === 'cpl'));
  assert.deepEqual(one.quality.products, fleet.quality.products.filter((p) => p.slug === 'cpl'));
  assert.equal(one.cost.spentAll, 0.25);
  assert.equal(fleet.cost.spentAll, 0.25, 'only CPL has spent: the fleet total is the sum of its products');
  assert.ok(!one.bottlenecks.some((b) => b.holds.workOrders > 0), 'the crew’s queue is the fleet’s, not a product’s');
  assert.equal(missionOf(records(), 'no-such').focus, null, 'an unknown product is the fleet');
});

test('quality: grades from the walk, acceptance from the log, weakest blocks first, certified only when nothing survived', () => {
  const q = missionOf(records()).quality;
  const c = q.products.find((p) => p.slug === 'cpl')!;
  assert.equal(c.overall, 'A');
  assert.equal(c.acceptance, 1 / 4, 'one acceptance in four attempts');
  assert.deepEqual(c.edges, [{ kind: 'reach', count: 2 }, { kind: 'behind', count: 1 }]);
  assert.deepEqual(c.journeys, { implemented: 1, total: 5 });
  assert.deepEqual(c.gaps, { open: 1, fixed: 2 });
  assert.equal(q.products.find((p) => p.slug === 'files')!.overall, null, 'no walk: no grade, never a default one');
  assert.deepEqual(q.blocks.weakest.map((b) => b.block), ['e', 'c', 'a', 'b'], 'lowest score first; the tie goes to more survivors; unscored left out');
  assert.equal(q.blocks.certified, 1);
  assert.equal(q.blocks.median, 65);
});

test('cost: spend today and in all, by role; seats configured against seats live', () => {
  const c = missionOf(records()).cost;
  assert.equal(c.spentToday, 0.2);
  assert.equal(c.spentAll, 0.25);
  assert.deepEqual(c.byRole.map((r) => r.role), ['builder', 'reader']);
  assert.equal(c.configured, 2, 'a seat with no model is not configured');
  assert.equal(c.live, 0);
  assert.equal(c.signed, false);
});

test('levers: every lever says where it lives, who may change it and what reads it', () => {
  const ls = missionOf(records()).levers;
  for (const k of ['budget', 'seats', 'stop', 'checks', 'autonomy', 'priority', 'maturityLoop', 'gapLoop', 'research', 'plant']) assert.ok(ls.some((l) => l.key === k), k);
  for (const l of ls) assert.ok(l.home.path && l.how && l.changes, l.key);
  assert.equal(ls.find((l) => l.key === 'stop')!.owner, 'person', 'stop-the-line is a person’s');
  assert.match(ls.find((l) => l.key === 'stop')!.home.path, /^control\//);
  assert.equal(ls.find((l) => l.key === 'budget')!.owner, 'person');
  assert.equal(ls.find((l) => l.key === 'priority')!.setting, 'cpl, then files');
  assert.deepEqual(ls.find((l) => l.key === 'gapLoop')!.readBy, [], 'a lever nothing reads says so');
});

test('products are listed by the priority lever, examples last', () => {
  assert.deepEqual(missionOf(records()).products.map((p) => p.slug), ['cpl', 'files', 'student-advocate', 'example-x']);
  assert.equal(rank({ ...DEFAULT_LEVERS, priority: ['b'] }, 'a'), 1);
});

test('what moved between two readings of the records, and nothing when nothing did', () => {
  const a = missionOf(records());
  const b = missionOf(records({ products: [ref, { ...files, release: { releases: 1, served: '/files', since: NOW, src: S('r') } }, cpl, ex] }));
  assert.deepEqual(movesOf(a, b).map((m) => [m.slug, m.from, m.to]), [['files', 'qa', 'shipping']]);
  assert.deepEqual(movesOf(a, a), []);
  assert.deepEqual(movesOf(null, a), [], 'a first look moves nothing');
});

test('ages read at a glance, and a missing time says so', () => {
  const now = Date.parse(NOW);
  assert.equal(ageOf('2026-11-30T09:00:00.000Z', now), '3 h');
  assert.equal(ageOf('2026-11-27T12:00:00.000Z', now), '3 d');
  assert.equal(ageOf(null, now), 'not recorded');
  assert.equal(ageOf('garbage', now), 'not recorded');
});

test('records are read only when they say what they are', () => {
  assert.equal(parseRecords({ schema: 'other' }), null);
  assert.equal(parseRecords(null), null);
  assert.ok(parseRecords(records()));
});

test('levers.json: bad values fall back to defaults and are reported', () => {
  const ok = parseLevers({ schema: 'zthr-levers/1', priority: ['a', 'a', 'b'], maturityLoop: { on: false, rounds: 7 } });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.levers.priority, ['a', 'b']);
  assert.deepEqual(ok.levers.maturityLoop, { on: false, rounds: 7 });
  const bad = parseLevers({ schema: 'zthr-levers/1', priority: 'a', gapLoop: { on: 'yes', rounds: 0 }, plant: { rounds: 2.5 }, research: { depth: 'bottomless' } });
  assert.equal(bad.problems.length, 5);
  assert.deepEqual(bad.levers.gapLoop, DEFAULT_LEVERS.gapLoop);
  assert.equal(bad.levers.plant.rounds, DEFAULT_LEVERS.plant.rounds);
  assert.equal(bad.levers.research.depth, 'standard');
  assert.ok(parseLevers({}).problems.some((p) => /schema/.test(p)));
});

test('the repository’s levers.json is valid, and every reader named for a lever reads it', () => {
  const l = levers();
  assert.ok(l.found);
  assert.deepEqual(l.problems, []);
  for (const [k, files] of Object.entries(READERS))
    for (const f of files) {
      const t = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
      assert.match(t, /levers/, `${f} does not read the levers`);
      assert.match(t, new RegExp(`\\b${k}\\b`), `${f} does not read ${k}`);
    }
});

test('one product opened up: each order in its state, the log newest first, the blocks it builds from with their gauges', () => {
  const orders = { list: [{ id: '000', kind: 'scaffold', part: 'Skeleton', blocks: [] }, { id: '001', kind: 'wire', part: 'Audit', blocks: ['a', 'b'] }, { id: '002', kind: 'wire', part: 'Log', blocks: ['a'] }, { id: '003', kind: 'make-part', part: 'Mine', blocks: ['a', 'a', 'z'] }], src: S('cpl/orders') };
  const intake = { title: 'Help us', for: 'SUNY', page: '/cpl/intake', sections: [{ title: 'Registrar', who: 'Registrar', items: 3, answered: 1 }], reply: null, src: S('form.json'), replySrc: null };
  const r = records({ products: [{ ...cpl, orders, intake, gaps: { open: [{ order: 'x', missing: 'y' }], fixed: 1, fixedItems: [{ order: 'f', missing: 'g' }], src: S('cpl/FLOOR-GAPS.md') } }] });
  const d = detailOf(r, 'cpl')!;
  assert.deepEqual(d.orders!.counts, { accepted: 1, refused: 2, waiting: 1 });
  assert.deepEqual(d.orders!.kinds.map((k) => [k.kind, k.orders.map((o) => o.state)]), [['scaffold', ['accepted']], ['wire', ['refused', 'refused']], ['make-part', ['waiting']]]);
  assert.equal(d.orders!.kinds[1]!.orders[0]!.failed, 'tsc');
  assert.equal(d.orders!.kinds[0]!.orders[0]!.failed, null);
  assert.deepEqual(d.log.map((e) => e.at), [...cpl.floor!.log.map((e) => e.at)].sort().reverse());
  assert.deepEqual(d.blocks, [{ block: 'a', orders: 3, score: 90, survived: 3 }, { block: 'b', orders: 1, score: 100, survived: 0 }, { block: 'z', orders: 1, score: null, survived: null }]);
  assert.deepEqual(d.gaps!.fixed, [{ order: 'f', missing: 'g' }]);
  assert.equal(d.intake!.sections[0]!.answered, 1);
  assert.equal(detailOf(r, 'nobody'), null);
  const bare = detailOf(records(), 'files')!;
  assert.equal(bare.orders, null);
  assert.deepEqual(bare.blocks, []);
  assert.equal(bare.gaps, null);
  assert.equal(bare.intake, null);
  assert.deepEqual(detailOf(records(), 'cpl')!.gaps!.fixed, []);
});

test('floor gaps are read from tables or from a list, and a list item counts as fixed only when it says so', () => {
  const t = gapsOf('# Gaps\n\n## Open\n\n| Order | Missing |\n| --- | --- |\n| 001 | a block |\n\n## Fixed\n\n| Order | Missing |\n| --- | --- |\n| 002 | b |\n| 003 | c |\n');
  assert.deepEqual(t.open, [{ order: '001', missing: 'a block' }]);
  assert.equal(t.fixed.length, 2);
  const l = gapsOf('- walk CLI (intent/src/cli.ts walk): it reads only sources.\n- admin surface (factory: blocks/people): none. Now a standard part.\n- readers: one each. Fixed: one reader.\n- intake: none; Added a part\n* bare item\nnot a list item: Fixed');
  assert.deepEqual(l.open, [{ order: 'walk CLI', missing: 'it reads only sources.' }, { order: 'bare item', missing: '' }]);
  assert.deepEqual(l.fixed.map((x) => x.order), ['admin surface', 'readers', 'intake']);
});

test('the repository’s own CPL gaps are read, open and fixed', () => {
  const g = gapsOf(readFileSync(new URL('../../cpl/FLOOR-GAPS.md', import.meta.url), 'utf8'));
  assert.ok(g.open.length > 0 && g.fixed.length > 0);
});

test('block use: blocks used against catalogued, hand-made parts and why, and a part a block covers turns the product red', () => {
  const lib = (covered: number) => ({ counts: { stock: 6, modify: 2, catalogued: 1, made: 3 }, used: ['a', 'b', 'c'], made: [{ part: 'Mine', why: ['asked for it'] }], covered: Array.from({ length: covered }, (_, i) => ({ part: `p${i}`, block: 'b', answer: 'does it' })), src: S('ws') });
  const library = { catalogued: 10, built: 8, extended: ['a'], added: ['c'], trend: [{ day: '2026-11-29', measured: 5, certified: 1, median: 80 }], src: S('catalog.json'), trendSrc: S('intent/eval/mutation') };
  const clean = missionOf(records({ products: [{ ...cpl, library: lib(0) }, { ...files, library: { ...lib(0), used: ['c', 'd'] } }], library }));
  assert.equal(clean.blockUse.used, 4, 'distinct blocks across the fleet');
  assert.equal(clean.blockUse.catalogued, 10);
  assert.deepEqual(clean.blockUse.lines, { stock: 12, modify: 4, catalogued: 2, made: 6 });
  assert.equal(clean.blockUse.made.length, 2);
  assert.deepEqual(clean.blockUse.made[0]!.why, ['asked for it']);
  assert.equal(clean.blockUse.covered.length, 0);
  assert.deepEqual(clean.blockUse.extended, ['a']);
  assert.equal(clean.blockUse.trend.length, 1);
  assert.ok(!clean.bottlenecks.some((b) => b.cause === 'covered'));
  const red = missionOf(records({ products: [{ ...files, library: lib(2) }], library }));
  const f = red.products.find((p) => p.slug === 'files')!;
  assert.equal(f.state, 'blocked', 'a hand-made part a block covers stops the product');
  assert.equal(f.waits[0]!.cause, 'covered');
  assert.equal(red.blockUse.covered.length, 2);
  assert.equal(red.blockUse.products[0]!.covered, 2);
  assert.ok(red.bottlenecks.some((b) => b.cause === 'covered' && /block already covers/.test(b.title)));
  const none = missionOf(records());
  assert.equal(none.blockUse.used, 0);
  assert.equal(none.blockUse.catalogued, 0);
  assert.deepEqual(none.blockUse.trend, []);
  const focus = missionOf(records({ products: [{ ...cpl, library: lib(0) }, { ...files, library: lib(1) }], library }), 'cpl');
  assert.equal(focus.blockUse.covered.length, 0, 'one product shows its own block use');
});

test('the repository’s own library records: catalogue and built blocks counted, the trend by day in order', () => {
  const l = libraryRecords(new Date('2026-11-30T12:00:00Z'));
  assert.ok(l.catalogued > 0 && l.built > 0);
  assert.deepEqual([...l.trend].map((d) => d.day), [...l.trend].map((d) => d.day).sort());
  for (const d of l.trend) assert.ok(d.certified <= d.measured);
});
