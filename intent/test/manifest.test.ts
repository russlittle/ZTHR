import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { asks, manifest, manifestFiles, negated, unanswered } from '../src/manifest.ts';
import { load } from '../src/workspace.ts';
import { prepare } from '../src/pipeline.ts';
import { release } from '../src/release.ts';

const fx = (n: string) => readFileSync(new URL(`fixtures/${n}`, import.meta.url), 'utf8');
const files = [{ path: 'rough.md', text: fx('rough.md') }];
const readings = [JSON.parse(fx('reading-a.json')), JSON.parse(fx('reading-b.json'))];

test('the manifest is a bill of materials: every line traced, sourced and numbered in build order', () => {
  const m = manifest(prepare({ files, readings }));
  assert.ok(m.lines.length > 20);
  assert.deepEqual(m.lines.map((l) => l.find), m.lines.map((_, i) => i + 1));
  for (const l of m.lines) {
    assert.ok(l.why.length, `${l.part} says why it is there`);
    assert.ok(l.floor || l.balloons.length || l.why.some((w) => w.text.startsWith('Spec sheet:')), `${l.part} is on the floor, traced to a balloon, or set on the spec sheet`);
    if (l.source === 'stock' || l.source === 'modify') assert.ok(l.library.length, `${l.part} names the library block it comes from`);
    if (l.source === 'make: new') assert.ok(l.uses.every((f) => m.lines[f - 1]!.source !== 'make: new'), 'a feature is assembled from parts');
  }
  const total = Object.values(m.counts).reduce((a, b) => a + b, 0);
  assert.equal(total, m.lines.length);
});

test('every outcome is made new, assembled from the parts that build its balloons', () => {
  const p = prepare({ files, readings });
  const m = manifest(p);
  for (const o of p.statements.filter((s) => s.slot === 'outcome')) {
    const f = m.lines.find((l) => l.source === 'make: new' && l.balloons.includes(o.balloon));
    assert.ok(f, `outcome ${o.balloon} has a feature`);
  }
});

test('the schematic and the manifest match: every balloon is built, or left out or taken as given on purpose', () => {
  const m = manifest(prepare({ files, readings }));
  for (const t of m.trace) assert.ok(t.by.length || t.note || m.gaps.some((g) => g.balloon === t.balloon), `balloon ${t.balloon} is accounted for`);
});

test('the same schematic gives the same manifest, and the release carries it', () => {
  const a = manifest(prepare({ files, readings }));
  const b = manifest(prepare({ files, readings }));
  assert.deepEqual(a, b);
  const r = release(prepare({ files, readings }), { revision: 1 });
  const j = JSON.parse(r.files['build-manifest.json']!);
  assert.equal(j.schema, 'zthr-build-manifest/1');
  assert.equal(j.lines.length, a.lines.length);
  assert.ok(JSON.parse(r.files['manifest.json']!).files['build-manifest.json'], 'the build manifest is hashed with the package');
});

test('planted: a part the catalogue does not hold can never reach a manifest', async () => {
  const src = readFileSync(new URL('../src/manifest.ts', import.meta.url), 'utf8');
  const names = [...src.matchAll(/parts: \[([^\]]+)\]/g)].flatMap((m) => [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!));
  const baseline = JSON.parse(readFileSync(new URL('../catalog/baseline.json', import.meta.url), 'utf8')) as { parts: { part: string }[] };
  names.push(...baseline.parts.map((p) => p.part));
  const m = manifest(prepare({ files, readings }));
  assert.ok(names.length > 40);
  // Every name the rules call for is checked against the catalogue as the manifest is made; one that is not
  // there throws rather than appearing as a line nobody can build. A line the library search adds names a block
  // the library holds.
  const blocks = new Set((JSON.parse(readFileSync(new URL('../catalog/catalog.json', import.meta.url), 'utf8')) as { blocks: { name: string }[] }).blocks.map((b) => b.name));
  assert.ok(m.lines.every((l) => l.source === 'make: new' || names.includes(l.part) || (l.part === `Library block: ${l.from}` && blocks.has(l.from!))));
});

test('who maintains it: custom assemblies are the team’s, everything else the fleet’s, and the team minimum is inherited', () => {
  const m = manifest(prepare({ files, readings }));
  for (const l of m.lines) assert.equal(l.maintainedBy, l.source === 'make: new' ? 'local' : 'fleet', l.part);
  assert.equal(m.maintained.fleet + m.maintained.local, m.lines.length);
  const baseline = JSON.parse(readFileSync(new URL('../catalog/baseline.json', import.meta.url), 'utf8')) as { parts: { part: string }[] };
  for (const b of baseline.parts) assert.ok(m.lines.some((l) => l.part === b.part && l.floor), `${b.part} is inherited`);
});

test('planted: an outcome no part builds still appears, as a feature to make, never silently dropped', () => {
  const text = '# Odd\n\n## The end in mind\n\nPeople keep their bees alive.\n\n## What I want\n\n- Hives are checked every week\n';
  const m = manifest(prepare({ files: [{ path: 'odd.md', text }] }));
  assert.ok(m.lines.some((l) => l.source === 'make: new' && /Hives are checked/.test(l.part)));
});

const cpl = () => load({ dir: new URL('../factory/walks/cpl/ws', import.meta.url).pathname });

test('the library is searched for every need: what the rules leave to be made is answered by blocks, each with its reason', () => {
  const p = cpl();
  const m = manifest(p);
  const chosen = new Set(m.lines.flatMap((l) => l.library.map((b) => b.name)));
  const want = ['textfile', 'deidentify', 'model-panel', 'docx-write', 'sis-connector', 'workflow', 'assignment-rules', 'search', 'outbound', 'booking', 'icalendar', 'notifications-inbox', 'esign-envelope', 'document-seal', 'document-templates', 'pdf-forms', 'ocr-plan', 'exif-full', 'html-sanitize', 'llm-provider', 'prompt-store', 'token-count', 'embeddings', 'vector-index', 'rag', 'fuzzy-match', 'text-diff', 'scim', 'saml', 'change-feed', 'mail-queue', 'dkim-sign', 'alert-rules', 'status-pages', 'log-shipping', 'snapshot-restore', 'object-versioning', 'credential-vault', 'signing-keys', 'accessibility-checks'];
  assert.deepEqual(want.filter((b) => !chosen.has(b)), []);
  // Never silently: every line the search adds says what of the library answers which balloons.
  const added = m.lines.filter((l) => l.part.startsWith('Library block: '));
  assert.ok(added.length >= 30);
  for (const l of added) {
    assert.ok(l.source === 'stock' || l.source === 'modify', l.part);
    assert.ok(l.why.length && l.why.every((w) => w.text.startsWith('The library answers this: ') && w.balloons.length), l.part);
    assert.deepEqual(l.library.map((b) => b.name), [l.from]);
  }
  // A custom assembly is made from the blocks that answer its balloons.
  const essay = m.lines.find((l) => l.source === 'make: new' && /uploads any standard text file/.test(l.part))!;
  assert.ok(essay.uses.some((f) => m.lines[f - 1]!.from === 'textfile'));
  // What may answer part of a need is listed for a person, never added.
  const listed = [...m.lines.flatMap((l) => l.candidates), ...m.trace.flatMap((t) => t.candidates)];
  assert.ok(listed.length > 0);
  for (const c of listed) assert.ok(!added.some((l) => l.from === c.block), `${c.block} is listed or added, not both`);
});

test('the same datum gives the same manifest, library search and all', () => {
  assert.deepEqual(manifest(cpl()), manifest(cpl()));
});

test('negative rule: an intent that says payment details are never kept gets no payment or money parts', () => {
  const p = cpl();
  const m = manifest(p);
  for (const part of ['Payments', 'Money and rounding', 'Independent second implementation']) assert.ok(!m.lines.some((l) => l.part === part), part);
  assert.ok(!m.lines.some((l) => l.library.some((b) => b.name === 'payments' || b.name === 'money')));
  assert.deepEqual(m.denied.map((d) => d.id), ['payments-elsewhere']);
  assert.match(manifestFiles(m)['build-manifest.md']!, /## Ruled out by the intent/);
});

test('planted: take away the sentence that rules payments out, and the fee calls for money parts again', () => {
  const p = cpl();
  const without = { ...p, model: { ...p.model, context: p.model.context.filter((t) => !/payment details are never kept/.test(t)) } };
  const m = manifest(without);
  assert.deepEqual(m.denied, []);
  assert.ok(m.lines.some((l) => l.part === 'Money and rounding'));
  // And a person who asks to pay online gets Payments, until the intent says payments are taken elsewhere.
  const pay = { ...without, statements: [...without.statements, { ...without.statements.find((s) => s.slot === 'constraints' && s.supplied.kind === 'person')!, balloon: 999, text: 'Students pay online for the assessment' }] };
  assert.ok(manifest(pay).lines.some((l) => l.part === 'Payments'));
  assert.ok(!manifest({ ...pay, model: p.model }).lines.some((l) => l.part === 'Payments'));
});

test('a rule fires on what the intent asks for, never on what it rules out', () => {
  assert.equal(asks(/\bpayments?\b/i, 'payment details are never kept here, only that a fee was posted'), false);
  assert.equal(asks(/\bpayments?\b/i, 'no payments are taken'), false);
  assert.equal(asks(/\bpayments?\b/i, 'Students make a payment for the assessment'), true);
  assert.equal(asks(/\bpayments?\b/i, 'payment details are never kept here; a payment is confirmed by the bursar'), true);
  assert.ok(negated('we never take card payments', 19, 8));
  // A condition is not a ruling-out: what a person has not chosen to share still calls for control of sharing.
  assert.ok(!negated('never: staff see anything the person has not chosen to share', 55, 5));
  // "in charge" is not a charge.
  const p = cpl();
  assert.ok(p.statements.some((s) => /faculty in charge/.test(s.text)));
  const without = { ...p, model: { ...p.model, context: [] } };
  assert.ok(!manifest(without).lines.some((l) => l.part === 'Payments'));
});

test('planted: drop what the library search added, and the custom assemblies it answers are found by hand', () => {
  const m = manifest(cpl());
  assert.deepEqual(unanswered(m), []);
  const stripped = m.lines.filter((l) => !l.part.startsWith('Library block: ')).map((l) => ({ ...l, why: l.why.filter((w) => !w.text.startsWith('The library answers this: ')), balloons: l.balloons }));
  const found = unanswered({ lines: stripped, denied: m.denied });
  assert.ok(found.length > 5);
  assert.ok(found.some((f) => f.block === 'textfile'));
  for (const f of found) assert.equal(stripped.find((l) => l.find === f.find)!.source, 'make: new');
});
