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
import { mutantKey, occurrenceKeys, rule, type Mutant, type Ruling, type Verdict } from '../../tools/mutation/lib.ts';
import { blockHash, catalogue, check, codeDir, computeGaps, dependencies, exportNames, exportSignatures, publicFunctions, writeGaps, type CertRecord, type Roots } from '../src/certify.ts';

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

const git = (root: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};
const commit = (root: string) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'step');
};
const mutant = (line: number, lineText: string, replacement = '-'): Mutant => ({ id: String(line), line, column: 1, endLine: line, endColumn: 2, mutator: 'ArithmeticOperator', original: '+', replacement, lineText, prevText: '', nextText: '' });
const ADD = mutant(4, 'export function add(a: number, b: number): number { return a + b; }');
const TWICE = mutant(5, 'export const twice = (n: number): number => n * 2;', '/');
/** A mutation result in the runner's shape: what was killed and what survived, on files with this hash. */
const resultOf = (hash: string, killed: Mutant[], survivors: Mutant[]) => {
  const mutants = killed.length + survivors.length;
  return { block: 'demo', ranAt: '2026-12-01T00:00:00.000Z', mutants, killed: killed.length, timeout: 0, survived: survivors.length, noCoverage: 0, score: mutants ? Math.round((killed.length / mutants) * 10000) / 100 : 100, survivors, killedKeys: occurrenceKeys(killed), fingerprint: hash };
};
const ruling = (m: Mutant, by: string, judge: string, verdict: Verdict = 'equivalent'): Ruling => ({ block: 'demo', mutant: m, key: mutantKey(m), argument: 'no caller can tell', by, judge, verdict, status: rule(verdict, by, judge), at: '2026-12-01T00:00:00.000Z' });

/** A git tree holding one block, its dependency, a catalogue, a committed mutation result and a record that certifies it. */
interface Tree {
  root: string;
  roots: Roots;
  rec: CertRecord;
  save: (r?: CertRecord) => void;
  /** Writes a mutation result and the matching record, and commits the tree. */
  mutation: (result: ReturnType<typeof resultOf>, rulings?: Ruling[]) => void;
}
function tree(first: { killed: Mutant[]; survivors: Mutant[]; rulings?: Ruling[] } = { killed: [ADD, TWICE], survivors: [] }): Tree {
  const root = mkdtempSync(join(tmpdir(), 'zthr-certify-'));
  made.push(root);
  const intent = join(root, 'intent');
  const roots: Roots = { intent, control: join(root, 'control') };
  for (const d of ['blocks/demo', 'blocks/dep', 'catalog', 'eval/mutation', 'certification/records']) mkdirSync(join(intent, d), { recursive: true });
  mkdirSync(roots.control, { recursive: true });
  writeFileSync(join(intent, 'blocks/demo/index.ts'), DEMO);
  writeFileSync(join(intent, 'blocks/demo/demo.test.ts'), "import { test } from 'node:test';\ntest('adds', () => {});\n");
  writeFileSync(join(intent, 'blocks/dep/index.ts'), DEP);
  mkdirSync(join(intent, 'library/packages/lib/src'), { recursive: true });
  writeFileSync(join(intent, 'library/packages/lib/package.json'), JSON.stringify({ name: '@zthr/lib', main: 'src/index.ts', description: 'a packaged part' }));
  writeFileSync(join(intent, 'library/packages/lib/src/index.ts'), 'export const lib = (): number => 1;\n');
  copyFileSync(join(INTENT, 'certification/record.schema.json'), join(intent, 'certification/record.schema.json'));
  writeFileSync(join(intent, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/yaml': { version: '2.9.1', integrity: 'sha512-x' } } }));
  writeFileSync(
    join(intent, 'catalog/catalog.json'),
    JSON.stringify({
      blocks: [
        { name: 'demo', purpose: 'p', requires: ['dep'], tests: 1, home: 'intent/blocks/demo', contract: { exports: EXPORTS.map((name) => ({ name })) } },
        { name: 'dep', purpose: 'p', requires: [], tests: 0, home: 'intent/blocks/dep' },
        { name: 'lib', purpose: 'a packaged part', requires: [], tests: 0, home: 'intent/library/packages/lib' },
        { name: 'ghost', purpose: 'listed, never built', requires: [], tests: 0 },
      ],
    }),
  );
  writeFileSync(join(intent, 'catalog/top50.json'), JSON.stringify({ blocks: [{ name: 'Adding', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'demo: adding' } }, { name: 'Haunting', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'ghost: boo' } }] }));
  const hash = blockHash(join(intent, 'blocks/demo'));
  const initial = resultOf(hash, first.killed, first.survivors);
  writeFileSync(join(intent, 'eval/mutation/demo.json'), JSON.stringify(initial));
  if (first.rulings) {
    mkdirSync(join(intent, 'eval/mutation/equivalent'), { recursive: true });
    writeFileSync(join(intent, 'eval/mutation/equivalent/demo.json'), JSON.stringify({ rulings: first.rulings }));
  }
  const rec: CertRecord = {
    schema: 'zthr-block-cert/1',
    block: 'demo',
    home: 'intent/blocks/demo',
    commit: 'a'.repeat(40),
    hash: { algorithm: 'sha256-tree/1', value: hash },
    authors: [author],
    criteria: { contract: passed(), primarySource: { result: 'not-applicable', reason: 'claims no standard', checkedBy: certifier, evidence: ev('none') }, testsProven: passed(), noHandRolling: passed(), licence: passed(), security: passed() },
    mutation: { resultFile: 'eval/mutation/demo.json', score: initial.score, fingerprint: hash },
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
  git(root, 'init', '-q');
  commit(root);
  const mutation = (result: ReturnType<typeof resultOf>, rulings?: Ruling[]) => {
    writeFileSync(join(intent, 'eval/mutation/demo.json'), JSON.stringify(result));
    if (rulings) {
      mkdirSync(join(intent, 'eval/mutation/equivalent'), { recursive: true });
      writeFileSync(join(intent, 'eval/mutation/equivalent/demo.json'), JSON.stringify({ rulings }));
    }
    rec.mutation = { resultFile: 'eval/mutation/demo.json', score: result.score, fingerprint: result.fingerprint };
    save();
    commit(root);
  };
  return { root, roots, rec, save, mutation };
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
  assert.deepEqual(r.counts, { certified: 1, 'single-family': 0, failed: 0, unknown: 2, 'no-code': 1 });
  assert.equal(r.blocks.find((b) => b.name === 'lib')!.state, 'unknown', 'a packaged home with its main is code');
  assert.deepEqual(r.partsWithoutBlock.map((p) => p.name), ['Haunting']);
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

test('every surviving mutant covered by an accepted ruling passes the mutation criterion', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'deepseek-v4.1-flash')] });
  assert.deepEqual(check(roots).refusals, []);
});

test('planted: a surviving mutant with no ruling is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE] });
  refused(roots, /1 surviving mutant\(s\) with no accepted ruling, first at line 5/);
});

test('planted: a ruling forged with a judge of the same family is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [{ ...ruling(TWICE, 'claude-opus-4-5', 'claude-sonnet-4-5'), status: 'equivalent' }] });
  refused(roots, /a ruling marked equivalent that its mechanism would not accept/);
});

test('planted: a ruling edited after it was made is refused', () => {
  const r = ruling(TWICE, 'claude-opus-4-5', 'deepseek-v4.1-flash');
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [{ ...r, mutant: { ...r.mutant, replacement: '%' } }] });
  refused(roots, /a ruling's key does not match its mutant/);
});

test('planted: a ruling changed in the tree but not committed is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'deepseek-v4.1-flash')] });
  const p = join(roots.intent, 'eval/mutation/equivalent/demo.json');
  writeFileSync(p, `${readFileSync(p, 'utf8')}\n`);
  refused(roots, /equivalent\/demo\.json differs from its committed version/);
});

test('planted: a mutant the last result killed that survives now breaks the ratchet', () => {
  const { roots, rec, mutation } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'deepseek-v4.1-flash'), ruling(ADD, 'claude-opus-4-5', 'deepseek-v4.1-flash')] });
  mutation(resultOf(rec.hash.value, [], [ADD, TWICE]));
  refused(roots, /the ratchet does not hold: killed-now-survives line 4/);
});

test('planted: a result whose score does not match its counts is refused', () => {
  const { roots, rec, mutation } = tree({ killed: [ADD], survivors: [TWICE] });
  mutation({ ...resultOf(rec.hash.value, [ADD], [TWICE]), score: 100 });
  refused(roots, /the result states a score of 100; its counts give 50/);
});

test('planted: a result that drops survivors from its list is refused', () => {
  const { roots, rec, mutation } = tree({ killed: [ADD], survivors: [TWICE] });
  mutation({ ...resultOf(rec.hash.value, [ADD], [TWICE]), survivors: [] });
  refused(roots, /lists 0 survivors for 1 undetected mutants/);
});

test('planted: a mutation result changed in the tree but not committed is refused', () => {
  const { roots, rec } = tree();
  writeFileSync(join(roots.intent, 'eval/mutation/demo.json'), JSON.stringify({ ...resultOf(rec.hash.value, [ADD, TWICE], []), ranAt: '2026-12-02T00:00:00.000Z' }));
  refused(roots, /eval\/mutation\/demo\.json differs from its committed version/);
});

test('planted: a stale mutation result is refused', () => {
  const { root, roots, rec, save } = tree();
  writeFileSync(join(roots.intent, 'blocks/demo/notes.md'), 'more');
  const r = clone(rec);
  r.hash.value = blockHash(join(roots.intent, 'blocks/demo'));
  save(r);
  commit(root);
  refused(roots, /the mutation result is stale: it was taken on other files/);
});

test('planted: a score under a person\'s floor is refused, even with every survivor ruled', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'deepseek-v4.1-flash')] });
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ floors: { 'intent/blocks/demo/index.ts': 95 } }));
  refused(roots, /mutation score 50 is under the floor of 95/);
});

test('planted: a record whose score differs from the result file is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.mutation.score = 99;
  save(r);
  refused(roots, /record states a score of 99; the result file says 100/);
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
  const { roots, rec, mutation } = tree();
  writeFileSync(join(roots.intent, 'blocks/demo/extra.ts'), "import { parse } from 'left-pad';\nexport const x = parse;\n");
  rec.hash.value = blockHash(join(roots.intent, 'blocks/demo'));
  mutation(resultOf(rec.hash.value, [ADD, TWICE], []));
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

const editCatalogue = (roots: Roots, edit: (blocks: Record<string, unknown>[]) => void) => {
  const p = join(roots.intent, 'catalog/catalog.json');
  const cat = JSON.parse(readFileSync(p, 'utf8'));
  edit(cat.blocks);
  writeFileSync(p, JSON.stringify(cat));
};

test('a packaged part imported by its package name is a declared block dependency', () => {
  const { roots } = tree();
  const lib = catalogue(roots).find((b) => b.name === 'lib')!;
  writeFileSync(join(roots.intent, 'library/packages/lib/src/use.ts'), "import { problem } from '../../../../blocks/dep/index.ts';\nimport { parse } from '@zthr/demo';\nexport const p = [problem, parse];\n");
  const d = dependencies(roots, codeDir(roots, lib)!, lib);
  assert.deepEqual(d.blocks, ['dep']);
  assert.deepEqual(d.packages, ['@zthr/demo'], 'demo has no package.json, so its package name is not a block');
});

test('two entries of one name are told apart by home', () => {
  const { roots } = tree();
  editCatalogue(roots, (bs) => bs.push({ name: 'demo', purpose: 'a packaged part', requires: [], tests: 0, home: 'intent/library/packages/demo' }));
  mkdirSync(join(roots.intent, 'library/packages/demo/src'), { recursive: true });
  writeFileSync(join(roots.intent, 'library/packages/demo/package.json'), JSON.stringify({ name: '@zthr/demo', main: 'src/index.ts', description: 'a packaged part' }));
  writeFileSync(join(roots.intent, 'library/packages/demo/src/index.ts'), 'export const x = 1;\n');
  writeGaps(roots);
  const r = check(roots);
  assert.deepEqual(r.refusals, []);
  assert.deepEqual(r.blocks.filter((b) => b.name === 'demo').map((b) => [b.home, b.state]), [['intent/blocks/demo', 'certified'], ['intent/library/packages/demo', 'unknown']]);
});

test('planted: a home that does not exist is no-code', () => {
  const { roots } = tree();
  editCatalogue(roots, (bs) => (bs[2]!.home = 'intent/library/packages/nowhere'));
  refused(roots, /catalogue-gaps\.json differs/);
  assert.deepEqual(computeGaps(roots).blocks.find((b) => b.name === 'lib'), { name: 'lib', home: 'intent/library/packages/nowhere', why: 'intent/library/packages/nowhere does not exist' });
});

test('planted: a home whose package names another part is no-code', () => {
  const { roots } = tree();
  writeFileSync(join(roots.intent, 'library/packages/lib/package.json'), JSON.stringify({ name: '@zthr/other', main: 'src/index.ts', description: 'a packaged part' }));
  refused(roots, /catalogue-gaps\.json differs/);
  assert.match(computeGaps(roots).blocks.find((b) => b.name === 'lib')!.why, /names @zthr\/other, not @zthr\/lib/);
});

test('planted: a home whose package describes another part is no-code', () => {
  const { roots } = tree();
  writeFileSync(join(roots.intent, 'library/packages/lib/package.json'), JSON.stringify({ name: '@zthr/lib', main: 'src/index.ts', description: 'something else' }));
  refused(roots, /catalogue-gaps\.json differs/);
  assert.match(computeGaps(roots).blocks.find((b) => b.name === 'lib')!.why, /describes another part/);
});

test('planted: a home that leaves the intent folder is no-code', () => {
  const { roots } = tree();
  editCatalogue(roots, (bs) => (bs[2]!.home = 'intent/../../etc'));
  assert.match(computeGaps(roots).blocks.find((b) => b.name === 'lib')!.why, /outside the intent folder/);
});

test('planted: two records for one entry are refused', () => {
  const { roots, rec } = tree();
  writeFileSync(join(roots.intent, 'certification/records/demo-again.json'), JSON.stringify(rec));
  refused(roots, /more than one record for demo@intent\/blocks\/demo/);
});

test('planted: a record for another home of the same name is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), home: 'intent/library/packages/demo' });
  refused(roots, /demo: a record for a block with no code in the catalogue/);
});

test('the gauge passes on this tree, and counts every catalogue entry once', () => {
  const r = spawnSync(process.execPath, ['src/cli.ts', 'certify', 'check', '--json'], { cwd: INTENT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout) as ReturnType<typeof check>;
  const cat = JSON.parse(readFileSync(join(INTENT, 'catalog/catalog.json'), 'utf8')) as { blocks: unknown[] };
  assert.equal(Object.values(out.counts).reduce((a, b) => a + b, 0), cat.blocks.length);
});
