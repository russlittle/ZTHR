import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { nextNextNext } from '../src/defaults.ts';
import { plan, run, type BomLine, type Order } from '../src/floor.ts';
import { prepare } from '../src/pipeline.ts';
import { gauges } from '../src/release.ts';
import { assemble, GENERATED, importedBlocks, parseFloorLog, productDocs, stale, writeDocs, type Library, type Raw } from '../src/productdocs.ts';
import { glossary, namesRole, ownWords, roles, sampleData, wayOf } from '../src/handbook.ts';
import { evidence, stateOf } from '../src/evidence.ts';
import { codedocs, docText, modules } from '../src/codedocs.ts';

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const input = { files: [{ path: 'rough.md', text: fx('rough.md') }], readings: [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))] };
const prepared = prepare(input);
const walked = nextNextNext(input as never);
const gs = gauges(prepared);
const library: Library = { tests: (b) => (b === 'audit' ? 12 : 0), mutation: (b) => (b === 'audit' ? { score: 91.5, mutants: 200, killed: 183, survived: 17, ranAt: '2026-11-01T00:00:00.000Z' } : null) };
const raw = (over: Partial<Raw> = {}): Raw => ({
  prepared,
  sources: input.files,
  walked,
  history: [],
  floorLog: '',
  product: 'demo',
  files: { 'src/app/app.ts': '/** The app. */\nexport const x = 1;\n' },
  library,
  signed: new Set(),
  ...over,
});
const IMPL = (id: string) => ({
  [`src/journeys/${id}.ts`]: 'export async function walk() {}\n',
  'src/journeys/index.ts': `export { walk } from './${id}.ts';\n`,
});

test('every person on the schematic gets a guide, every doc is in the library index, and every Markdown file says it is generated', () => {
  const r = assemble(raw());
  const out = productDocs(r);
  const people = prepared.statements.filter((s) => s.slot === 'people');
  assert.ok(people.length > 0);
  assert.equal(Object.keys(out).filter((p) => p.startsWith('docs/training/')).length, r.review.people.length);
  const index = JSON.parse(out['docs/index.json']!) as { docs: { path: string; role: string; title: string }[] };
  const md = Object.keys(out).filter((p) => p.endsWith('.md')).sort();
  assert.deepEqual(index.docs.map((d) => d.path).sort(), md, 'the training library lists every doc, and nothing else');
  for (const p of md) assert.ok(out[p]!.startsWith(GENERATED), `${p} says it is generated`);
  for (const p of md.filter((x) => x.startsWith('docs/training/'))) {
    for (const h of ['## Who this is for', '## What you come to do', '## What will never happen to you or for you', '## Quick reference card', '## Train the trainer: a 60-minute session']) assert.ok(out[p]!.includes(h), `${p} has ${h}`);
  }
  assert.match(out['docs/overview.md']!, /```mermaid\nerDiagram/);
  assert.match(out['docs/overview.md']!, /```mermaid\nflowchart TD/);
  assert.deepEqual(productDocs(assemble(raw())), out, 'the same records make the same bytes');
});

test('a train-the-trainer plan always adds up to 60 minutes', () => {
  const out = productDocs(assemble(raw()));
  for (const [p, t] of Object.entries(out).filter(([k]) => k.startsWith('docs/training/'))) {
    const sec = t.slice(t.indexOf('## Train the trainer'));
    const mins = [...sec.matchAll(/^\| (\d+) \|/gm)].reduce((n, m) => n + Number(m[1]), 0);
    assert.equal(mins, 60, p);
  }
});

test('planted: a journey skeleton is planned, never done; an implemented journey is counted, and its task is no longer planned', () => {
  const g = gs[0]!;
  const skeleton = assemble(raw({ files: { [`tests/journeys/${g.id}.ts`]: '// export async function walk() {}\n' } }));
  assert.equal(skeleton.implemented.get(g.id), false);
  assert.equal(evidence(skeleton).journeys.implemented, 0);
  assert.ok(roles(skeleton).every((x) => x.tasks.every((t) => t.status === 'planned')), 'nothing is described as done');
  assert.doesNotMatch(productDocs(skeleton)['docs/about.md']!, /\b[1-9]\d* of \d+ journeys implemented/);

  const built = assemble(raw({ files: IMPL(g.id) }));
  assert.equal(built.implemented.get(g.id), true);
  assert.equal(evidence(built).journeys.implemented, 1);
  const task = roles(built).flatMap((x) => x.tasks).find((t) => t.walks.some((w) => w.id === g.id))!;
  assert.notEqual(task.status, 'planned');
  const notIndexed = assemble(raw({ files: { [`src/journeys/${g.id}.ts`]: 'export async function walk() {}\n', 'src/journeys/index.ts': '' } }));
  assert.equal(notIndexed.implemented.get(g.id), false, 'an implementation the journeys index does not export is not counted');
});

test('planted: the floor log gives every attempt, refused ones included, and a line that is not an attempt is left out', () => {
  const log = [
    JSON.stringify({ order: '000-scaffold', accepted: false, failed: 'node --test "src/app/**/*.test.ts"', at: '2026-11-30T06:08:39.475Z' }),
    'not json',
    JSON.stringify({ hello: 'world' }),
    JSON.stringify({ order: '000-scaffold', accepted: true, failed: null, at: '2026-11-30T06:09:07.595Z' }),
  ].join('\n');
  assert.equal(parseFloorLog(log).length, 2);
  const e = evidence(assemble(raw({ floorLog: log })));
  assert.deepEqual(e.floor.attempts.map((a) => a.accepted), [false, true]);
  assert.deepEqual(e.floor.accepted, ['000-scaffold']);
  assert.equal(e.floor.waiting, e.floor.orders - 1);
  assert.equal(Object.values(e.floor.byKind).reduce((a, b) => a + b, 0), e.floor.orders);
  const md = productDocs(assemble(raw({ floorLog: log })))['docs/as-built.md']!;
  assert.match(md, /not accepted: `node --test "src\/app\/\*\*\/\*\.test\.ts"`/, 'the refusal is shown, with the command that refused it');
});

test('planted: the blocks are the ones the source imports, with their tests and mutation, and an unmeasured block says so', () => {
  const files = {
    'src/a.ts': "import { log } from '../../intent/blocks/audit/index.ts';\nimport x from 'yaml';\n",
    'src/b.ts': "const m = await import('../../../intent/blocks/costmeter/index.ts');\n// intent/blocks/notimported/ in a comment\n",
    'README.md': "import '../intent/blocks/readme/index.ts'",
  };
  assert.deepEqual(importedBlocks(files), ['audit', 'costmeter']);
  const e = evidence(assemble(raw({ files })));
  assert.deepEqual(e.blocks, [
    { name: 'audit', tests: 12, mutation: { score: 91.5, mutants: 200, killed: 183, survived: 17, ranAt: '2026-11-01T00:00:00.000Z' } },
    { name: 'costmeter', tests: 0, mutation: null },
  ]);
  const md = productDocs(assemble(raw({ files })))['docs/as-built.md']!;
  assert.match(md, /\| audit \| 12 \| 91\.5% \| 183 of 200 \|/);
  assert.match(md, /\| costmeter \| 0 \| not measured \|/);
});

test('pilot until a revision is issued, released until a person signs every gauge, and only then signed; the About page says the same', () => {
  const base = assemble(raw());
  assert.equal(stateOf(base).is, 'pilot');
  const h = [{ revision: 1, package: 'abc', reason: null, ready: true, openQuestions: 0 }];
  assert.equal(stateOf({ ...base, history: h }).is, 'released');
  assert.equal(stateOf({ ...base, history: h, signed: new Set(gs.slice(1).map((g) => g.id)) }).is, 'released', 'one unsigned gauge is enough to hold it');
  assert.equal(stateOf({ ...base, history: [{ ...h[0]!, ready: false }], signed: new Set(gs.map((g) => g.id)) }).is, 'released', 'not ready is not signed');
  assert.equal(stateOf({ ...base, history: h, signed: new Set(gs.map((g) => g.id)) }).is, 'signed');
  const about = productDocs(base)['docs/about.md']!;
  assert.match(about, /as a pilot/);
  assert.doesNotMatch(about, /signed\./);
});

test('the evidence carries the package hash, the balloons and the review grades of the walk', () => {
  const r = assemble(raw());
  const e = evidence(r);
  assert.equal(e.intent.package, r.manifest.package);
  assert.match(e.intent.package, /^[0-9a-f]{64}$/);
  assert.equal(e.intent.balloons, Math.max(...prepared.statements.map((s) => s.balloon)));
  assert.equal(e.review.overall, walked.review.overall);
  assert.deepEqual(e.review.raters.map((x) => x.name), walked.review.panel.map((x) => x.name));
  assert.equal(e.review.people.length, walked.review.people.length);
  assert.equal(e.journeys.total, gs.length);
});

test('roles: a line names a role by its whole name, a part of it, or a word only it has', () => {
  assert.deepEqual(ownWords('faculty mentors', ['faculty evaluators and the faculty academic review committee', 'students']), ['mentor']);
  assert.ok(namesRole('Office of Prior Learning staff must be able to post the fee', 'Office of Prior Learning staff', []));
  assert.ok(namesRole('the committee approves it', 'faculty evaluators and the faculty academic review committee', ['committee']));
  assert.ok(!namesRole('a student writes the essay', 'faculty mentors', ['mentor']));
  assert.equal(wayOf('first-time-x'), 'for the first time, with no help');
  assert.equal(wayOf('anything-else'), 'as written in the intent');
  assert.deepEqual(sampleData('insert into "person" ("id") values\n  (\'syn-person-1\'),\n  (\'syn-person-2\');\n'), [{ table: 'person', rows: 2 }]);
  assert.deepEqual(sampleData(undefined), []);
});

test('the glossary takes words the intent defines, acronyms after what they name, and the records it keeps; a restatement is not a definition', () => {
  const r = assemble(
    raw({
      sources: [{ path: 'intent.md', text: 'The essay is split into learning (what the student knows and can do) and experience (what they did, where and for how long). How it works today (iCPL): it is slow. Grades are B or better (B or better for graduate). Sent to the student information system (Banner at the university today). Identity is shown where the process needs it (for example the interview).' }],
    }),
  );
  const g = glossary(r);
  const t = (x: string) => g.find((y) => y.term === x);
  assert.equal(t('learning')?.meaning, 'what the student knows and can do');
  assert.equal(t('experience')?.meaning, 'what they did, where and for how long');
  assert.equal(t('iCPL')?.meaning, 'How it works today');
  assert.equal(t('student information system')?.meaning, 'Banner at the university today');
  assert.equal(t('better'), undefined, 'a bracket that repeats the word defines nothing');
  assert.ok(!g.some((x) => /needs it$/.test(x.term)), 'a clause is not a term');
  assert.deepEqual(g.map((x) => x.term), [...g.map((x) => x.term)].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
});

test('the code reference: module docs, every export with its doc and signature and line, the tests that name it, and the import graph', () => {
  const files = {
    'src/a.ts': "/**\n * Module A does things.\n */\nimport { b } from './b.ts';\nimport { load } from '../../intent/blocks/config/index.ts';\n\n/** Adds one. */\nexport function inc(n: number): number {\n  return n + 1;\n}\n\nexport const twice = (n: number) => {\n  return n * 2;\n};\n\nexport class Box {\n  /** Opens. */\n  open(): void {}\n  private secret(): void {}\n}\nconst hidden = 1;\n",
    'src/b.ts': '/** The b module. */\nexport const b = 2;\n',
    'src/a.test.ts': "import { inc } from './a.ts';\ntest('inc adds one', () => {});\nit('again', () => {});\n",
  };
  const ms = modules(files);
  assert.deepEqual(ms.map((m) => m.path), ['src/a.ts', 'src/b.ts'], 'test files are not modules');
  const a = ms[0]!;
  assert.equal(a.doc, 'Module A does things.');
  assert.deepEqual(a.imports, ['src/b.ts']);
  assert.deepEqual(a.external, ['block: config']);
  assert.deepEqual(a.exports.map((x) => x.name), ['inc', 'twice', 'Box'], 'only exports');
  const inc = a.exports[0]!;
  assert.equal(inc.doc, 'Adds one.');
  assert.equal(inc.signature, 'export function inc(n: number): number', 'the signature, never the body');
  assert.equal(inc.line, 8);
  assert.deepEqual(inc.tests, ['src/a.test.ts']);
  assert.equal(a.exports[1]!.doc, null, 'no doc comment is reported as none');
  assert.equal(a.exports[1]!.signature, 'export const twice = (n: number) =>');
  assert.doesNotMatch(a.exports[2]!.signature, /secret/, 'private members are not the API');
  assert.equal(ms[1]!.doc, 'The b module.', 'a doc that opens the file is the module’s');
  assert.equal(ms[1]!.exports[0]!.doc, null);
  const md = codedocs(files, 'demo');
  assert.match(md, /src_a_ts --> src_b_ts/);
  assert.match(md, /src_a_ts --> block__config/);
  assert.match(md, /\[src\/a\.ts, line 8\]\(\.\.\/src\/a\.ts#L8\)/);
  assert.match(md, /_Undocumented: no doc comment._/);
  assert.match(md, /\| \[src\/a\.test\.ts\]\(\.\.\/src\/a\.test\.ts\) \| 2 \|/);
  assert.equal(docText('/** One\n * two\n */'), 'One\ntwo');
});

test('planted: a doc edited by hand is stale, a doc made no more is removed, and a file a person wrote is left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdocs-'));
  const want = productDocs(assemble(raw()));
  assert.equal(stale(dir, want).length, Object.keys(want).length, 'nothing written yet: everything is stale');
  writeDocs(dir, want);
  assert.deepEqual(stale(dir, want), []);
  writeFileSync(join(dir, 'docs/about.md'), `${readFileSync(join(dir, 'docs/about.md'), 'utf8')}\nAll journeys pass.\n`);
  assert.deepEqual(stale(dir, want), ['docs/about.md'], 'a claim typed by hand is caught');
  writeFileSync(join(dir, 'docs/training/old-role.md'), `${GENERATED}\n\n# Old\n`);
  writeFileSync(join(dir, 'docs/notes.md'), '# A person wrote this\n');
  assert.deepEqual(stale(dir, want), ['docs/about.md', 'docs/training/old-role.md']);
  writeDocs(dir, want);
  assert.equal(existsSync(join(dir, 'docs/training/old-role.md')), false);
  assert.equal(existsSync(join(dir, 'docs/notes.md')), true);
  assert.deepEqual(stale(dir, want), []);
});

test('the floor makes the docs again after every accepted order, and never after a refused one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-docs-'));
  const orders = join(dir, 'orders');
  mkdirSync(orders);
  const line = (find: number, part: string): BomLine => ({ find, part, source: 'make: new', balloons: [], journeys: [] });
  const base = plan([line(1, 'A'), line(2, 'B')], { pilot: true }).slice(1);
  const a: Order = { ...base[0]!, after: [], acceptance: ['test -f built-a'] };
  const b: Order = { ...base[1]!, after: [], acceptance: ['false'] };
  for (const o of [a, b]) writeFileSync(join(orders, `${o.id}.json`), JSON.stringify(o));
  const calls: string[] = [];
  const seen = (d: string): void => {
    calls.push(d);
  };
  run(orders, dir, 'true', () => new Date(), [], seen);
  assert.deepEqual(calls, [], 'nothing accepted, nothing made');
  run(orders, dir, 'touch built-a', () => new Date(), [], seen);
  assert.deepEqual(calls, [dir], 'once, for the one accepted order');
});

test('intent docs-product writes the docs from a workspace and a product, and --check fails when one is stale', () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-product-'));
  const ws = join(root, 'ws');
  for (const d of ['sources', 'readings']) mkdirSync(join(ws, d), { recursive: true });
  writeFileSync(join(ws, 'sources', 'rough.md'), fx('rough.md'));
  writeFileSync(join(ws, 'readings', 'a.json'), fx('reading-a.json'));
  writeFileSync(join(ws, 'readings', 'b.json'), fx('reading-b.json'));
  writeFileSync(join(ws, 'answers.json'), '{}\n');
  writeFileSync(join(ws, 'history.jsonl'), '');
  const product = join(root, 'demo');
  mkdirSync(join(product, 'src'), { recursive: true });
  writeFileSync(join(product, 'src', 'main.ts'), '/** Starts it. */\nexport function main(): void {}\n');
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const go = (...a: string[]) => spawnSync(process.execPath, [cli, 'docs-product', '--workspace', ws, '--product', product, ...a], { encoding: 'utf8' });
  assert.equal(go('--check').status, 1, 'nothing written yet');
  assert.equal(go().status, 0);
  assert.equal(go('--check').status, 0);
  assert.match(readFileSync(join(product, 'docs', 'code.md'), 'utf8'), /function `main`/);
  writeFileSync(join(product, 'src', 'main.ts'), '/** Starts it. */\nexport function main(): void {}\nexport const added = 1;\n');
  const s = go('--check');
  assert.equal(s.status, 1, 'a change to the source makes the code reference stale');
  assert.match(s.stdout, /docs\/code\.md/);
  assert.equal(spawnSync(process.execPath, [cli, 'docs-product'], { encoding: 'utf8' }).status, 2);
});
