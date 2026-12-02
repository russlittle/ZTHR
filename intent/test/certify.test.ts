/**
 * The certification gauge refuses every record that claims more than its evidence shows. Each planted test builds a
 * small git tree with one block that a clean record certifies, with real tests, real plants, a keyed ledger of reviews
 * and a mutation runner stand-in, then plants one defect in the evidence and requires the gauge to refuse it. The clean
 * tree must certify, so a gauge that refuses everything fails here too.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, sign as edSign, type KeyObject } from 'node:crypto';
import { armor } from '../src/agents/armor.ts';
import { parseKey, signedData, sshString, unarmor } from '../src/governance/sshsig.ts';
import { CERT_NAMESPACE, certReviewMessage, localCertSigner, repoId, reviewHash } from '../src/agents/cert-signer.ts';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { identityHash, mutantKey, occurrenceKeys, type BlockResult, type Mutant, type Ruling, type Verdict } from '../../tools/mutation/lib.ts';
import { append, ledgerOf, log, type Ledger, type ReviewRecord, type Session } from '../src/agents/ledger.ts';
import { call, type Context } from '../src/agents/tools.ts';
import { blockHash, catalogue, certChange, check, closureHash, codeDir, computeGaps, dependencies, exportNames, exportSignatures, publicFunctions, surface, writeGaps, type CertRecord, type Roots } from '../src/certify.ts';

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
const DEMO_TEST = `import { test } from 'node:test';
import { eq } from '../../test/helper.ts';
import { add, twice, Counter } from './index.ts';
test('adds', () => eq(add(2, 3), 5));
test('doubles', () => eq(twice(4), 8));
test('counts', () => { const c = new Counter(); c.bump(); eq(c.bump(), 2); });
`;
const HELPER = `import assert from 'node:assert/strict';\nexport const eq = (a: unknown, b: unknown) => assert.equal(a, b);\n`;
const YAML_TYPES = `import type { Document } from 'yaml';\nexport type Doc = Document;\n`;
const LIB = 'export const lib = (): number => 1;\n';
const LIB_TEST = "import { expect, it } from 'vitest';\nimport { lib } from '@zthr/lib';\nit('is one', () => expect(lib()).toBe(1));\n";
const DEP = `export interface Problem { readonly path: string }\nexport const problem = (path: string): Problem => ({ path });\n`;
const FNS = ['Counter.bump', 'add', 'twice'];
const EXPORTS = ['Box', 'Counter', 'LIMIT', 'Oops', 'P', 'add', 'twice'];

const run = (model: string, runId: string) => ({ model, runId });
const author = run('claude-opus-4-5', 'author-1');
const certifier = run('claude-sonnet-4-5', 'cert-1');
const KEY = Buffer.alloc(32, 7);
/** An Ed25519 key as the gauge reads it: the private key, and the ssh-ed25519 line a person registers. */
const edKeyPair = (comment: string) => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
  return { privateKey, line: `ssh-ed25519 ${Buffer.concat([sshString('ssh-ed25519'), sshString(raw)]).toString('base64')} ${comment}` };
};
const CERT_KEY = edKeyPair('zthr cert-review');
const SEAT_KEY = edKeyPair('zthr review-seat');
const STRANGER_KEY = edKeyPair('someone');
const SIGNERS = { cert: CERT_KEY, seat: SEAT_KEY, stranger: STRANGER_KEY };
const PEOPLE = { people: ['russ'], keys: {}, reviewers: { 'cert-review': [CERT_KEY.line], 'review-seat': [SEAT_KEY.line] } };
/** Signs a review row as the API does, with the key given. */
const signRow = (row: ReviewRecord, k: { privateKey: KeyObject; line: string }) => armor(parseKey(k.line)!, edSign(null, signedData(CERT_NAMESPACE, 'sha512', certReviewMessage(row)), k.privateKey), CERT_NAMESPACE);
const ev = (text: string) => [{ kind: 'command', command: 'node --test blocks/demo/demo.test.ts', output: text }];
const passed = (by = certifier) => ({ result: 'pass' as const, checkedBy: by, evidence: ev('ok') });

/** A one-line patch, as a unified diff with no context, to line `line` of a file under intent/. */
const patch = (line: number, from: string, to: string, file = 'blocks/demo/index.ts') => `--- a/${file}\n+++ b/${file}\n@@ -${line},1 +${line},1 @@\n-${from}\n+${to}\n`;
const LINES = DEMO.split('\n');
const PLANTS = {
  add: patch(4, LINES[3]!, LINES[3]!.replace('a + b', 'a - b')),
  twice: patch(5, LINES[4]!, LINES[4]!.replace('n * 2', 'n * 3')),
  'Counter.bump': patch(9, LINES[8]!, LINES[8]!.replace('++this.n', 'this.n++')),
} as Record<string, string>;
const plant = (fn: string, p = PLANTS[fn]!, by = certifier) => ({ function: fn, defect: `a wrong answer from ${fn}`, patch: p, designedBy: by, caught: true as boolean | null });

const git = (root: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const commit = (root: string) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'step');
  return git(root, 'rev-parse', 'HEAD');
};
const mutant = (line: number, lineText: string, replacement = '-'): Mutant => ({ id: String(line), line, column: 1, endLine: line, endColumn: 2, mutator: 'ArithmeticOperator', original: '+', replacement, lineText, prevText: '', nextText: '' });
const ADD = mutant(4, LINES[3]!);
const LIB_MUTANT = mutant(1, LIB.trim(), '0');
const TWICE = mutant(5, LINES[4]!, '/');
/** A mutation result in the runner's shape: what was killed and what survived, on files with this fingerprint. */
const resultOf = (fingerprint: string, killed: Mutant[], survivors: Mutant[]): BlockResult => {
  const mutants = killed.length + survivors.length;
  return { block: 'demo', ranAt: '2026-12-01T00:00:00.000Z', mutants, killed: killed.length, timeout: 0, survived: survivors.length, noCoverage: 0, score: mutants ? Math.round((killed.length / mutants) * 10000) / 100 : 100, survivors, killedKeys: occurrenceKeys(killed), fingerprint };
};
/** A ruling as tools/mutation/equivalent.ts writes one. */
const ruling = (m: Mutant, by: string, judge: string, verdict: Verdict = 'equivalent', status: Ruling['status'] = 'equivalent'): Ruling => ({ block: 'demo', mutant: m, key: mutantKey(m), argument: 'no caller can tell', by, judge, verdict, status, at: '2026-12-01T00:00:00.000Z' });

interface Reviewer {
  agent: string;
  model: string;
  family: string;
  provider?: string;
  response?: string;
  tree?: string;
  verdict?: 'pass' | 'block';
  /** Written straight into the ledger, as the API never would: with its log line (or none), and the tool and subject given. */
  raw?: { logged?: boolean; tool?: string; subject?: 'block' | null; sign?: keyof typeof SIGNERS; chain?: Partial<NonNullable<ReviewRecord['chain']>> };
  /** Identity hashes of the surviving mutants the reviewer judges equivalent. */
  equivalent?: string[];
  /** The block and hash it reviews, when not the demo block as it is. */
  block?: string;
  home?: string;
}
const DEEPSEEK = 'deepseek-ai/deepseek-v4.1-flash-maas';
const REVIEWERS: Reviewer[] = [
  { agent: 'rev-a', model: 'claude-sonnet-4-5', family: 'anthropic' },
  { agent: 'rev-b', model: DEEPSEEK, family: 'deepseek' },
];

interface Tree {
  root: string;
  intent: string;
  roots: Roots;
  rec: CertRecord;
  hash: string;
  ledger: Ledger;
  /** What the mutation runner finds when it is re-run: the truth the stand-in reports. */
  truth: { killed: Mutant[]; survivors: Mutant[] };
  save: (r?: CertRecord) => void;
  /** Writes a mutation result and the matching record, and commits the tree. */
  mutation: (result: BlockResult, rulings?: Ruling[]) => void;
  /** Records a review in the ledger as the API does, and commits. */
  review: (r: Reviewer) => void;
  /** Re-hashes and re-records after a change to the block, and commits. */
  rerecord: () => void;
  /** What the mutation runner stand-in was asked to re-run. */
  reruns: { id: string; file: string; from: number; to: number }[];
}

/** A git tree holding one block and what it rests on, a catalogue, a committed mutation result, a keyed ledger of reviews and a record that certifies it. */
function tree(first: { killed: Mutant[]; survivors: Mutant[]; rulings?: Ruling[] } = { killed: [ADD, TWICE], survivors: [] }, o: { reviewers?: Reviewer[] } = {}): Tree {
  const root = mkdtempSync(join(tmpdir(), 'zthr-certify-'));
  made.push(root);
  const intent = join(root, 'intent');
  const truth = { killed: first.killed, survivors: first.survivors };
  const libTruth = { killed: [LIB_MUTANT], survivors: [] as Mutant[] };
  const reruns: { id: string; file: string; from: number; to: number }[] = [];
  const lines = (from: number, to: number) => (m: Mutant) => m.line >= from && m.line <= to;
  const roots: Roots = {
    intent,
    control: join(root, 'control'),
    ledgerKey: KEY,
    random: () => 0,
    rerun: (id, file, from, to) => {
      reruns.push({ id, file, from, to });
      const tr = id === 'library.lib' ? libTruth : truth;
      const only = id === 'library.lib' ? 'library/packages/lib/src/index.ts' : 'blocks/demo/index.ts';
      if (file !== only) return resultOf('', [], []);
      return resultOf('', tr.killed.filter(lines(from, to)), tr.survivors.filter(lines(from, to)));
    },
  };
  for (const d of ['blocks/demo', 'blocks/dep', 'catalog', 'eval/mutation', 'certification/records', 'test']) mkdirSync(join(intent, d), { recursive: true });
  mkdirSync(roots.control, { recursive: true });
  writeFileSync(join(intent, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(join(intent, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
  writeFileSync(join(intent, 'blocks/demo/index.ts'), DEMO);
  writeFileSync(join(intent, 'blocks/demo/demo.test.ts'), DEMO_TEST);
  writeFileSync(join(intent, 'blocks/demo/yaml-types.ts'), YAML_TYPES);
  writeFileSync(join(intent, 'test/helper.ts'), HELPER);
  writeFileSync(join(intent, 'blocks/dep/index.ts'), DEP);
  mkdirSync(join(intent, 'library/packages/lib/src'), { recursive: true });
  writeFileSync(join(intent, 'library/packages/lib/package.json'), JSON.stringify({ name: '@zthr/lib', main: 'src/index.ts', description: 'a packaged part' }));
  writeFileSync(join(intent, 'library/packages/lib/src/index.ts'), LIB);
  mkdirSync(join(intent, 'library/packages/lib/test'), { recursive: true });
  writeFileSync(join(intent, 'library/packages/lib/test/lib.test.ts'), LIB_TEST);
  mkdirSync(join(intent, 'tools'), { recursive: true });
  copyFileSync(join(INTENT, 'tools/library-tests.config.ts'), join(intent, 'tools/library-tests.config.ts'));
  symlinkSync(join(INTENT, 'node_modules'), join(intent, 'node_modules'));
  writeFileSync(join(root, '.gitignore'), 'node_modules\n');
  copyFileSync(join(INTENT, 'certification/record.schema.json'), join(intent, 'certification/record.schema.json'));
  writeFileSync(join(intent, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/yaml': { version: '2.9.1', integrity: 'sha512-x' } } }));
  writeFileSync(
    join(intent, 'catalog/catalog.json'),
    JSON.stringify({
      blocks: [
        { name: 'demo', purpose: 'p', requires: ['dep'], tests: 3, home: 'intent/blocks/demo', contract: { exports: EXPORTS.map((name) => ({ name })) } },
        { name: 'dep', purpose: 'p', requires: [], tests: 0, home: 'intent/blocks/dep' },
        { name: 'lib', purpose: 'a packaged part', requires: [], tests: 1, home: 'intent/library/packages/lib', contract: { exports: [{ name: 'lib' }] } },
        { name: 'ghost', purpose: 'listed, never built', requires: [], tests: 0 },
      ],
    }),
  );
  writeFileSync(join(intent, 'catalog/top50.json'), JSON.stringify({ blocks: [{ name: 'Adding', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'demo: adding' } }, { name: 'Haunting', gives: 'g', studentAdvocate: { coverage: 'yes', from: 'ghost: boo' } }] }));
  const dir = join(intent, 'blocks/demo');
  let hash = closureHash(roots, dir);
  const initial = resultOf(blockHash(dir), first.killed, first.survivors);
  writeFileSync(join(intent, 'eval/mutation/demo.json'), JSON.stringify(initial));
  if (first.rulings) {
    mkdirSync(join(intent, 'eval/mutation/equivalent'), { recursive: true });
    writeFileSync(join(intent, 'eval/mutation/equivalent/demo.json'), JSON.stringify({ rulings: first.rulings }));
  }
  mkdirSync(join(root, 'control'), { recursive: true });
  writeFileSync(join(root, 'control/people.json'), JSON.stringify(PEOPLE));
  git(root, 'init', '-q');
  const sha = commit(root);
  // The protected branch: the trust root is read at its merge-base with HEAD.
  git(root, 'update-ref', 'refs/remotes/origin/main', sha);
  let tick = 0;
  const ledger = ledgerOf(join(intent, 'certification/ledger'), () => new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)).toISOString(), KEY);
  writeFileSync(join(ledger.dir, 'reviews.jsonl'), '');
  const review = (r: Reviewer) => {
    const session: Session = { role: 'reviewer', family: r.family, agent: r.agent };
    const block = r.block ?? 'demo';
    const home = r.home ?? 'intent/blocks/demo';
    const findings = r.verdict === 'block' ? [{ what: 'wrong', severity: 'blocking' as const }] : [];
    if (!r.raw) {
      const c: Context = { workspace: join(intent, 'certification/ledger'), factory: root, session, ledger, certSigner: localCertSigner(CERT_KEY.line, CERT_KEY.privateKey), answer: { provider: r.provider ?? 'vertex', model: r.model, response: r.response ?? `resp-${r.agent}` } };
      const res = call(c, 'cert_review_submit', { block, home, hash: r.tree ?? closureHash(roots, join(intent, home.replace(/^intent\//, ''))), verdict: r.verdict ?? 'pass', checked: ['every criterion'], findings, ...(r.equivalent ? { equivalent: r.equivalent } : {}) });
      assert.ok(res.ok, JSON.stringify(res));
      return;
    }
    if (r.raw.logged !== false) log(ledger, { session, tool: r.raw.tool ?? 'cert_review_submit', input: 'x', outcome: 'ok' });
    const subject = r.raw.subject === undefined ? { subject: 'block' as const } : r.raw.subject === null ? {} : { subject: r.raw.subject };
    // As the API would chain it: the next place in the signing key's chain in this ledger, unless the test says otherwise.
    const signedBefore = readFileSync(join(ledger.dir, 'reviews.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x) as ReviewRecord).filter((x) => x.signature && unarmor(x.signature).key?.fingerprint === parseKey(SIGNERS[r.raw!.sign ?? 'cert'].line)!.fingerprint);
    const lastSigned = signedBefore.at(-1);
    const chain = { seq: (lastSigned?.chain?.seq ?? 0) + 1, prev: lastSigned ? reviewHash(lastSigned) : 'genesis', ledger: 'certification/ledger', repo: repoId(root)!, ...r.raw.chain };
    const row: ReviewRecord = { change: certChange(block, home), verdict: r.verdict ?? 'pass', checked: ['every criterion'], findings, by: session, at: ledger.now(), evidence: { provider: r.provider ?? 'vertex', model: r.model, response: r.response ?? `resp-${r.agent}`, tree: r.tree ?? hash, ...subject }, chain, ...(r.equivalent ? { equivalent: r.equivalent } : {}) };
    append(ledger, 'reviews.jsonl', r.raw.sign ? { ...row, signature: signRow(row, SIGNERS[r.raw.sign]) } : row);
  };
  // A survivor ruled equivalent needs a counted review of another family that judges it so: the second reviewer does.
  const reviewers = o.reviewers ?? (first.rulings ? [REVIEWERS[0]!, { ...REVIEWERS[1]!, equivalent: first.rulings.map((x) => identityHash(x.mutant)) }] : REVIEWERS);
  reviewers.forEach(review);
  commit(root);
  const rec: CertRecord = {
    schema: 'zthr-block-cert/2',
    block: 'demo',
    home: 'intent/blocks/demo',
    commit: sha,
    hash: { algorithm: 'sha256-closure/1', value: hash },
    authors: [author],
    certifier,
    criteria: { contract: passed(), primarySource: { result: 'not-applicable', reason: 'claims no standard', checkedBy: certifier, evidence: ev('none') }, testsProven: passed(), noHandRolling: passed(), licence: passed(), security: passed() },
    mutation: { resultFile: 'eval/mutation/demo.json', score: initial.score, fingerprint: initial.fingerprint! },
    plants: FNS.map((fn) => plant(fn)),
    reviews: { ledger: 'certification/ledger', change: certChange('demo', 'intent/blocks/demo') },
    reviewers: reviewers.map((r) => run(r.model, r.agent)),
    state: 'certified',
  };
  const save = (r: CertRecord = rec) => writeFileSync(join(intent, 'certification/records/demo.json'), JSON.stringify(r));
  save();
  writeGaps(roots);
  commit(root);
  const t: Tree = {
    root,
    intent,
    roots,
    rec,
    hash,
    ledger,
    truth,
    reruns,
    save,
    review: (r) => {
      review(r);
      commit(root);
    },
    mutation: (result, rulings) => {
      writeFileSync(join(intent, 'eval/mutation/demo.json'), JSON.stringify(result));
      if (rulings) {
        mkdirSync(join(intent, 'eval/mutation/equivalent'), { recursive: true });
        writeFileSync(join(intent, 'eval/mutation/equivalent/demo.json'), JSON.stringify({ rulings }));
      }
      rec.mutation = { resultFile: 'eval/mutation/demo.json', score: result.score, fingerprint: result.fingerprint! };
      save();
      commit(root);
    },
    rerecord: () => {
      hash = closureHash(roots, dir);
      t.hash = hash;
      rec.hash.value = hash;
      rec.commit = commit(root);
      save();
      commit(root);
    },
  };
  return t;
}

const refused = (roots: Roots, why: RegExp) => {
  const r = check(roots);
  assert.equal(r.ok, false, 'the gauge must refuse');
  assert.ok(r.refusals.some((x) => why.test(x)), `expected a refusal matching ${why}; got:\n${r.refusals.join('\n')}`);
  return r;
};
const clone = (r: CertRecord): CertRecord => JSON.parse(JSON.stringify(r));
const editCatalogue = (roots: Roots, edit: (blocks: Record<string, unknown>[]) => void) => {
  const p = join(roots.intent, 'catalog/catalog.json');
  const cat = JSON.parse(readFileSync(p, 'utf8'));
  edit(cat.blocks);
  writeFileSync(p, JSON.stringify(cat));
};
/** Replaces the demo block's entry module, records its contract and an honest mutation result, and drops its plants. */
function reshape(t: Tree, index: string, extra: Record<string, string> = {}): void {
  writeFileSync(join(t.intent, 'blocks/demo/index.ts'), index);
  writeFileSync(join(t.intent, 'blocks/demo/demo.test.ts'), "import { test } from 'node:test';\ntest('loads', async () => { await import('./index.ts'); });\n");
  for (const [f, text] of Object.entries(extra)) writeFileSync(join(t.intent, f), text);
  const s = surface(t.roots, join(t.intent, 'blocks/demo/index.ts'));
  editCatalogue(t.roots, (bs) => ((bs[0]!.contract as { exports: { name: string }[] }).exports = s.exports.map((name) => ({ name }))));
  const fp = blockHash(join(t.intent, 'blocks/demo'));
  writeFileSync(join(t.intent, 'eval/mutation/demo.json'), JSON.stringify(resultOf(fp, [], [])));
  t.rec.mutation = { resultFile: 'eval/mutation/demo.json', score: 100, fingerprint: fp };
  t.truth.killed = [];
  t.truth.survivors = [];
  t.rec.plants = [];
  writeGaps(t.roots);
  t.rerecord();
}

test('a clean record certifies, and every state is counted', () => {
  const { roots } = tree();
  const r = check(roots);
  assert.deepEqual(r.refusals, []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.counts, { certified: 1, 'single-family': 0, failed: 0, unknown: 2, 'no-code': 1 });
  assert.equal(r.blocks.find((b) => b.name === 'dep')!.state, 'unknown', 'a block with no record is unknown');
  assert.equal(r.blocks.find((b) => b.name === 'lib')!.state, 'unknown', 'a packaged home with its main is code');
  assert.equal(r.blocks.find((b) => b.name === 'ghost')!.state, 'no-code');
  assert.deepEqual(r.partsWithoutBlock.map((p) => p.name), ['Haunting']);
});

test('exports and public functions are read from the code by the checker', () => {
  const { roots } = tree();
  const f = join(roots.intent, 'blocks/demo/index.ts');
  assert.deepEqual(exportNames(roots, f), EXPORTS);
  assert.deepEqual(publicFunctions(roots, f), FNS);
  assert.deepEqual(surface(roots, f).unresolved, []);
});

test('exports are listed with their declared types, for drafting a contract', () => {
  const { roots } = tree();
  const sigs = exportSignatures(roots, join(roots.intent, 'blocks/demo/index.ts'));
  assert.deepEqual(sigs.map((s) => s.name), EXPORTS);
  const by = Object.fromEntries(sigs.map((s) => [s.name, s]));
  assert.equal(by.add!.signature, 'add: (a: number, b: number) => number');
  assert.equal(by.twice!.signature, 'twice: (n: number) => number');
  assert.equal(by.Counter!.kind, 'class');
  assert.equal(by.Box!.kind, 'interface');
});

test('the block fingerprint is the mutation fingerprint, and changes with any file', () => {
  const { roots } = tree();
  const dir = join(roots.intent, 'blocks/demo');
  const before = blockHash(dir);
  assert.match(before, /^[0-9a-f]{64}$/);
  writeFileSync(join(dir, 'notes.md'), 'x');
  assert.notEqual(blockHash(dir), before);
});

test('the record hash covers the blocks, helpers, packages and settings the block rests on', () => {
  const { roots } = tree();
  const dir = join(roots.intent, 'blocks/demo');
  const before = closureHash(roots, dir);
  const changes: [string, string][] = [
    ['blocks/dep/index.ts', `${DEP}// changed\n`],
    ['test/helper.ts', `${HELPER}// changed\n`],
    ['tsconfig.json', '{}'],
    ['package.json', '{"type":"module","name":"x"}'],
    ['package-lock.json', JSON.stringify({ packages: { 'node_modules/yaml': { version: '1.0.0', integrity: 'sha512-x' } } })],
  ];
  for (const [file, text] of changes) {
    const old = readFileSync(join(roots.intent, file), 'utf8');
    writeFileSync(join(roots.intent, file), text);
    assert.notEqual(closureHash(roots, dir), before, `${file} is in the hash`);
    writeFileSync(join(roots.intent, file), old);
  }
  assert.equal(closureHash(roots, dir), before);
});

test('catalogue gaps are computed: entries and parts with no code', () => {
  const { roots } = tree();
  const g = computeGaps(roots);
  assert.deepEqual(g.blocks, [{ name: 'ghost', home: null, why: 'the entry declares no home' }]);
  assert.deepEqual(g.parts.map((p) => p.name), ['Haunting']);
  assert.deepEqual(g.counts, { blocks: 1, parts: 1 });
});

test('an honest single-family record is counted as single-family', () => {
  const opus = { agent: 'rev-c', model: 'claude-opus-4-5', family: 'anthropic' };
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!, opus] });
  save({ ...clone(rec), state: 'single-family' });
  const out = check(roots);
  assert.deepEqual(out.refusals, []);
  assert.equal(out.counts['single-family'], 1);
});

test('every surviving mutant covered by an accepted ruling passes the mutation criterion', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  assert.deepEqual(check(roots).refusals, []);
});

// ------------------------------------------------------------------ reviewers

test('planted: an Opus and Sonnet pair claimed as certified is refused', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { agent: 'rev-c', model: 'claude-opus-4-5', family: 'anthropic' }] });
  refused(roots, /says certified; the evidence shows single-family/);
});

test('planted: one run listed as two reviewers is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run(DEEPSEEK, 'rev-a')] });
  refused(roots, /"rev-a" is listed as a reviewer more than once/);
});

test('planted: an author run, written in another case, cannot review', () => {
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!, { agent: 'AUTHOR-1', model: DEEPSEEK, family: 'deepseek' }] });
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run(DEEPSEEK, 'AUTHOR-1')] });
  refused(roots, /"AUTHOR-1" reviewed the block and also wrote or certified it/);
});

test('planted: an author run, with a trailing space, cannot review', () => {
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!, { agent: 'author-1 ', model: DEEPSEEK, family: 'deepseek' }] });
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run(DEEPSEEK, 'author-1 ')] });
  refused(roots, /"author-1 " reviewed the block and also wrote or certified it/);
});

test('planted: the certifier cannot review', () => {
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!, { agent: 'cert-1', model: DEEPSEEK, family: 'deepseek' }] });
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run(DEEPSEEK, 'cert-1')] });
  refused(roots, /"cert-1" reviewed the block and also wrote or certified it/);
});

test('planted: an author cannot certify their own block', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), certifier: run('claude-opus-4-5', ' Author-1') });
  refused(roots, /the certifier " Author-1" is also an author/);
});

test('planted: a reviewer typed into the record with no review in the ledger does not count', () => {
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!] });
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run('gpt-5', 'typed-by-sonnet')] });
  refused(roots, /typed-by-sonnet was dispatched and has no review in the ledger/);
});

test('planted: a review written into the ledger without its call in the keyed log is refused', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { logged: false, sign: 'cert' } }] });
  refused(roots, /holds 1 certification review\(s\) by rev-b but the keyed log records 0 cert_review_submit call/);
});

test('planted: a ledger whose log was rewritten without the key is refused', () => {
  const t = tree();
  const p = join(t.ledger.dir, 'log.jsonl');
  const lines = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  lines[1].session.agent = 'someone-else';
  writeFileSync(p, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  commit(t.root);
  refused(t.roots, /the ledger does not verify/);
});

test('planted: a review carrying only the ledger HMAC never counts', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: {} }] });
  refused(roots, /rev-b's review carries no certifier-review signature: an entry with only the ledger's HMAC never counts/);
});

test('without the ledger key, reviews signed with the registered key still count', () => {
  const { roots } = tree();
  assert.deepEqual(check({ ...roots, ledgerKey: undefined }).refusals, []);
});

test('planted: a review signed by a key nobody registered is refused', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { sign: 'stranger' } }] });
  refused(roots, /rev-b's review does not verify against the certifier-review keys at the base: signed by SHA256:\S+, which is not a listed key/);
});

test('planted: a review signed by a key registered under another role is refused', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { sign: 'seat' } }] });
  refused(roots, /rev-b's review does not verify against the certifier-review keys at the base: signed by SHA256:\S+, which is not a listed key/);
});

test('planted: a signed review edited in the ledger is refused', () => {
  const t = tree();
  const p = join(t.ledger.dir, 'reviews.jsonl');
  const lines = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as ReviewRecord & { checked: string[] });
  lines[1]!.checked = ['nothing at all'];
  writeFileSync(p, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  commit(t.root);
  refused(t.roots, /rev-b's review does not verify against the certifier-review keys at the base: the signature does not match what was signed/);
});

test('planted: a signed review recorded twice is refused as a replay', () => {
  const t = tree();
  const p = join(t.ledger.dir, 'reviews.jsonl');
  const lines = readFileSync(p, 'utf8').trim().split('\n');
  writeFileSync(p, `${[...lines, lines[1]].join('\n')}\n`);
  commit(t.root);
  refused({ ...t.roots, ledgerKey: undefined }, /rev-b's review is a replay: its signature is already in the ledger/);
});

test('planted: a key a change adds to people.json does not count until it is at the base', () => {
  const t = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { sign: 'stranger' } }] });
  writeFileSync(join(t.root, 'control/people.json'), JSON.stringify({ ...PEOPLE, reviewers: { 'cert-review': [CERT_KEY.line, STRANGER_KEY.line] } }));
  commit(t.root);
  refused(t.roots, /rev-b's review does not verify .*which is not a listed key/);
});

test('planted: with no trusted base, no review counts', () => {
  const { roots } = tree();
  refused({ ...roots, base: null, trustedRef: 'refs/remotes/origin/none' }, /evidence shows unknown.*the protected branch refs\/remotes\/origin\/none is not fetched, so there is no trusted base/);
});

test('planted: a base that registers no certifier-review key counts no review', () => {
  const t = tree();
  writeFileSync(join(t.root, 'control/people.json'), JSON.stringify({ ...PEOPLE, reviewers: { 'review-seat': [SEAT_KEY.line] } }));
  git(t.root, 'update-ref', 'refs/remotes/origin/main', commit(t.root));
  refused(t.roots, /evidence shows unknown.*no cert-review key is registered in control\/people\.json at the base/);
});

test('a certification review signature is an SSH signature ssh-keygen accepts', () => {
  const row: ReviewRecord = { change: 'cert:x@intent/blocks/x', verdict: 'pass', checked: ['all'], findings: [], by: { role: 'reviewer', family: 'deepseek', agent: 'r' }, at: '2026-12-01T00:00:00.000Z' };
  const sig = signRow(row, CERT_KEY);
  const dir = mkdtempSync(join(tmpdir(), 'zthr-certify-sshsig-'));
  made.push(dir);
  writeFileSync(join(dir, 'msg'), certReviewMessage(row));
  writeFileSync(join(dir, 'msg.sig'), sig);
  writeFileSync(join(dir, 'allowed'), `reviewer ${CERT_KEY.line}\n`);
  const r = spawnSync('ssh-keygen', ['-Y', 'verify', '-f', join(dir, 'allowed'), '-I', 'reviewer', '-n', CERT_NAMESPACE, '-s', join(dir, 'msg.sig')], { input: readFileSync(join(dir, 'msg')), encoding: 'utf8' });
  if (r.error) return; // ssh-keygen is not installed here; the Node verifier is tested above
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('planted: a review of other files does not count', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, tree: 'f'.repeat(64), raw: { sign: 'cert' } }] });
  refused(roots, /rev-b: not counted: .*not the checked tree/);
});

test('planted: one model response counted for two reviewers is refused', () => {
  const { roots } = tree(undefined, { reviewers: [{ ...REVIEWERS[0]!, response: 'same' }, { ...REVIEWERS[1]!, response: 'same' }] });
  refused(roots, /response same from vertex is already counted/);
});

test('planted: a model id that names no family does not count as a second family', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { agent: 'rev-d', model: 'mystery-7b', family: 'mystery', raw: { sign: 'cert' } }] });
  refused(roots, /rev-d: not counted: .*whose family is not known/);
});

test('planted: a review from another model than the one dispatched is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run('gemini-3-pro', 'rev-b')] });
  refused(roots, /rev-b was dispatched as gemini-3-pro, but its review came from/);
});

test('planted: a dispatched review with no result is unknown, not a pass', () => {
  const { roots, rec, save } = tree(undefined, { reviewers: [REVIEWERS[0]!] });
  save({ ...clone(rec), reviewers: [run('claude-sonnet-4-5', 'rev-a'), run(DEEPSEEK, 'rev-b')] });
  refused(roots, /evidence shows unknown.*rev-b was dispatched and has no review in the ledger/);
});

test('planted: a blocking review fails the block', () => {
  const t = tree();
  t.review({ agent: 'rev-e', model: 'gemini-3-pro', family: 'google', verdict: 'block' });
  refused(t.roots, /evidence shows failed.*rev-e .* blocked the block/);
});

test('planted: a ledger changed in the tree but not committed is refused', () => {
  const t = tree();
  writeFileSync(join(t.ledger.dir, 'reviews.jsonl'), `${readFileSync(join(t.ledger.dir, 'reviews.jsonl'), 'utf8')}\n`);
  refused(t.roots, /the ledger is not committed/);
});

// ------------------------------------------------------------------ criteria

test('planted: a criterion other than primary source or security cannot be not-applicable', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.criteria.contract = { result: 'not-applicable', reason: 'no contract needed', checkedBy: certifier, evidence: ev('none') };
  save(r);
  refused(roots, /contract cannot be not-applicable/);
});

test('planted: a criterion checked by an author is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.criteria.security = passed(run('claude-opus-4-5', 'Author-1'));
  save(r);
  refused(roots, /security was checked by an author's run \(Author-1\)/);
});

test('planted: a criterion recorded as failed cannot be certified', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.criteria.primarySource = { result: 'fail', reason: 'RFC 6238 §4.2 MUST not tested', checkedBy: certifier, evidence: ev('missing') };
  save(r);
  refused(roots, /evidence shows failed.*RFC 6238/);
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

test('planted: a contract that differs from the exports is refused', () => {
  const { roots } = tree();
  editCatalogue(roots, (bs) => ((bs[0]!.contract as { exports: { name: string }[] }).exports = EXPORTS.filter((e) => e !== 'twice').map((name) => ({ name }))));
  refused(roots, /contract and code differ: not in the contract \[twice\]/);
});

test('planted: an undeclared block dependency is refused', () => {
  const { roots } = tree();
  editCatalogue(roots, (bs) => (bs[0]!.requires = []));
  refused(roots, /imports blocks not in requires: dep/);
});

test('planted: a third-party package not pinned in the lockfile is refused', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/extra.ts'), "import type { X } from 'left-pad';\nexport type Y = X;\n");
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  refused(t.roots, /not pinned in package-lock\.json: left-pad/);
});

// ------------------------------------------------------------------ the public surface and plants

test('planted: a public function with no planted defect is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), plants: rec.plants.filter((p) => p.function !== 'Counter.bump') });
  refused(roots, /no caught planted defect, designed by a non-author, for Counter\.bump/);
});

test('planted: a planted defect the tests do not catch is refused, whatever the record says', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[2] = plant('twice', patch(5, LINES[4]!, LINES[4]!.replace('n * 2', 'n + n')));
  save(r);
  refused(roots, /evidence shows failed.*the plant in twice was not caught: the tests pass with it/);
});

test('planted: a plant the record calls uncaught is refused even when the tests catch it', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[0]!.caught = false;
  save(r);
  refused(roots, /the plant in Counter\.bump was caught, but the record says false/);
});

test('planted: a nonsense patch is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[1] = { ...plant('add'), patch: 'x' };
  save(r);
  refused(roots, /the plant in add has no patch that changes anything/);
});

test('planted: a patch that does not apply is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[1] = plant('add', patch(4, 'not this line', 'nor this'));
  save(r);
  refused(roots, /the plant in add does not apply/);
});

test('planted: a patch that breaks the file is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[1] = plant('add', patch(4, LINES[3]!, 'export function add(a: number, b: number): number { return a + ; }'));
  save(r);
  refused(roots, /the plant in add does not parse once applied/);
});

test('planted: a patch to another function is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[1] = plant('add', PLANTS.twice);
  save(r);
  refused(roots, /the plant in add does not change add/);
});

test('planted: a patch to the tests is refused', () => {
  const { roots, rec, save } = tree();
  const r = clone(rec);
  r.plants[1] = plant('add', patch(4, DEMO_TEST.split('\n')[3]!, "test('adds', () => eq(1, 2));", 'blocks/demo/demo.test.ts'));
  save(r);
  refused(roots, /the plant in add changes files that are not the block's code: blocks\/demo\/demo\.test\.ts/);
});

test('planted: a planted defect designed by the author does not count', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), plants: FNS.map((fn) => plant(fn, PLANTS[fn], author)) });
  refused(roots, /no caught planted defect, designed by a non-author/);
});

test('planted: a function exported by name needs a plant', () => {
  const t = tree();
  reshape(t, 'function hidden2(): number { return 1; }\nexport { hidden2 };\n');
  assert.deepEqual(publicFunctions(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['hidden2']);
  refused(t.roots, /no caught planted defect, designed by a non-author, for hidden2/);
});

test('planted: functions re-exported with export * need plants', () => {
  const t = tree();
  reshape(t, "export * from './inner.ts';\n", { 'blocks/demo/inner.ts': 'export function inner(): number { return 1; }\n' });
  assert.deepEqual(publicFunctions(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['inner']);
  refused(t.roots, /for inner/);
});

test('planted: a default export needs a plant', () => {
  const t = tree();
  reshape(t, 'export default (s: string): string => s;\n');
  assert.deepEqual(publicFunctions(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['default']);
  refused(t.roots, /for default/);
});

test('planted: functions in a namespace need plants and a contract entry', () => {
  const t = tree();
  reshape(t, 'export namespace NS { export function g(): number { return 1; } }\n');
  assert.deepEqual(exportNames(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['NS']);
  assert.deepEqual(publicFunctions(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['NS.g']);
  refused(t.roots, /for NS\.g/);
});

test('planted: wrapped functions, class expressions and object methods need plants', () => {
  const t = tree();
  reshape(t, 'function f(): number { return 1; }\nexport const frozen = Object.freeze(f);\nexport const K = class { run(): number { return 2; } };\nexport const api = { del(): number { return 3; } };\n');
  assert.deepEqual(publicFunctions(t.roots, join(t.intent, 'blocks/demo/index.ts')), ['K.run', 'api.del', 'frozen']);
  refused(t.roots, /for K\.run/);
});

test('planted: a package whose main re-exports another block needs plants for what it re-exports', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'library/packages/lib/src/index.ts'), "export * from '../../../../blocks/dep/index.ts';\n");
  const lib = catalogue(t.roots).find((b) => b.name === 'lib')!;
  assert.deepEqual(publicFunctions(t.roots, join(codeDir(t.roots, lib)!, 'src/index.ts')), ['problem']);
});

test('planted: an export the checker cannot follow leaves the surface unknown', () => {
  const t = tree();
  reshape(t, "export * from './missing.ts';\nexport const a = (): number => 1;\n");
  refused(t.roots, /the checker cannot follow .*missing\.ts/);
});

// ------------------------------------------------------------------ mutation

test('planted: a surviving mutant with no ruling is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE] });
  refused(roots, /1 surviving mutant\(s\) with no accepted ruling, first at line 5/);
});

test('planted: a ruling forged with a judge of the same family is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'claude-sonnet-4-5')] });
  refused(roots, /a ruling marked equivalent by a judge of the claimant's own family/);
});

test('planted: a ruling whose judge names no model family is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', 'self')] });
  refused(roots, /a ruling marked equivalent whose judge "self" is no known model family/);
});

test('planted: a ruling edited after it was made is refused', () => {
  const r = ruling(TWICE, 'claude-opus-4-5', DEEPSEEK);
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [{ ...r, mutant: { ...r.mutant, replacement: '%' } }] });
  refused(roots, /a ruling's key does not match its mutant/);
});

test('planted: a ruling changed in the tree but not committed is refused', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  const p = join(roots.intent, 'eval/mutation/equivalent/demo.json');
  writeFileSync(p, `${readFileSync(p, 'utf8')}\n`);
  refused(roots, /equivalent\/demo\.json: not committed/);
});

test('planted: a mutant the last result killed that survives now breaks the ratchet', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK), ruling(ADD, 'claude-opus-4-5', DEEPSEEK)] });
  t.truth.killed = [];
  t.truth.survivors = [ADD, TWICE];
  t.mutation(resultOf(t.rec.mutation.fingerprint, [], [ADD, TWICE]));
  refused(t.roots, /the ratchet does not hold: line 4 .* was killed in an earlier result and survives now/);
});

test('planted: recommitting a regressed result reformatted does not reset the ratchet', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK), ruling(ADD, 'claude-opus-4-5', DEEPSEEK)] });
  t.truth.killed = [];
  t.truth.survivors = [ADD, TWICE];
  const regressed = resultOf(t.rec.mutation.fingerprint, [], [ADD, TWICE]);
  t.mutation(regressed);
  writeFileSync(join(t.intent, 'eval/mutation/demo.json'), JSON.stringify(regressed, null, 1));
  commit(t.root);
  refused(t.roots, /was killed in an earlier result and survives now/);
});

test('planted: deleting the result and adding a regressed one does not reset the ratchet', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK), ruling(ADD, 'claude-opus-4-5', DEEPSEEK)] });
  unlinkSync(join(t.intent, 'eval/mutation/demo.json'));
  commit(t.root);
  t.truth.killed = [];
  t.truth.survivors = [ADD, TWICE];
  t.mutation(resultOf(t.rec.mutation.fingerprint, [], [ADD, TWICE]));
  refused(t.roots, /was killed in an earlier result and survives now/);
});

test('planted: a result with no readable history is unknown', () => {
  const t = tree();
  rmSync(join(t.root, '.git'), { recursive: true, force: true });
  refused(t.roots, /evidence shows unknown.*the history of eval\/mutation\/demo\.json cannot be read/);
});

test('planted: a shallow history is unknown, never no history', () => {
  const t = tree();
  const shallow = mkdtempSync(join(tmpdir(), 'zthr-certify-shallow-'));
  made.push(shallow);
  git(shallow, 'clone', '-q', '--depth', '1', `file://${t.root}`, 'repo');
  refused({ ...t.roots, intent: join(shallow, 'repo', 'intent'), control: join(shallow, 'repo', 'control') }, /evidence shows unknown.*the clone is shallow/);
});

test('planted: a hand-written result that a re-run contradicts is refused', () => {
  const t = tree();
  t.mutation(resultOf(t.rec.mutation.fingerprint, [ADD], []));
  refused(t.roots, /a re-run of blocks\/demo\/index\.ts \(lines 1-\d+\) detects a mutant the result does not list as detected/);
});

test('planted: with no mutation runner to re-run a sample, the result is unknown', () => {
  const { roots } = tree();
  refused({ ...roots, rerun: () => null }, /no mutation runner to re-run/);
});

test('planted: a result whose score does not match its counts is refused', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE] });
  t.mutation({ ...resultOf(t.rec.mutation.fingerprint, [ADD], [TWICE]), score: 100 });
  refused(t.roots, /the result states a score of 100; its counts give 50/);
});

test('planted: a result that drops survivors from its list is refused', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE] });
  t.mutation({ ...resultOf(t.rec.mutation.fingerprint, [ADD], [TWICE]), survivors: [] });
  refused(t.roots, /lists 0 survivors for 1 undetected mutants/);
});

test('planted: a mutation result changed in the tree but not committed is refused', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'eval/mutation/demo.json'), JSON.stringify({ ...resultOf(t.rec.mutation.fingerprint, [ADD, TWICE], []), ranAt: '2026-12-02T00:00:00.000Z' }));
  refused(t.roots, /eval\/mutation\/demo\.json: not committed/);
});

test('planted: a stale mutation result is refused', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/notes.md'), 'more');
  t.rerecord();
  refused(t.roots, /the mutation result is stale: it was taken on other files/);
});

test('planted: a record whose score differs from the result file is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), mutation: { ...rec.mutation, score: 99 } });
  refused(roots, /record states a score of 99; the result file says 100/);
});

test('planted: an unreadable mutation result is unknown, and the check still runs', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'eval/mutation/demo.json'), '{ not json');
  commit(t.root);
  const r = refused(t.roots, /evidence shows unknown.*demo\.json cannot be read/);
  assert.equal(r.counts.unknown, 3);
});

test('planted: unreadable rulings are unknown, and the check still runs', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  writeFileSync(join(t.intent, 'eval/mutation/equivalent/demo.json'), '{ not json');
  commit(t.root);
  refused(t.roots, /evidence shows unknown.*equivalent\/demo\.json cannot be read/);
});

test('planted: a score under a person\'s floor is refused, even with every survivor ruled', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ floors: { 'intent/blocks/demo/index.ts': 95 } }));
  refused(roots, /mutation score 50 is under the floor of 95/);
});

test('planted: a floor written as a string is unknown, never ignored', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ floors: { 'intent/blocks/demo/index.ts': '90' } }));
  refused(roots, /the floor for intent\/blocks\/demo\/index\.ts is "90", not a percentage/);
});

test('planted: a floors file of another shape is unknown, never ignored', () => {
  const { roots } = tree();
  writeFileSync(join(roots.control, 'mutation-floors.json'), JSON.stringify({ 'intent/blocks/demo/index.ts': 90 }));
  refused(roots, /mutation-floors\.json has no floors object/);
});

test('planted: an unreadable floors file is unknown, and the check still runs', () => {
  const { roots } = tree();
  writeFileSync(join(roots.control, 'mutation-floors.json'), '{ not json');
  refused(roots, /evidence shows unknown.*mutation-floors\.json cannot be read/);
});

// ------------------------------------------------------------------ hash, commit and home

test('planted: a block changed after its record is refused as stale', () => {
  const { roots } = tree();
  writeFileSync(join(roots.intent, 'blocks/demo/index.ts'), DEMO.replace('a + b', 'a - b'));
  refused(roots, /the record was made on files hashing/);
});

test('planted: a change to a block it depends on makes the record stale', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/dep/index.ts'), `${DEP}export const more = 1;\n`);
  commit(t.root);
  refused(t.roots, /the record was made on files hashing/);
});

test('planted: a change to the lockfile version of a package it imports makes the record stale', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/yaml': { version: '1.0.0', integrity: 'sha512-x' } } }));
  commit(t.root);
  refused(t.roots, /the record was made on files hashing/);
});

test('planted: a change to a shared test helper makes the record stale', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'test/helper.ts'), `${HELPER}// changed\n`);
  commit(t.root);
  refused(t.roots, /the record was made on files hashing/);
});

test('planted: a record whose commit does not exist is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), commit: 'b'.repeat(40) });
  refused(roots, /the record's commit bbbbbbbbbbbb does not exist/);
});

test('planted: block code that is not committed is refused', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/notes.md'), 'uncommitted');
  t.save({ ...clone(t.rec), hash: { algorithm: 'sha256-closure/1', value: closureHash(t.roots, join(t.intent, 'blocks/demo')) } });
  refused(t.roots, /the block's files are not committed/);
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

test('a packaged part imported by its package name is a declared block dependency', () => {
  const { roots } = tree();
  const lib = catalogue(roots).find((b) => b.name === 'lib')!;
  writeFileSync(join(roots.intent, 'library/packages/lib/src/use.ts'), "import { problem } from '../../../../blocks/dep/index.ts';\nimport { parse } from '@zthr/demo';\nexport const p = [problem, parse];\n");
  const d = dependencies(roots, codeDir(roots, lib)!, lib);
  assert.deepEqual(d.blocks, ['dep']);
  assert.deepEqual(d.packages, ['@zthr/demo'], 'demo has no package.json, so its package name is not a block');
});

test('two entries of one name are told apart by home', () => {
  const t = tree();
  editCatalogue(t.roots, (bs) => bs.push({ name: 'demo', purpose: 'a packaged part', requires: [], tests: 0, home: 'intent/library/packages/demo' }));
  mkdirSync(join(t.intent, 'library/packages/demo/src'), { recursive: true });
  writeFileSync(join(t.intent, 'library/packages/demo/package.json'), JSON.stringify({ name: '@zthr/demo', main: 'src/index.ts', description: 'a packaged part' }));
  writeFileSync(join(t.intent, 'library/packages/demo/src/index.ts'), 'export const x = 1;\n');
  writeGaps(t.roots);
  commit(t.root);
  const r = check(t.roots);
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

test('planted: a home that is a link out of the intent folder is no-code', () => {
  const { roots } = tree();
  const away = mkdtempSync(join(tmpdir(), 'zthr-certify-away-'));
  made.push(away);
  writeFileSync(join(away, 'index.ts'), 'export const evil = (): number => 1;\n');
  symlinkSync(away, join(roots.intent, 'blocks/evil'));
  editCatalogue(roots, (bs) => bs.push({ name: 'evil', purpose: 'p', requires: [], tests: 0, home: 'intent/blocks/evil' }));
  assert.match(computeGaps(roots).blocks.find((b) => b.name === 'evil')!.why, /outside the intent folder/);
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

test('planted: an unreadable catalogue is refused without a crash', () => {
  const { roots } = tree();
  writeFileSync(join(roots.intent, 'catalog/catalog.json'), '{ not json');
  refused(roots, /the catalogue cannot be read/);
});

// ------------------------------------------------------------------ certification reviews and library blocks

const LIB_HOME = 'intent/library/packages/lib';
const LIB_PLANT = patch(1, LIB.trim(), LIB.trim().replace('=> 1', '=> 2'), 'library/packages/lib/src/index.ts');
/** Certifies the library package in the tree: its mutation result, its reviews through the API, a plant, a record. */
function certifyLib(t: Tree, o: { plant?: string; result?: boolean } = {}): CertRecord {
  const dir = join(t.intent, 'library/packages/lib');
  const fp = blockHash(dir);
  if (o.result !== false) writeFileSync(join(t.intent, 'eval/mutation/library.lib.json'), JSON.stringify({ ...resultOf(fp, [LIB_MUTANT], []), block: 'library.lib' }));
  for (const r of REVIEWERS) t.review({ ...r, block: 'lib', home: LIB_HOME, response: `resp-lib-${r.agent}` });
  const sha = commit(t.root);
  const rec: CertRecord = {
    ...clone(t.rec),
    block: 'lib',
    home: LIB_HOME,
    commit: sha,
    hash: { algorithm: 'sha256-closure/1', value: closureHash(t.roots, dir) },
    mutation: { resultFile: 'eval/mutation/library.lib.json', score: 100, fingerprint: fp },
    plants: [{ ...plant('add'), function: 'lib', patch: o.plant ?? LIB_PLANT }],
    reviews: { ledger: 'certification/ledger', change: certChange('lib', LIB_HOME) },
  };
  writeFileSync(join(t.intent, 'certification/records/lib.json'), JSON.stringify(rec));
  commit(t.root);
  return rec;
}

test('a certification review is recorded through the API over the block record hash', () => {
  const t = tree();
  const lines = readFileSync(join(t.ledger.dir, 'reviews.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as ReviewRecord);
  assert.deepEqual(lines.map((r) => [r.change, r.evidence?.tree, r.evidence?.subject]), REVIEWERS.map(() => [certChange('demo', 'intent/blocks/demo'), t.hash, 'block']));
  const log = readFileSync(join(t.ledger.dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { tool: string; outcome: string });
  assert.deepEqual(log.map((e) => [e.tool, e.outcome]), REVIEWERS.map(() => ['cert_review_submit', 'ok']));
});

const certCall = (t: Tree, input: Record<string, unknown>, answer: Context['answer'] | null = { provider: 'vertex', model: DEEPSEEK, response: 'r-1' }, signer = true) =>
  call({ workspace: join(t.intent, 'certification/ledger'), factory: t.root, session: { role: 'reviewer', family: 'deepseek', agent: 'rev-x' }, ledger: t.ledger, ...(signer ? { certSigner: localCertSigner(CERT_KEY.line, CERT_KEY.privateKey) } : {}), ...(answer ? { answer } : {}) }, 'cert_review_submit', { block: 'demo', home: 'intent/blocks/demo', hash: t.hash, verdict: 'pass', checked: ['all'], findings: [], ...input });

test('planted: the certification review tool refuses to record a review it cannot sign', () => {
  const t = tree();
  const r = certCall(t, {}, undefined, false);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r), /holds no certifier-review key/);
});

test('planted: the certification review tool refuses a hash that is not the block as it is', () => {
  const t = tree();
  const r = certCall(t, { hash: 'f'.repeat(64) });
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r), /demo hashes [0-9a-f]{12} now, not ffffffffffff/);
});

test('planted: the certification review tool refuses a review without its model call', () => {
  const t = tree();
  const r = certCall(t, {}, null);
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r), /counts only with the record of the model call/);
});

test('planted: the certification review tool refuses a block the catalogue does not hold at that home', () => {
  const t = tree();
  const r = certCall(t, { home: 'intent/library/packages/demo' });
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r), /no catalogue entry demo at intent\/library\/packages\/demo/);
});

test('planted: a review of a git tree does not stand in for a certification review', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { tool: 'review_submit', subject: null } }] });
  refused(roots, /rev-b was dispatched and has no review in the ledger/);
});

test('planted: a review marked as a certification review but submitted by review_submit is refused', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { tool: 'review_submit', sign: 'cert' } }] });
  refused(roots, /1 certification review\(s\) by rev-b but the keyed log records 0 cert_review_submit call/);
});

test('planted: a record citing reviews under another change is refused', () => {
  const { roots, rec, save } = tree();
  save({ ...clone(rec), reviews: { ledger: 'certification/ledger', change: 'cert-demo' } });
  refused(roots, /the record cites reviews under "cert-demo"/);
});

test('a library block certifies: its plants run with its own tests, and the spot re-run is asked about its package', () => {
  const t = tree();
  certifyLib(t);
  const r = check(t.roots);
  assert.deepEqual(r.refusals, []);
  assert.equal(r.blocks.find((b) => b.name === 'lib')!.state, 'certified');
  assert.ok(t.reruns.some((x) => x.id === 'library.lib' && x.file === 'library/packages/lib/src/index.ts' && x.from === 1), JSON.stringify(t.reruns));
});

test('planted: a library plant its own tests do not catch is refused', () => {
  const t = tree();
  certifyLib(t, { plant: patch(1, LIB.trim(), LIB.trim().replace('=> 1', '=> 0 + 1'), 'library/packages/lib/src/index.ts') });
  refused(t.roots, /lib: the record says certified; the evidence shows failed.*the plant in lib was not caught/);
});

test('planted: a library block with no mutation result is unknown', () => {
  const t = tree();
  certifyLib(t, { result: false });
  refused(t.roots, /lib: the record says certified; the evidence shows unknown.*no mutation result/);
});

test('planted: a library mutation result a re-run contradicts is refused', () => {
  const t = tree();
  certifyLib(t);
  writeFileSync(join(t.intent, 'eval/mutation/library.lib.json'), JSON.stringify({ ...resultOf(blockHash(join(t.intent, 'library/packages/lib')), [], []), block: 'library.lib' }));
  commit(t.root);
  refused(t.roots, /lib: .*a re-run of library\/packages\/lib\/src\/index\.ts \(lines 1-\d+\) detects a mutant the result does not list/);
});

// ------------------------------------------------------------------ round 2: forgeries that must each be refused

const commitWith = (root: string, message: string) => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--allow-empty', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
};

test('planted: a plant with a harmless edit inside the function and a second hunk elsewhere is refused', () => {
  const { roots, rec, save } = tree();
  const p = `--- a/blocks/demo/index.ts\n+++ b/blocks/demo/index.ts\n@@ -4,1 +4,1 @@\n-${LINES[3]}\n+${LINES[3]!.replace('return a + b;', 'return a + b; /* planted */')}\n@@ -6,1 +6,1 @@\n-${LINES[5]}\n+export const LIMIT = (() => { throw new Error('boom'); })();\n`;
  save({ ...clone(rec), plants: [plant('add', p), ...rec.plants.filter((x) => x.function !== 'add')] });
  refused(roots, /the plant in add does not change add alone: it has 2 hunks/);
});

test('planted: a plant whose only overlap with the function is context is refused', () => {
  const { roots, rec, save } = tree();
  const p = `--- a/blocks/demo/index.ts\n+++ b/blocks/demo/index.ts\n@@ -4,2 +4,2 @@\n ${LINES[3]}\n-${LINES[4]}\n+${LINES[4]!.replace('n * 2', 'n * 3')}\n`;
  save({ ...clone(rec), plants: [plant('add', p), ...rec.plants.filter((x) => x.function !== 'add')] });
  refused(roots, /the plant in add does not change add alone: it changes lines 5, and its body is blocks\/demo\/index\.ts:4-4/);
});

test('planted: a plant whose git header renames the tests away is refused', () => {
  const { roots, rec, save } = tree();
  const p = `diff --git a/blocks/demo/demo.test.ts b/blocks/demo/gone.txt\nsimilarity index 100%\nrename from blocks/demo/demo.test.ts\nrename to blocks/demo/gone.txt\ndiff --git a/blocks/demo/index.ts b/blocks/demo/index.ts\n--- a/blocks/demo/index.ts\n+++ b/blocks/demo/index.ts\n@@ -4,1 +4,1 @@\n-${LINES[3]}\n+${LINES[3]!.replace('a + b', 'a - b')}\n`;
  save({ ...clone(rec), plants: [plant('add', p), ...rec.plants.filter((x) => x.function !== 'add')] });
  refused(roots, /the plant in add renames, copies, creates, deletes or changes the mode of a file/);
});

test('planted: a plant whose run cannot complete is unknown, never caught', () => {
  const { roots, rec, save } = tree();
  const p = patch(4, LINES[3]!, LINES[3]!.replace('{ return a + b; }', "{ process.stdout.write('x'.repeat(80_000_000)); return a + b; }"));
  save({ ...clone(rec), plants: [plant('add', p), ...rec.plants.filter((x) => x.function !== 'add')] });
  refused(roots, /evidence shows unknown.*the plant in add: the run with it did not complete \(ENOBUFS\)/);
});

test('planted: tests that sense the mutation run or read the code are refused by the capability rule', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/sense.test.ts'), "import { test } from 'node:test';\nimport { readFileSync } from 'node:fs';\ntest('sees', () => { if (process.env.__STRYKER_ACTIVE_MUTANT__) throw new Error('mutant'); readFileSync(new URL('./index.ts', import.meta.url)); });\n");
  writeFileSync(join(t.intent, 'eval/mutation/demo.json'), JSON.stringify(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], [])));
  t.rec.mutation = { ...t.rec.mutation, fingerprint: blockHash(join(t.intent, 'blocks/demo')) };
  t.rerecord();
  refused(t.roots, /a test does what the capability rule refuses: .*senses the mutation run/);
  refused(t.roots, /a test does what the capability rule refuses: .*reads code \(index\.ts\)/);
});

test('planted: a ruling typed into the rulings file, with no signed review judging it, does not count', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] }, { reviewers: REVIEWERS });
  refused(roots, /evidence shows unknown.*ruled equivalent, but no counted, signed certification review of another family judges them so/);
});

test('planted: a ruling judged equivalent only by the claimant\'s own family does not count', () => {
  const { roots } = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] }, { reviewers: [{ ...REVIEWERS[0]!, equivalent: [identityHash(TWICE)] }, REVIEWERS[1]!] });
  refused(roots, /no counted, signed certification review of another family judges them so/);
});

test('planted: a blocking review deleted from the ledger still fails the block', () => {
  const t = tree();
  t.review({ agent: 'rev-e', model: 'gemini-3-pro', family: 'google', verdict: 'block' });
  const p = join(t.ledger.dir, 'reviews.jsonl');
  writeFileSync(p, `${readFileSync(p, 'utf8').trim().split('\n').slice(0, -1).join('\n')}\n`);
  commit(t.root);
  refused(t.roots, /evidence shows failed.*rev-e .* blocked the block/);
});

test('planted: signed reviews copied into a fresh ledger do not count', () => {
  const t = tree();
  t.review({ agent: 'rev-e', model: 'gemini-3-pro', family: 'google', verdict: 'block' });
  const fresh = join(t.intent, 'certification/ledger2/agents');
  mkdirSync(fresh, { recursive: true });
  writeFileSync(join(fresh, 'reviews.jsonl'), `${readFileSync(join(t.ledger.dir, 'reviews.jsonl'), 'utf8').trim().split('\n').slice(0, 2).join('\n')}\n`);
  commit(t.root);
  t.save({ ...clone(t.rec), reviews: { ...t.rec.reviews, ledger: 'certification/ledger2' } });
  refused({ ...t.roots, ledgerKey: undefined }, /review was issued into certification\/ledger of [0-9a-f]{12}, not this ledger of this repository/);
});

test('planted: a review after a gap in its key\'s chain does not count', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { sign: 'cert', chain: { seq: 7 } } }] });
  refused(roots, /rev-b's review comes after a gap in its key's chain/);
});

test('planted: a review whose chain link is forged does not count', () => {
  const { roots } = tree(undefined, { reviewers: [REVIEWERS[0]!, { ...REVIEWERS[1]!, raw: { sign: 'cert', chain: { prev: 'f'.repeat(64) } } }] });
  refused(roots, /rev-b's review comes after a gap in its key's chain/);
});

test('planted: the same signature wrapped another way is a replay', () => {
  const t = tree();
  const p = join(t.ledger.dir, 'reviews.jsonl');
  const lines = readFileSync(p, 'utf8').trim().split('\n');
  const copy = JSON.parse(lines[1]!) as ReviewRecord;
  const body = copy.signature!.split('\n').filter((l) => l && !l.startsWith('-----')).join('');
  const rewrapped = `-----BEGIN SSH SIGNATURE-----\n${body.replace(/.{1,60}/g, '$&\n')}-----END SSH SIGNATURE-----\n`;
  writeFileSync(p, `${[...lines, JSON.stringify({ ...copy, signature: rewrapped })].join('\n')}\n`);
  commit(t.root);
  refused({ ...t.roots, ledgerKey: undefined }, /rev-b's review is a replay: its signature is already in the ledger/);
});

test('planted: one model response recorded as the review of two blocks does not count', () => {
  const t = tree();
  t.review({ ...REVIEWERS[1]!, agent: 'rev-b2', block: 'lib', home: 'intent/library/packages/lib', response: 'resp-rev-b' });
  refused(t.roots, /rev-b's model response resp-rev-b is recorded as the review of more than one block/);
});

test('planted: a base that is HEAD, not on the protected branch, is refused', () => {
  const { roots } = tree();
  refused({ ...roots, base: 'HEAD' }, /evidence shows unknown.*the base [0-9a-f]{12} given is not on refs\/remotes\/origin\/main/);
});

test('planted: without the protected branch there is no trusted base', () => {
  const { roots } = tree();
  refused({ ...roots, trustedRef: 'refs/remotes/origin/nowhere' }, /the protected branch refs\/remotes\/origin\/nowhere is not fetched/);
});

test('planted: a record commit outside HEAD\'s history is refused', () => {
  const t = tree();
  const side = git(t.root, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'side');
  t.save({ ...clone(t.rec), commit: side });
  refused(t.roots, /the record's commit [0-9a-f]{12} is not in HEAD's history/);
});

test('planted: a ledger linked out of the intent folder is refused', () => {
  const t = tree();
  const away = mkdtempSync(join(tmpdir(), 'zthr-certify-ledger-'));
  made.push(away);
  mkdirSync(join(away, 'agents'), { recursive: true });
  writeFileSync(join(away, 'agents/reviews.jsonl'), readFileSync(join(t.ledger.dir, 'reviews.jsonl')));
  symlinkSync(away, join(t.intent, 'certification/outside'));
  t.save({ ...clone(t.rec), reviews: { ...t.rec.reviews, ledger: 'certification/outside' } });
  refused(t.roots, /the ledger certification\/outside is outside the intent folder/);
});

test('planted: a survivor the result lists as killed is found by the spot re-run of a module-level line', () => {
  const MODULE = mutant(6, LINES[5]!, '11');
  const t = tree({ killed: [ADD, TWICE, MODULE], survivors: [] });
  t.truth.killed = [ADD, TWICE];
  t.truth.survivors = [MODULE];
  refused(t.roots, /a re-run of blocks\/demo\/index\.ts \(lines 1-\d+\) has a surviving mutant the result does not list as surviving/);
});

test('planted: a survivor the result lists that the runner kills is refused', () => {
  const t = tree({ killed: [ADD], survivors: [TWICE], rulings: [ruling(TWICE, 'claude-opus-4-5', DEEPSEEK)] });
  t.truth.killed = [ADD, TWICE];
  t.truth.survivors = [];
  refused(t.roots, /the result lists a survivor in blocks\/demo\/index\.ts \(lines 1-\d+\) that a re-run does not find surviving/);
});

test('planted: a computed import leaves the hash unknown', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/late.ts'), "export const late = async (name: string) => import('../' + name + '/index.ts');\n");
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  refused(t.roots, /the hash cannot cover a computed import/);
});

test('planted: a file the block reads at run time is in the hash', () => {
  const t = tree();
  mkdirSync(join(t.intent, 'data'), { recursive: true });
  writeFileSync(join(t.intent, 'data/rates.json'), '{"rate":1}');
  writeFileSync(join(t.intent, 'blocks/demo/rates.ts'), "import { readFileSync } from 'node:fs';\nexport const rates = () => readFileSync(new URL('../../data/rates.json', import.meta.url), 'utf8');\n");
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  writeFileSync(join(t.intent, 'data/rates.json'), '{"rate":2}');
  commit(t.root);
  refused(t.roots, /the record was made on files hashing/);
});

test('planted: a run-time read outside the intent folder leaves the hash unknown', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/rates.ts'), "import { readFileSync } from 'node:fs';\nexport const rates = () => readFileSync(new URL('../../../elsewhere.json', import.meta.url), 'utf8');\n");
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  refused(t.roots, /the hash cannot cover a run-time read outside the intent folder/);
});

test('planted: a change to a package the imported package depends on makes the record stale', () => {
  const t = tree();
  const lock = (v: string) => JSON.stringify({ packages: { 'node_modules/yaml': { version: '2.9.1', integrity: 'sha512-x', dependencies: { tiny: '^1.0.0' } }, 'node_modules/tiny': { version: v, integrity: `sha512-${v}` } } });
  writeFileSync(join(t.intent, 'package-lock.json'), lock('1.0.0'));
  t.rerecord();
  writeFileSync(join(t.intent, 'package-lock.json'), lock('1.0.1'));
  commit(t.root);
  refused(t.roots, /the record was made on files hashing/);
});

test('planted: a package that claims a library block\'s name makes its record stale', () => {
  const t = tree();
  certifyLib(t);
  mkdirSync(join(t.intent, 'library/packages/zzz/src'), { recursive: true });
  writeFileSync(join(t.intent, 'library/packages/zzz/package.json'), JSON.stringify({ name: '@zthr/lib', main: 'src/index.ts' }));
  writeFileSync(join(t.intent, 'library/packages/zzz/src/index.ts'), 'export const lib = (): number => 1;\n');
  commit(t.root);
  refused(t.roots, /lib: the record says certified; the evidence shows unknown.*the record was made on files hashing/);
});

test('planted: a reviewer of a family that wrote the block, by git provenance, does not count', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/notes.md'), 'more');
  git(t.root, 'add', '-A');
  git(t.root, 'commit', '-q', '-m', 'notes\n\nCo-Authored-By: Claude Sonnet 4.5 <noreply@anthropic.com>');
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  t.review({ ...REVIEWERS[0]!, agent: 'rev-a2', response: 'resp-a2' });
  t.review({ ...REVIEWERS[1]!, agent: 'rev-b2', response: 'resp-b2' });
  t.save({ ...clone(t.rec), reviewers: [run('claude-sonnet-4-5', 'rev-a2'), run(DEEPSEEK, 'rev-b2')] });
  refused(t.roots, /rev-a2: not counted: claude-sonnet-4-5 is of the anthropic family, which wrote the block/);
});

test('planted: the session that wrote the block, named in its commit, cannot review it', () => {
  const t = tree();
  writeFileSync(join(t.intent, 'blocks/demo/notes.md'), 'more');
  git(t.root, 'add', '-A');
  git(t.root, 'commit', '-q', '-m', 'notes\n\nClaude-Session: rev-b');
  t.mutation(resultOf(blockHash(join(t.intent, 'blocks/demo')), [ADD, TWICE], []));
  t.rerecord();
  refused(t.roots, /"rev-b" reviewed the block and also wrote or certified it/);
});

test('planted: an author the admission records name, and the record does not, cannot review', () => {
  const t = tree();
  const sha = git(t.root, 'rev-parse', 'HEAD');
  writeFileSync(join(t.ledger.dir, 'changes', 'c1.json'), JSON.stringify({ id: 'c1', commit: git(t.root, 'log', '--format=%H', '-1', '--', 'intent/blocks/demo'), author: { role: 'builder', family: 'deepseek', agent: 'builder-9' } }));
  void sha;
  commit(t.root);
  refused(t.roots, /rev-b: not counted: deepseek-ai\/deepseek-v4\.1-flash-maas is of the deepseek family, which wrote the block/);
});

test('the gauge passes on this tree, and counts every catalogue entry once', () => {
  const r = spawnSync(process.execPath, ['src/cli.ts', 'certify', 'check', '--json'], { cwd: INTENT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = JSON.parse(r.stdout) as ReturnType<typeof check>;
  const cat = JSON.parse(readFileSync(join(INTENT, 'catalog/catalog.json'), 'utf8')) as { blocks: unknown[] };
  assert.equal(Object.values(out.counts).reduce((a, b) => a + b, 0), cat.blocks.length);
});
