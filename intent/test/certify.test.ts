/**
 * The certification gauge refuses every record that claims more than its evidence shows. Each planted test builds a
 * small tree with one block that a clean record certifies, plants one defect in the evidence, and requires the gauge
 * to refuse it; the clean tree must pass, so a gauge that refuses everything fails here too.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { blockHash, check, computeGaps, exportNames, exportSignatures, publicFunctions, writeGaps, type CertRecord, type Roots } from '../src/certify.ts';

const INTENT = new URL('..', import.meta.url).pathname;
const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const DEMO = `import type { Problem } from '../dep/index.ts';
export interface Box { readonly n: number }
export class Oops extends Error {}
export function add(a: number, b: number): number { return a + b; }
export const twice = (n: number): number => n * 2;
export const LIMIT = 10;
export class Counter {
  private n = 0;
  bump(): number { return ++this.n; }
  #hidden(): void {}
  private secret(): void {}
}
export type P = Problem;
`;
const DEP = `export interface Problem { readonly path: string }\nexport const problem = (path: string): Problem => ({ path });\n`;
const FNS = ['Counter.bump', 'add', 'twice'];
const EXPORTS = ['Box', 'Counter', 'LIMIT', 'Oops', 'P', 'add', 'twice'];

const run = (model: string, runId: string) => ({ model, runId });
const author = run('claude-opus-4-5', 'author-1');
const certifier = run('claude-sonnet-4-5', 'cert-1');
const ev = (text: string) => [{ kind: 'command', command: 'node --test blocks/demo/demo.test.ts', output: text }];
const passed = (by = certifier) => ({ result: 'pass' as const, checkedBy: by, evidence: ev('ok') });

/** A tree holding one block, its dependency, a catalogue, a floor, a mutation result and a record that certifies it. */
function tree(): { roots: Roots; rec: CertRecord; save: (r?: CertRecord) => void } {
  const root = mkdtempSync(join(tmpdir(), 'zthr-certify-'));
  made.push(root);
  const intent = join(root, 'intent');
  const roots: Roots = { intent, control: join(root, 'control') };
  for (const d of ['blocks/demo', 'blocks/dep', 'catalog', 'eval/mutation', 'certification/records']) mkdirSync(join(intent, d), { recursive: true });
  mkdirSync(roots.control, { recursive: true });
  writeFileSync(join(intent, 'blocks/demo/index.ts'), DEMO);
  writeFileSync(join(intent, 'blocks/demo/demo.test.ts'), "import { test } from 'node:test';\ntest('adds', () => {});\n");
  writeFileSync(join(intent, 'blocks/dep/index.ts'), DEP);
  copyFileSync(join(INTENT, 'certification/record.schema.json'), join(intent, 'certification/record.schema.json'));
  writeFileSync(join(intent, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/yaml': { version: '2.9.1', integrity: 'sha512-x' } } }));
  writeFileSync(
    join(intent, 'catalog/catalog.json'),
    JSON.stringify({
      blocks: [
        { name: 'demo', purpose: 'p', requires: ['dep'], tests: 1, home: 'intent/blocks/demo', contract: { exports: EXPORTS.map((name) => ({ name })) } },
        { name: 'dep', purpose: 'p', requires: [], tests: 0, home: 'intent/blocks/dep' },
        { name: 'ghost', purpose: 'listed, never built', requires: [], tests: 0 },
      ],
    }),
  );
  writeFileSync(join(intent, 'catalog/top50.json'), JSON.stringify({ blocks: [{ name: 'Adding', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'demo: adding' } }, { name: 'Haunting', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'ghost: boo' } }] }));
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ floors: { 'intent/blocks/demo/index.ts': 80 } }));
  const hash = blockHash(join(intent, 'blocks/demo'));
  writeFileSync(join(intent, 'eval/mutation/demo.json'), JSON.stringify({ block: 'demo', score: 90, fingerprint: hash }));
  const rec: CertRecord = {
    schema: 'zthr-block-cert/1',
    block: 'demo',
    commit: 'a'.repeat(40),
    hash: { algorithm: 'sha256-tree/1', value: hash },
    authors: [author],
    criteria: { contract: passed(), primarySource: { result: 'not-applicable', reason: 'claims no standard', checkedBy: certifier, evidence: ev('none') }, testsProven: passed(), noHandRolling: passed(), licence: passed(), security: passed() },
    mutation: { resultFile: 'eval/mutation/demo.json', score: 90, fingerprint: hash },
    plants: FNS.map((fn) => ({ function: fn, defect: `off by one in ${fn}`, patch: '-a\n+b', designedBy: certifier, caught: true, evidence: ev('1 failing') })),
    reviewers: [
      { model: 'claude-sonnet-4-5', family: 'anthropic', runId: 'rev-a', verdict: 'pass', evidence: ev('pass') },
      { model: 'deepseek-ai/deepseek-v4.1-flash-maas', family: 'deepseek', runId: 'rev-b', verdict: 'pass', evidence: ev('pass') },
    ],
    state: 'certified',
  };
  const save = (r: CertRecord = rec) => writeFileSync(join(intent, 'certification/records/demo.json'), JSON.stringify(r));
  save();
  writeGaps(roots);
  return { roots, rec, save };
}

const refused = (roots: Roots, why: RegExp) => {
  const r = check(roots);
  assert.equal(r.ok, false, 'the gauge must refuse');
  assert.ok(r.refusals.some((x) => why.test(x)), `expected a refusal matching ${why}; got:\n${r.refusals.join('\n')}`);
  return r;
};
const clone = (r: CertRecord): CertRecord => JSON.parse(JSON.stringify(r));

test('a clean record certifies, and every state is counted', () => {
  const { roots } = tree();
  const r = check(roots);
  assert.deepEqual(r.refusals, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { certified: 1, 'single-family': 0, failed: 0, unknown: 1, 'no-code': 1 });
  assert.equal(r.blocks.find((b) => b.name === 'dep')!.state, 'unknown', 'a block with no record is unknown');
  assert.equal(r.blocks.find((b) => b.name === 'ghost')!.state, 'no-code');
});

test('exports and public functions are read from the code', () => {
  const { roots } = tree();
  const f = join(roots.intent, 'blocks/demo/index.ts');
  assert.deepEqual(exportNames(f), EXPORTS);
  assert.deepEqual(publicFunctions(f), FNS);
});

test('exports are listed with their declared types, for drafting a contract', () => {
  const { roots } = tree();
  const sigs = exportSignatures(join(roots.intent, 'blocks/demo/index.ts'));
  assert.deepEqual(sigs.map((s) => s.name), EXPORTS);
  const by = Object.fromEntries(sigs.map((s) => [s.name, s]));
  assert.equal(by.add!.signature, 'function add(a: number, b: number): number');
  assert.equal(by.twice!.signature, 'twice: (n: number): number =>');
  assert.equal(by.Counter!.signature, 'class Counter { bump(): number }');
  assert.equal(by.Box!.kind, 'interface');
});

test('the block hash is the mutation fingerprint, and changes with any file', () => {
  const { roots } = tree();
  const dir = join(roots.intent, 'blocks/demo');
  const before = blockHash(dir);
  assert.match(before, /^[0-9a-f]{64}$/);
  writeFileSync(join(dir, 'notes.md'), 'x');
  assert.notEqual(blockHash(dir), before);
});

test('catalogue gaps are computed: entries and parts with no code', () => {
  const { roots } = tree();
  const g = computeGaps(roots);
  assert.deepEqual(g.blocks, [{ name: 'ghost', home: null, why: 'the entry declares no home' }]);
  assert.deepEqual(g.parts.map((p) => p.name), ['Haunting']);
  assert.deepEqual(g.counts, { blocks: 1, parts: 1 });
});

test('an honest single-family record is counted as single-family', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1] = { model: 'claude-opus-4-5', family: 'anthropic', runId: 'rev-c', verdict: 'pass', evidence: ev('pass') };
  r.state = 'single-family';
  save(r);
  const out = check(roots);
  assert.deepEqual(out.refusals, []);
  assert.equal(out.counts['single-family'], 1);
});

test('planted: an Opus and Sonnet pair claimed as certified is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1] = { model: 'claude-opus-4-5', family: 'anthropic', runId: 'rev-c', verdict: 'pass', evidence: ev('pass') };
  save(r);
  refused(roots, /says certified; the evidence shows single-family/);
});

test('planted: a public function with no planted defect is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants = r.plants.filter((p) => p.function !== 'Counter.bump');
  save(r);
  refused(roots, /no caught planted defect, designed by a non-author, for Counter\.bump/);
});

test('planted: a planted defect the tests did not catch is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[0]!.caught = false;
  save(r);
  refused(roots, /evidence shows failed.*was not caught/);
});

test('planted: a planted defect designed by the author does not count', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants = r.plants.map((p) => ({ ...p, designedBy: author }));
  save(r);
  refused(roots, /no caught planted defect, designed by a non-author/);
});

test('planted: a mutation score under the floor is refused', () => {
  const { roots, rec, save } = tree();
  writeFileSync(join(roots.intent, 'eval/mutation/demo.json'), JSON.stringify({ block: 'demo', score: 79.9, fingerprint: rec.hash.value }));
  const r = clone(rec);
  r.mutation.score = 79.9;
  save(r);
  refused(roots, /mutation score 79\.9 is under the floor of 80/);
});

test('planted: a block with no floor is refused', () => {
  const { roots } = tree();
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ floors: {} }));
  refused(roots, /no floor for intent\/blocks\/demo\/index\.ts/);
});

test('planted: a mutation result taken on other files is refused', () => {
  const { roots, rec, save } = tree();
  writeFileSync(join(roots.intent, 'eval/mutation/demo.json'), JSON.stringify({ block: 'demo', score: 90, fingerprint: 'f'.repeat(64) }));
  const r = clone(rec);
  r.mutation.fingerprint = 'f'.repeat(64);
  save(r);
  refused(roots, /mutation result was taken on other files/);
});

test('planted: a record whose score differs from the result file is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.mutation.score = 99;
  save(r);
  refused(roots, /record states a score of 99; the result file says 90/);
});

test('planted: a block changed after its record is refused as stale', () => {
  const { roots } = tree();
  writeFileSync(join(roots.intent, 'blocks/demo/index.ts'), DEMO.replace('a + b', 'a - b'));
  refused(roots, /the record was made on files hashing/);
});

test('planted: a record that does not match the schema is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec) as unknown as Record<string, unknown>;
  delete r.reviewers;
  save(r as unknown as CertRecord);
  refused(roots, /record is not valid: reviewers is required/);
});

test('planted: a passing criterion with no evidence is refused by the schema', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.criteria.security = { result: 'pass', checkedBy: certifier, evidence: [] };
  save(r);
  refused(roots, /record is not valid: criteria\.security\.evidence/);
});

test('planted: a dispatched review with no result is unknown, not a pass', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1]!.verdict = null;
  r.reviewers[1]!.evidence = [];
  save(r);
  refused(roots, /evidence shows unknown.*rev-b was dispatched and has no result/);
});

test('planted: a reviewer who authored the block does not count', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1] = { model: 'deepseek-ai/deepseek-v4.1-flash-maas', family: 'deepseek', runId: 'author-1', verdict: 'pass', evidence: ev('pass') };
  r.authors = [author, { model: 'deepseek-ai/deepseek-v4.1-flash-maas', runId: 'author-1' }];
  save(r);
  refused(roots, /author-1 reviewed and authored the block/);
});

test('planted: a stated family that contradicts the model id is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1] = { model: 'claude-opus-4-5', family: 'deepseek', runId: 'rev-c', verdict: 'pass', evidence: ev('pass') };
  save(r);
  refused(roots, /rev-c states family deepseek; its model claude-opus-4-5 is anthropic/);
});

test('planted: a model id that names no family does not count as a second family', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.reviewers[1] = { model: 'mystery-7b', family: 'mystery', runId: 'rev-d', verdict: 'pass', evidence: ev('pass') };
  save(r);
  refused(roots, /model mystery-7b names no known family/);
});

test('planted: a contract that differs from the exports is refused', () => {
  const { roots } = tree();
  const p = join(roots.intent, 'catalog/catalog.json');
  const cat = JSON.parse(readFileSync(p, 'utf8'));
  cat.blocks[0].contract.exports = cat.blocks[0].contract.exports.filter((e: { name: string }) => e.name !== 'twice');
  writeFileSync(p, JSON.stringify(cat));
  refused(roots, /contract and code differ: not in the contract \[twice\]/);
});

test('planted: an undeclared block dependency is refused', () => {
  const { roots } = tree();
  const p = join(roots.intent, 'catalog/catalog.json');
  const cat = JSON.parse(readFileSync(p, 'utf8'));
  cat.blocks[0].requires = [];
  writeFileSync(p, JSON.stringify(cat));
  refused(roots, /imports blocks not in requires: dep/);
});

test('planted: a third-party package not pinned in the lockfile is refused', () => {
  const { roots, rec, save } = tree();
  writeFileSync(join(roots.intent, 'blocks/demo/extra.ts'), "import { parse } from 'left-pad';\nexport const x = parse;\n");
  const hash = blockHash(join(roots.intent, 'blocks/demo'));
  writeFileSync(join(roots.intent, 'eval/mutation/demo.json'), JSON.stringify({ block: 'demo', score: 90, fingerprint: hash }));
  const r = clone(rec);
  r.hash.value = hash;
  r.mutation.fingerprint = hash;
  save(r);
  refused(roots, /not pinned in package-lock\.json: left-pad/);
});

test('planted: a criterion recorded as failed cannot be certified', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.criteria.primarySource = { result: 'fail', reason: 'RFC 6238 §4.2 MUST not tested', checkedBy: certifier, evidence: ev('missing') };
  save(r);
  refused(roots, /evidence shows failed.*RFC 6238/);
});

test('planted: a hand-edited catalogue-gaps.json is refused', () => {
  const { roots } = tree();
  const p = join(roots.intent, 'certification/catalogue-gaps.json');
  const g = JSON.parse(readFileSync(p, 'utf8'));
  g.blocks = [];
  writeFileSync(p, `${JSON.stringify(g, null, 2)}\n`);
  refused(roots, /catalogue-gaps\.json differs/);
});

test('planted: a record for a catalogue entry with no code is refused', () => {
  const { roots, rec } = tree();
  writeFileSync(join(roots.intent, 'certification/records/ghost.json'), JSON.stringify({ ...rec, block: 'ghost' }));
  refused(roots, /ghost: a record for a block with no code/);
});

test('the gauge passes on this tree, and counts every catalogue entry once', () => {
  const r = spawnSync(process.execPath, ['src/cli.ts', 'certify', 'check', '--json'], { cwd: INTENT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout) as ReturnType<typeof check>;
  const cat = JSON.parse(readFileSync(join(INTENT, 'catalog/catalog.json'), 'utf8')) as { blocks: unknown[] };
  assert.equal(Object.values(out.counts).reduce((a, b) => a + b, 0), cat.blocks.length);
});
