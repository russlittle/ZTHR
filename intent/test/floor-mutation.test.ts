import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  LIBRARY,
  SETUP_HOLDS,
  TYPECHECK,
  floorDir,
  lockedOrder,
  partAcceptance,
  plan,
  planPackage,
  refusedLines,
  routing,
  run,
  runLocked,
  sealOf,
  shipCheck,
  type BomLine,
  type Order,
  type SetupView,
} from '../src/floor.ts';

const line = (find: number, part: string, source: BomLine['source'], extra: Partial<BomLine> = {}): BomLine => ({
  find,
  part,
  source,
  balloons: [],
  journeys: [],
  ...extra,
});

test('floor constants, refusedLines, and plan with setup', () => {
  assert.equal(partAcceptance('p-1'), 'ACCEPTANCE=strict node --test measurement/acceptance/parts/p-1.test.ts');
  assert.equal(SETUP_HOLDS, 'node measurement/acceptance/run.ts');
  assert.equal(LIBRARY, '../intent/blocks');
  assert.equal(TYPECHECK, 'npx --prefix ../intent tsc --noEmit -p .');

  const setup: SetupView = {
    setup: 'abc123',
    parts: new Map([
      [1, { id: 'p1', criteria: 2 }],
      [2, { id: 'p2', criteria: 0 }],
    ]),
  };
  const l1 = line(1, 'Audit', 'stock', { library: ['audit'], gives: 'immutable log' });
  const l2 = line(2, 'No criteria', 'make: new');
  const l3 = line(3, 'Missing', 'make: new');
  assert.deepEqual(refusedLines([l1, l2, l3], setup).map((l) => l.find), [2, 3]);

  const orders = plan([l1, l2, l3], { pilot: false, library: '/custom/lib', setup });
  assert.equal(orders.length, 2);
  assert.equal(orders[0]!.kind, 'scaffold');
  assert.equal(orders[0]!.acceptance[0], SETUP_HOLDS);
  assert.deepEqual(orders[0]!.measurement, { setup: 'abc123', part: '000-scaffold', criteria: 0 });
  assert.equal(orders[1]!.id, '001-audit');
  assert.match(orders[1]!.prompt, /It gives: immutable log\./);
  assert.match(orders[1]!.prompt, /baseline does/);
  assert.match(orders[1]!.prompt, /Build from the library blocks: audit\./);
  assert.ok(orders[1]!.acceptance.includes(SETUP_HOLDS));
  assert.ok(orders[1]!.acceptance.includes(partAcceptance('p1')));
  assert.deepEqual(orders[1]!.measurement, { setup: 'abc123', part: 'p1', criteria: 2 });

  const pic = routing(orders);
  assert.match(pic, /1 order/);
  assert.match(pic, /Wire standard assemblies<br><small>1 orders/);
});

test('lockedOrder maps scaffold, wire, make-part, and returns null for library orders', () => {
  const setup: SetupView = {
    setup: 's1',
    parts: new Map([
      [1, { id: 'p-wire', criteria: 1 }],
      [2, { id: 'p-ext', criteria: 1 }],
      [3, { id: 'p-blk', criteria: 1 }],
      [4, { id: 'p-part', criteria: 1 }],
    ]),
  };
  const orders = plan(
    [
      line(1, 'Wire A', 'stock', { library: ['audit'] }),
      line(2, 'Ext B', 'modify', { library: ['docparse'] }),
      line(3, 'Make C', 'make: catalogued'),
      line(4, 'Part D', 'make: new'),
    ],
    { pilot: false, setup },
  );

  const l0 = lockedOrder(orders[0]!, 'datum-1')!;
  assert.equal(l0.id, '000-scaffold');
  assert.deepEqual(l0.part, ['src/app/index.ts']);
  assert.deepEqual(l0.tests, ['src/app/index.test.ts']);
  assert.ok(!l0.mayEdit.includes('tsconfig.json'));
  assert.equal(l0.acceptance?.length, 1);

  const l1 = lockedOrder(orders[1]!, 'datum-1')!;
  assert.deepEqual(l1.part, ['src/wiring/wire-a.ts']);
  assert.deepEqual(l1.mayEdit, ['src/wiring/wire-a.ts', 'src/wiring/wire-a.test.ts']);
  assert.deepEqual(l1.tests, ['measurement/acceptance/parts/p-wire.test.ts']);
  assert.equal(l1.acceptance?.length, 2);

  assert.equal(lockedOrder(orders[2]!, 'datum-1'), null);
  assert.equal(lockedOrder(orders[3]!, 'datum-1'), null);

  const l4 = lockedOrder(orders[4]!, 'datum-1')!;
  assert.deepEqual(l4.part, ['src/parts/part-d/index.ts']);
  assert.deepEqual(l4.mayEdit, ['src/parts/part-d/']);
});

test('planPackage refuses released package without setup and run refuses non-pilot or measurement orders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-mut-'));
  const pkg = join(dir, 'pkg');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'build-manifest.json'), JSON.stringify({ lines: [line(1, 'A', 'make: new')] }));
  writeFileSync(join(pkg, 'manifest.json'), JSON.stringify({ title: 'App', revision: 2, ready: true }));

  assert.throws(() => planPackage(pkg, join(dir, 'build'), false), /carries no locked measurement setup/);

  const build = join(dir, 'pilot-build');
  const orders = planPackage(pkg, build, true);
  assert.equal(orders[0]!.pilot, true);
  const routingMd = readFileSync(join(build, 'routing.md'), 'utf8');
  assert.match(routingMd, /# Routing: App, revision 2 \(pilot\)/);
  assert.match(routingMd, /No locked measurement setup: a pilot/);

  const ordDir = join(dir, 'ord');
  mkdirSync(ordDir, { recursive: true });
  const nonPilotNoMeas: Order = { ...orders[0]!, pilot: false };
  const withMeas: Order = { ...orders[1]!, after: [], measurement: { setup: 'x', part: 'p', criteria: 1 } };
  writeFileSync(join(ordDir, `${nonPilotNoMeas.id}.json`), JSON.stringify(nonPilotNoMeas));
  writeFileSync(join(ordDir, `${withMeas.id}.json`), JSON.stringify(withMeas));
  const res = run(ordDir, build, 'true');
  assert.equal(res[0]!.accepted, false);
  assert.match(res[0]!.failed!, /not defined in a locked measurement setup/);
  assert.equal(res[1]!.accepted, false);
  assert.match(res[1]!.failed!, /judged by the locked floor/);
});

test('sealOf, shipCheck, and runLocked refuse missing build, empty orders, pilot, and tampered seals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-seal-'));
  const build = join(dir, 'build');
  mkdirSync(build, { recursive: true });
  assert.equal((await shipCheck(build, [])).ok, false);
  assert.match((await shipCheck(build, [])).why[0]!, /no locked build record/);

  const fd = floorDir(build);
  mkdirSync(join(fd, 'orders'), { recursive: true });
  writeFileSync(join(fd, 'build.json'), JSON.stringify({ setup: 's1', status: 'draft', pilot: true, datum: 'd1', orders: [] }));
  const h1 = sealOf(build);
  assert.match(h1, /^[0-9a-f]{64}$/);
  writeFileSync(join(fd, 'orders', '000-scaffold.json'), JSON.stringify({ id: '000-scaffold', after: [], measurement: { setup: 'other' } }));
  const h2 = sealOf(build);
  assert.notEqual(h1, h2);

  const s = await shipCheck(build, []);
  assert.equal(s.ok, false);
  assert.ok(s.why.some((w) => /never sealed/.test(w)));
  assert.ok(s.why.some((w) => /no orders/.test(w)));
  assert.ok(s.why.some((w) => /pilot build/.test(w)));
  assert.ok(s.why.some((w) => /not the locked one/.test(w)));

  // Broken log (corrupted JSON / invalid signature)
  writeFileSync(join(fd, 'log.jsonl'), 'not-json\n');
  const sBroken = await shipCheck(build, []);
  assert.equal(sBroken.ok, false);
  assert.ok(sBroken.why.some((w) => /does not hold/.test(w)));

  const rlBroken = await runLocked(build, async () => {}, {
    signer: () => ({ by: 'floor', signature: 'sig' }),
    keys: [],
  });
  assert.equal(rlBroken.length, 0);
});
