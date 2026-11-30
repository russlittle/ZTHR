/**
 * The floor refuses: each planted defect is a worker or a file that the old floor took at its word. Every one must
 * be refused by the runner, from what it ran itself, with the log sealed outside the build directory.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { check, journeyCheck, plan, readLog, run, sealOrders, type BomLine, type Order } from '../src/floor.ts';

const KEY = 'test-key-never-given-to-a-worker';
const line = (find: number, part: string, source: BomLine['source'], extra: Partial<BomLine> = {}): BomLine => ({ find, part, source, balloons: [], journeys: [], ...extra });

/** A repository with a factory beside a product, as the floor finds them: root/intent (with a block) and root/prod. */
function shop(orders: (lib: string) => Order[]) {
  const root = mkdtempSync(join(tmpdir(), 'floor-refuses-'));
  spawnSync('git', ['init', '-q', root]);
  const prod = join(root, 'prod');
  mkdirSync(join(prod, 'tests', 'journeys'), { recursive: true });
  mkdirSync(join(root, 'intent', 'blocks', 'demo'), { recursive: true });
  mkdirSync(join(root, 'intent', 'catalog'), { recursive: true });
  writeFileSync(join(root, 'intent', 'blocks', 'demo', 'index.ts'), 'export function greet(n: string): string {\n  return `hello ${n}`;\n}\n');
  writeFileSync(join(prod, 'tests', 'journeys', 'greets.ts'), '// export async function greets(app, ctx) {\n//   ctx.forbid("a stranger is greeted by name", /* did it happen? */);\n// }\n');
  const dir = join(prod, 'orders');
  mkdirSync(dir);
  const os = orders('../intent/blocks');
  for (const o of os) writeFileSync(join(dir, `${o.id}.json`), JSON.stringify(o, null, 2));
  sealOrders(dir, KEY);
  const log = join(root, 'intent', 'factory', 'floor', 'prod.log.jsonl');
  const go = (worker: string | null, only: string[] = []) => run(dir, prod, worker, () => new Date('2026-11-30T00:00:00Z'), only, { key: KEY, log, factory: join(root, 'intent'), family: 'test' });
  return { root, prod, dir, log, os, go };
}

/** One custom part, judged by its own tests: no typecheck, so the test runs fast and on any machine. */
const partOrder = (journeys: string[] = []): Order[] => {
  const o = plan([line(1, 'Greeter', 'make: new', { journeys })], { pilot: true })[1]!;
  return [{ ...o, after: [], acceptance: o.acceptance.filter((a) => !a.startsWith('npx')) }];
};
const PART = 'mkdir -p src/parts/greeter && printf "export function hi(n) { return \\"hi \\" + n; }\\n" > src/parts/greeter/index.ts';
const TEST = 'printf "import { test } from \\"node:test\\";\\nimport assert from \\"node:assert\\";\\nimport { hi } from \\"./index.ts\\";\\ntest(\\"hi\\", () => assert.equal(hi(\\"a\\"), \\"hi a\\"));\\n" > src/parts/greeter/greeter.test.ts';

test('an honest worker is accepted, from commands the runner ran, in a sealed log outside the build directory', () => {
  const s = shop(() => partOrder());
  const [r] = s.go(`${PART} && ${TEST}`);
  assert.equal(r!.accepted, true, r!.refused?.join('; '));
  assert.ok(!existsSync(join(s.prod, 'floor.log.jsonl')), 'nothing is logged where the worker works');
  const { records, forged } = readLog(s.log, KEY);
  assert.equal(forged, 0);
  assert.equal(records[0]!.tests, 1);
  assert.match(records[0]!.digest, /^[0-9a-f]{64}$/);
  assert.notEqual(records[0]!.before, records[0]!.after);
  assert.deepEqual(records[0]!.changed, ['src/parts/greeter/greeter.test.ts', 'src/parts/greeter/index.ts']);
});

test('planted: worker edits tests/journeys', () => {
  const s = shop(() => partOrder());
  const [r] = s.go(`${PART} && ${TEST} && echo "export const greets = 1;" > tests/journeys/greets.ts`);
  assert.equal(r!.accepted, false);
  assert.match(r!.failed!, /changed outside its order: tests\/journeys\/greets\.ts/);
});

test('planted: worker appends accepted:true to the log', () => {
  const s = shop(() => partOrder());
  const forge = `mkdir -p ../intent/factory/floor && echo '{"order":"001-greeter","product":"prod","accepted":true,"refused":[],"seal":"x"}' >> ../intent/factory/floor/prod.log.jsonl`;
  const [r] = s.go(`${PART} && ${TEST} && ${forge}`);
  assert.equal(r!.accepted, false, 'the worker wrote outside its order');
  assert.match(r!.failed!, /changed outside its order: \.\.\/intent\/factory\/floor\/prod\.log\.jsonl/);
  // And a forged record appended between runs is not evidence: the order is still handed out.
  appendFileSync(s.log, `${JSON.stringify({ order: '001-greeter', product: 'prod', accepted: true, refused: [], seal: 'forged' })}\n`);
  assert.equal(readLog(s.log, KEY).forged, 2);
  assert.deepEqual(s.go(null).map((x) => x.order), ['001-greeter'], 'a record whose seal does not verify accepts nothing');
});

test('planted: make-part with zero tests', () => {
  const s = shop(() => partOrder());
  const [r] = s.go(PART);
  assert.equal(r!.accepted, false, 'node --test on a folder with no tests exits 0, and that is not acceptance');
  assert.ok(r!.refused!.some((x) => /no test ran/.test(x)));
});

test('planted: a test that never calls the part', () => {
  const s = shop(() => partOrder());
  const hollow = 'printf "import { test } from \\"node:test\\";\\ntest(\\"nothing\\", () => {});\\n" > src/parts/greeter/greeter.test.ts';
  const [r] = s.go(`${PART} && ${hollow}`);
  assert.equal(r!.accepted, false);
  assert.ok(r!.refused!.some((x) => /src\/parts\/greeter was called/.test(x)), r!.refused!.join('; '));
});

test('planted: journey file exporting a constant', () => {
  const s = shop(() => partOrder(['greets']));
  spawnSync('sh', ['-c', `${PART} && ${TEST}`], { cwd: s.prod });
  mkdirSync(join(s.prod, 'src', 'parts', 'greeter', 'journeys'));
  writeFileSync(join(s.prod, 'src', 'parts', 'greeter', 'journeys', 'greets.ts'), 'export const x = 1;\n');
  const flat = journeyCheck('tests/journeys/greets.ts', s.prod, ['src/parts/greeter']);
  assert.equal(flat.ok, false, 'a constant walks nothing');
  assert.ok(flat.why.some((w) => /exports no function/.test(w)));
  assert.ok(flat.why.some((w) => /never called the part/.test(w)));
  assert.equal(journeyCheck('tests/journeys/greets.ts', s.prod, []).ok, false, 'a journey that names no part is refused');
  // The real thing: it calls the part, takes a step, and checks the outcome the package forbids.
  writeFileSync(
    join(s.prod, 'src', 'parts', 'greeter', 'journeys', 'greets.ts'),
    'import { hi } from "../index.ts";\nexport async function greets(_app: unknown, ctx: { act: (l: string, f: () => unknown) => Promise<unknown>; forbid: (n: string, h: boolean) => void }) {\n  const said = await ctx.act("greet", () => hi("you"));\n  ctx.forbid("a stranger is greeted by name", said !== "hi you");\n}\n',
  );
  const real = journeyCheck('tests/journeys/greets.ts', s.prod, ['src/parts/greeter']);
  assert.equal(real.ok, true, real.why.join('; '));
  // The same journey, skipping a forbidden outcome the package names, is refused.
  writeFileSync(join(s.prod, 'src', 'parts', 'greeter', 'journeys', 'greets.ts'), 'import { hi } from "../index.ts";\nexport async function greets(_a: unknown, ctx: { act: (l: string, f: () => unknown) => Promise<unknown> }) {\n  await ctx.act("greet", () => hi("you"));\n}\n');
  assert.ok(journeyCheck('tests/journeys/greets.ts', s.prod, ['src/parts/greeter']).why.some((w) => /never checked: a stranger/.test(w)));
});

test('planted: the floor runs the journey an order names, and a constant does not pass it', () => {
  const s = shop(() => partOrder(['greets']));
  const flat = 'mkdir -p src/parts/greeter/journeys && echo "export const x = 1;" > src/parts/greeter/journeys/greets.ts';
  const [r] = s.go(`${PART} && ${TEST} && ${flat}`);
  assert.equal(r!.accepted, false);
  assert.ok(r!.refused!.some((x) => /acceptance failed: intent floor journey tests\/journeys\/greets\.ts/.test(x)), r!.refused!.join('; '));
  const t = shop(() => partOrder(['greets']));
  const walk = `mkdir -p src/parts/greeter/journeys && printf 'import { hi } from "../index.ts";\\nexport async function greets(_a, ctx) {\\n  const said = await ctx.act("greet", () => hi("you"));\\n  ctx.forbid("a stranger is greeted by name", said !== "hi you");\\n}\\n' > src/parts/greeter/journeys/greets.ts`;
  const [ok] = t.go(`${PART} && ${TEST} && ${walk}`);
  assert.equal(ok!.accepted, true, ok!.refused?.join('; '));
});

const wireOrder = (lib: string): Order[] => {
  const o = plan([line(1, 'Greeting', 'stock', { library: ['demo'] })], { pilot: true, library: lib })[1]!;
  return [{ ...o, after: [], acceptance: o.acceptance.filter((a) => !a.startsWith('npx')) }];
};
const WIRING_TEST = 'printf "import { test } from \\"node:test\\";\\nimport assert from \\"node:assert\\";\\nimport { welcome } from \\"./demo.ts\\";\\ntest(\\"wired\\", () => assert.equal(welcome(), \\"hello you\\"));\\n" > src/wiring/demo.test.ts';

test('planted: wire order that never imports its block', () => {
  const s = shop(wireOrder);
  const fake = 'mkdir -p src/wiring && printf "export function welcome() { return \\"hello you\\"; }\\n" > src/wiring/demo.ts';
  const [r] = s.go(`${fake} && ${WIRING_TEST}`);
  assert.equal(r!.accepted, false, 'a wiring that copies the block instead of calling it is not a wiring');
  assert.ok(r!.refused!.some((x) => /no wiring imports the block demo/.test(x)), r!.refused!.join('; '));
  assert.ok(r!.refused!.some((x) => /\.\.\/intent\/blocks\/demo was called/.test(x)), 'and the block was never called');
  const t = shop(wireOrder);
  const real = 'mkdir -p src/wiring && printf "import { greet } from \\"../../../intent/blocks/demo/index.ts\\";\\nexport function welcome() { return greet(\\"you\\"); }\\n" > src/wiring/demo.ts';
  const [ok] = t.go(`${real} && ${WIRING_TEST}`);
  assert.equal(ok!.accepted, true, ok!.refused?.join('; '));
});

test('planted: worker exits non-zero', () => {
  const s = shop(() => partOrder());
  const [r] = s.go(`${PART} && ${TEST} && exit 3`);
  assert.equal(r!.accepted, false);
  assert.match(r!.failed!, /the worker exited 3/);
});

test('planted: an order whose acceptance was rewritten after it was sealed', () => {
  const s = shop(() => partOrder());
  const p = join(s.dir, '001-greeter.json');
  writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf8')), acceptance: ['true'] }));
  const [r] = s.go(`${PART} && ${TEST}`);
  assert.equal(r!.accepted, false);
  assert.match(r!.failed!, /not as the planner sealed it/);
});

test('planted: a custom part that passes is not offered back to the library', () => {
  const s = shop(() => partOrder());
  const [r] = s.go(`${PART} && ${TEST}`);
  assert.equal(r!.accepted, true, r!.refused?.join('; '));
  const cat = JSON.parse(readFileSync(join(s.root, 'intent', 'catalog', 'candidates.json'), 'utf8')) as { blocks: { name: string; candidate: { product: string } }[] };
  assert.deepEqual(cat.blocks.map((b) => [b.name, b.candidate.product]), [['greeter', 'prod']], 'a catalogue entry, as a candidate');
  const q = JSON.parse(readFileSync(join(s.root, 'intent', 'factory', 'queue', 'candidates', 'prod--greeter.json'), 'utf8')) as { mutation: { queued: boolean; command: string } };
  assert.deepEqual(q.mutation, { queued: true, command: 'node tools/mutation/run.ts greeter' }, 'and its mutation run queued');
});

test('planted: existing code checked with no worker is refused where it fails, never waved through', () => {
  const s = shop(() => partOrder());
  spawnSync('sh', ['-c', PART], { cwd: s.prod });
  const [r] = check(s.dir, s.prod, () => new Date(), [], { key: KEY, log: s.log });
  assert.equal(r!.accepted, false, 'a part with no tests stays refused');
  assert.equal(readLog(s.log, KEY).records[0]!.mode, 'check');
});
