import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { plan, routing, run, type BomLine, type Order } from '../src/floor.ts';

const line = (find: number, part: string, source: BomLine['source'], extra: Partial<BomLine> = {}): BomLine => ({ find, part, source, balloons: [], journeys: [], ...extra });

test('routing follows make or buy: wire the standard, build extended and catalogued parts as library blocks, make the custom in the product', () => {
  const all = plan([line(1, 'Audit log', 'stock', { library: ['audit'] }), line(2, 'Essay intake', 'modify', { library: ['docparse'] }), line(3, 'Model panel', 'make: catalogued'), line(4, 'Blind matching', 'make: new', { balloons: [41], journeys: ['each-request-is-matched'] })], { pilot: false });
  assert.deepEqual(all.map((x) => x.kind), ['scaffold', 'wire', 'extend-block', 'make-block', 'make-part']);
  const o = all.slice(1);
  assert.deepEqual(o[1]!.mayEdit, ['../intent/blocks/docparse/**'], 'an extension goes back to the library');
  assert.ok(o[1]!.acceptance.includes('(cd ../intent/blocks/../.. && node tools/mutation/run.ts docparse)'), 'and is held to its mutation floor, run from the repository root');
  assert.deepEqual(o[3]!.mayEdit, ['src/parts/blind-matching/**']);
  assert.ok(o[3]!.acceptance.includes('intent floor journey tests/journeys/each-request-is-matched.ts'), 'the package journeys decide');
  assert.match(o[3]!.prompt, /balloons 41/);
  assert.ok(o.every((x) => !x.mayEdit.some((m) => m.startsWith('tests/'))), 'no order may change the journeys it is judged by');
});

test('everything a part uses is built before it, and a cycle cannot stall the plan', () => {
  const o = plan([line(1, 'Review', 'make: new', { uses: ['Panel'] }), line(2, 'Panel', 'make: new', { uses: ['Review'] }), line(3, 'Award', 'make: new', { uses: ['Review'] })], { pilot: false }).slice(1);
  assert.equal(o.length, 3);
  const at = (p: string) => o.findIndex((x) => x.part === p);
  assert.ok(at('Review') < at('Award'));
  assert.deepEqual(o.find((x) => x.part === 'Award')!.after, ['000-scaffold', o.find((x) => x.part === 'Review')!.id]);
});

test('a package not signed and released plans as a pilot, and every order says nothing from it ships', () => {
  const o = plan([line(1, 'X', 'make: new')], { pilot: true });
  assert.equal(o[0]!.pilot, true);
  assert.match(o[0]!.prompt, /^PILOT BUILD/);
  assert.match(routing(o), /flowchart LR/);
});

test('the floor runs only orders whose prerequisites are accepted, judges by the acceptance command, and never takes a worker at its word', () => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-'));
  const orders = join(dir, 'orders');
  mkdirSync(orders);
  const base = plan([line(1, 'A', 'make: new'), line(2, 'B', 'make: new', { uses: ['A'] })], { pilot: true }).slice(1);
  const a: Order = { ...base[0]!, after: [], acceptance: ['test -f built-a'] };
  const b: Order = { ...base[1]!, after: [a.id], acceptance: ['true'] };
  for (const o of [a, b]) writeFileSync(join(orders, `${o.id}.json`), JSON.stringify(o));
  assert.deepEqual(run(orders, dir, null).map((r) => r.failed), ['no worker: dry run'], 'a dry run hands out only what is ready');
  const liar = run(orders, dir, 'echo done');
  assert.deepEqual(liar.map((r) => [r.order, r.accepted]), [[a.id, false]], 'saying it is done is not done, and B waits on A');
  const honest = run(orders, dir, 'touch built-a');
  assert.deepEqual(honest.map((r) => [r.order, r.accepted]), [[a.id, true], [b.id, true]]);
  assert.equal(readFileSync(join(dir, 'floor.log.jsonl'), 'utf8').trim().split('\n').length, 3, 'every attempt is logged');
  assert.deepEqual(run(orders, dir, 'touch built-a'), [], 'accepted orders are not run again');
  assert.deepEqual(run(orders, mkdtempSync(join(tmpdir(), 'floor-only-')), 'true', () => new Date(), [b.id]), [], 'with --only, an order runs only when named and ready');
});

test('planted: a journey skeleton is not implemented, however much it says in comments; an export outside comments is', async () => {
  const { implemented } = await import('../src/floor.ts');
  assert.equal(implemented('// export async function walk(app, ctx) {\n//   ctx.forbid("x");\n// }\n'), false);
  assert.equal(implemented('/* export const walk = 1 */\n'), false);
  assert.equal(implemented('import x from "y";\nexport async function walk(app: unknown) {}\n'), true);
  const o = plan([line(1, 'Blind matching', 'make: new', { journeys: ['each-request-is-matched'] })], { pilot: false }).slice(1);
  assert.ok(o[0]!.acceptance.includes('intent floor journey tests/journeys/each-request-is-matched.ts'));
  assert.ok(!o[0]!.acceptance.some((a) => a.startsWith('node --test tests/journeys')), 'a test run of a skeleton passes on nothing, so it is never the gate');
});

test('the product skeleton is the first order, and every other order waits for it', () => {
  const o = plan([line(2, 'B', 'make: new'), line(1, 'A', 'stock', { library: ['audit'] })], { pilot: false });
  assert.equal(o[0]!.kind, 'scaffold');
  assert.deepEqual(o[0]!.after, []);
  assert.ok(o.slice(1).every((x) => x.after.includes('000-scaffold')));
  assert.ok(o[0]!.mayEdit.includes('src/journeys/index.ts'), 'the skeleton is where journeys are exported from');
});

test('planning a package puts its journeys in the product, where the orders are judged by them', async () => {
  const { planPackage } = await import('../src/floor.ts');
  const dir = mkdtempSync(join(tmpdir(), 'floor-pkg-'));
  const pkg = join(dir, 'package');
  mkdirSync(join(pkg, 'tests', 'journeys'), { recursive: true });
  writeFileSync(join(pkg, 'build-manifest.json'), JSON.stringify({ lines: [line(1, 'Blind matching', 'make: new', { journeys: ['each-request-is-matched'] })] }));
  writeFileSync(join(pkg, 'manifest.json'), JSON.stringify({ title: 'T', revision: 1, ready: false }));
  writeFileSync(join(pkg, 'tests', 'journeys', 'each-request-is-matched.ts'), '// skeleton\n');
  const orders = planPackage(pkg, join(dir, 'build'), false);
  assert.equal(orders[0]!.pilot, true, 'a package that is not ready plans as a pilot');
  assert.equal(readFileSync(join(dir, 'build', 'tests', 'journeys', 'each-request-is-matched.ts'), 'utf8'), '// skeleton\n');
  assert.ok(orders.every((o) => !o.mayEdit.some((m) => m.startsWith('tests/'))));
  writeFileSync(join(dir, 'build', 'orders', '099-renumbered-away.json'), '{}');
  planPackage(pkg, join(dir, 'build'), false);
  assert.deepEqual(readdirSync(join(dir, 'build', 'orders')).sort(), orders.map((o) => `${o.id}.json`).sort(), 'planning again leaves only the orders of the new plan');
});

test('a journey counts as implemented in the product: same name under src/journeys, exported from its index; the package skeleton stays untouched', async () => {
  const { journeyImplemented } = await import('../src/floor.ts');
  const dir = mkdtempSync(join(tmpdir(), 'floor-j-'));
  mkdirSync(join(dir, 'tests', 'journeys'), { recursive: true });
  mkdirSync(join(dir, 'src', 'journeys'), { recursive: true });
  writeFileSync(join(dir, 'tests', 'journeys', 'walk.ts'), '// export async function walk(app, ctx) {}\n');
  writeFileSync(join(dir, 'src', 'journeys', 'index.ts'), 'export const journeys = {};\n');
  assert.equal(journeyImplemented(dir, 'tests/journeys/walk.ts'), false, 'a skeleton alone');
  writeFileSync(join(dir, 'src', 'journeys', 'walk.ts'), '// export async function walk() {}\n');
  writeFileSync(join(dir, 'src', 'journeys', 'index.ts'), "export { walk } from './walk.ts';\n");
  assert.equal(journeyImplemented(dir, 'tests/journeys/walk.ts'), false, 'an implementation that is itself a skeleton');
  writeFileSync(join(dir, 'src', 'journeys', 'walk.ts'), 'export async function walk() {}\n');
  writeFileSync(join(dir, 'src', 'journeys', 'index.ts'), "// export { walk } from './walk.ts';\nexport const journeys = {};\n");
  assert.equal(journeyImplemented(dir, 'tests/journeys/walk.ts'), false, 'implemented but not exported from the index');
  writeFileSync(join(dir, 'src', 'journeys', 'index.ts'), "export { walk } from './walk.ts';\n");
  assert.equal(journeyImplemented(dir, 'tests/journeys/walk.ts'), true);
  assert.equal(journeyImplemented(dir, 'tests/journeys/other.ts'), false, 'another journey is not');
});

test('an acceptance command that starts with intent runs the factory command line, wherever it is installed', async () => {
  const { withIntent } = await import('../src/floor.ts');
  assert.equal(withIntent('intent floor journey tests/journeys/x.ts', '/f/cli.ts'), 'node "/f/cli.ts" floor journey tests/journeys/x.ts');
  assert.equal(withIntent('npx --prefix ../intent tsc --noEmit -p .', '/f/cli.ts'), 'npx --prefix ../intent tsc --noEmit -p .');
  assert.equal(withIntent('intentional', '/f/cli.ts'), 'intentional');
});
