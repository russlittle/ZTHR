import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gather } from '../tools/examples.ts';
import { EXAMPLES, exampleCopy, examplePicker, exampleStage, openedMessage, stateLabel, untouchedCopyOf, type ExampleCopy } from '../src/studio/examples.ts';
import { untouchedExample } from '../src/studio/example.ts';
import { exampleFlow } from '../src/console/pipeline.ts';
import { products, stash } from '../src/console/products.ts';
import { prepare } from '../src/pipeline.ts';
import { release } from '../src/release.ts';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));
const copies = new Map(EXAMPLES.map((e) => [e.slug, exampleCopy(e.slug)]));
const copyOf = (slug: string) => copies.get(slug)!;

/** Rebuild a released revision from what it was built from, as the studio does before handing over a download. */
function rebuilt(c: ExampleCopy, k: number) {
  const r = c.releases[k]!;
  const before = c.releases[k - 1];
  const p = prepare({ files: [{ path: r.inputs.path, text: r.inputs.words }, ...(r.inputs.provided ? [r.inputs.provided] : [])], readings: r.inputs.readings, answers: r.inputs.answers, journeys: r.inputs.journeys, options: r.inputs.options, people: r.inputs.people, ...(before ? { prior: before.balloons } : {}) });
  return release(p, { revision: r.revision, ...(before ? { prior: { revision: before.revision, datum: before.datum }, reason: r.reason ?? '' } : {}) });
}

// ---------------------------------------------------------------- what ships

test('the gathered examples file matches the example folders: run node tools/examples.ts --write after editing one', () => {
  assert.equal(readFileSync(join(HERE, 'examples/examples.json'), 'utf8'), gather());
});

test('the examples between them show every step from open questions to a second released revision', () => {
  assert.ok(EXAMPLES.length >= 5, 'five or more examples');
  assert.equal(new Set(EXAMPLES.map((e) => e.slug)).size, EXAMPLES.length, 'each has its own slug');
  assert.equal(new Set(EXAMPLES.map((e) => e.meta.product)).size, EXAMPLES.length, 'each has its own product name');
  const states = new Set(EXAMPLES.map((e) => e.meta.state));
  for (const s of ['questions', 'readback', 'signed', 'released'] as const) assert.ok(states.has(s), `one is shown ${s}`);
  assert.ok(EXAMPLES.some((e) => e.meta.state === 'released' && e.revisions.length === 1), 'one is released at revision 1');
  assert.ok(EXAMPLES.some((e) => e.meta.state === 'released' && e.revisions.length >= 2), 'one is released at revision 2');
  assert.ok(EXAMPLES.some((e) => e.schema), 'one brings in a schema the team already has');
  assert.ok(EXAMPLES.some((e) => e.meta.options?.compliance?.includes('hipaa') && e.meta.state === 'questions'), 'one has HIPAA in scope with redlines still open');
});

// ---------------------------------------------------------------- through the engine

test('every example reaches the state it declares, worked out by the studio\'s own rule', () => {
  for (const e of EXAMPLES) {
    const c = copyOf(e.slug);
    assert.equal(exampleStage(c), e.meta.state, e.slug);
    const p = prepare({ files: [{ path: c.path, text: c.words }, ...(c.provided ? [c.provided] : [])], readings: c.readings, answers: c.answers, journeys: c.journeys, options: c.options, people: { holder: c.holder, tune: c.tune }, ...(c.releases.length ? { prior: c.releases.at(-1)!.balloons } : {}) });
    assert.deepEqual(p.unread, [], `${e.slug}: its sample readings are read`);
    if (e.meta.state === 'questions') {
      assert.ok(p.questions.length > 0, `${e.slug}: redlines still open`);
      assert.equal(c.signed, null);
    } else assert.equal(p.questions.length, 0, `${e.slug}: no redlines left`);
    if (e.meta.state === 'signed' || e.meta.state === 'released') assert.equal(c.signed?.by, e.meta.holder.name, `${e.slug}: signed by its holder`);
    assert.equal(c.releases.length, e.meta.state === 'released' ? e.revisions.length : 0, `${e.slug}: revisions issued`);
    assert.ok(c.releases.every((r) => r.ready), `${e.slug}: every revision issued is released, not a draft`);
    for (const id of Object.keys(c.answers)) assert.notEqual(c.asked[id], id, `${e.slug}: the question for ${id} is kept for "Your answers"`);
  }
});

test('a released example is computed, not stored: every revision rebuilds to its package, and a second load is the same', () => {
  for (const e of EXAMPLES) {
    const again = exampleCopy(e.slug);
    assert.deepEqual(again, copyOf(e.slug), `${e.slug} loads the same every time`);
    assert.deepEqual(JSON.parse(JSON.stringify(again)), again, `${e.slug} survives being saved and read back`);
    assert.equal(exampleStage(JSON.parse(JSON.stringify(again)) as ExampleCopy), e.meta.state, `${e.slug} keeps its state through a save`);
    again.releases.forEach((r, k) => assert.equal(JSON.parse(rebuilt(again, k).files['manifest.json']!).package, r.package, `${e.slug} revision ${r.revision} rebuilds to the same bytes`));
  }
});

test('the second revision carries a change notice with its reason', () => {
  const e = EXAMPLES.find((x) => x.revisions.length >= 2)!;
  const c = copyOf(e.slug);
  const notice = rebuilt(c, 1).files['change-notice.md'];
  assert.ok(notice, 'a change notice is in the package');
  assert.match(notice, /revision 1 to 2/);
  assert.ok(notice.includes(c.releases[1]!.reason!), 'it says why');
  assert.match(notice, /added/);
});

test('the example with a schema keeps it as provided', () => {
  const e = EXAMPLES.find((x) => x.schema)!;
  const c = copyOf(e.slug);
  assert.equal(c.provided?.path, e.schema!.path);
  assert.match(c.provided!.text, /model \w+ \{/);
});

// ---------------------------------------------------------------- never the factory's, never the person's

test('no example carries the reference product or its data, and every one says it is an example', () => {
  for (const e of EXAMPLES) {
    const c = copyOf(e.slug);
    const all = JSON.stringify({ e, c, files: c.releases.map((_, k) => rebuilt(c, k).files) });
    assert.doesNotMatch(all, /advocate/i, `${e.slug} has no Student Advocate data`);
    assert.match(e.meta.product, /\(example\)$/, `${e.slug} is named as an example`);
    assert.notEqual(e.meta.line.name, 'Student success', `${e.slug} is not in the reference line`);
    assert.match(e.meta.holder.name, /\(an example\)$/, `${e.slug}'s holder is made up and says so`);
    assert.ok(e.readings.length >= 2 && e.readings.every((r) => /^sample-/.test((r as { family: string }).family)), `${e.slug}'s readings are labelled as samples`);
  }
});

test('an example\'s flow is marked as an example, opens a copy, and is never the factory\'s or the studio\'s', () => {
  for (const e of EXAMPLES) {
    const f = exampleFlow(e.slug)!;
    assert.equal(f.source, 'example');
    assert.equal(f.id, `example:${e.slug}`);
    assert.equal(f.where, `/intent?example=${e.slug}`);
    assert.equal(f.product, e.meta.product);
    const intent = f.stages.find((s) => s.key === 'intent')!;
    assert.equal(intent.light, e.meta.state === 'released' ? 'pass' : e.meta.state === 'questions' ? 'fail' : 'waiting', `${e.slug}: the intent lamp shows its state`);
  }
});

// ---------------------------------------------------------------- the picker and the copies

test('the picker lists every example once, as a button that opens it, in plain words', () => {
  const html = examplePicker();
  for (const e of EXAMPLES) {
    assert.equal(html.split(`data-example="${e.slug}"`).length - 1, 1, `${e.slug} is listed once`);
    assert.ok(html.includes(stateLabel(e)), `${e.slug} says where it stands`);
    assert.doesNotMatch(openedMessage(e), /undefined|null/);
  }
  assert.equal((html.match(/<button type="button"/g) ?? []).length, EXAMPLES.length);
  assert.doesNotMatch(html, /\(example\)/, 'the list is already of examples, so names are not repeated with it');
});

test('every open is a fresh copy: changing one does not change the next', () => {
  for (const e of EXAMPLES) {
    const a = exampleCopy(e.slug);
    a.words += '- And text them\n';
    (a.readings[0] as { problem: string }).problem = 'changed';
    a.answers['mine'] = { pick: 'x' };
    a.releases.pop();
    a.holder.name = 'Someone else';
    const b = exampleCopy(e.slug);
    assert.deepEqual(b, copyOf(e.slug), `${e.slug} opens as it ships`);
  }
});

test('an untouched copy is told apart from one the person has worked on', () => {
  for (const e of EXAMPLES) {
    const c = copyOf(e.slug);
    assert.equal(untouchedCopyOf(c), e.slug, `${e.slug} as it opens`);
    assert.equal(untouchedExample(c), true);
    const changed: Partial<ExampleCopy>[] = [
      { words: `${c.words}- One more line\n` },
      { answers: { ...c.answers, extra: { pick: 'a' } } },
      { readings: c.readings.slice(1) },
      { releases: c.releases.length ? c.releases.slice(0, -1) : [{ ...c.releases[0], package: 'x' } as never] },
      { signed: c.signed ? null : { datum: 'x', at: 'now' } },
      { journeys: { accepted: ['j1'], own: [] } },
      { options: { ...c.options, feedback: 'off' } },
      { provided: c.provided ? null : { path: 'schema.prisma', text: 'model A { id Int @id }' } },
      { tune: { volunteers: { device: 'phone' } } },
    ];
    for (const ch of changed) assert.equal(untouchedCopyOf({ ...c, ...ch }), null, `${e.slug}: ${Object.keys(ch)[0]} changed`);
  }
  assert.equal(untouchedCopyOf({ words: '' }), null);
  assert.equal(untouchedCopyOf({ words: '# Something of my own\n' }), null);
});

test('an untouched example is neither listed nor kept as one of the person\'s products; a changed one is both', () => {
  const store = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown };
  const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  try {
    for (const e of EXAMPLES) {
      store.clear();
      const c = copyOf(e.slug);
      store.set('intent-studio:v1', JSON.stringify({ v: 1, ...c, view: 'map', savedAt: '2026-11-29T10:00:00Z' }));
      assert.deepEqual(products(), [], `${e.slug} untouched is not listed`);
      stash();
      assert.equal(store.get('intent-studio:library:v1'), undefined, `${e.slug} untouched is not kept`);
      store.set('intent-studio:v1', JSON.stringify({ v: 1, ...c, words: `${c.words}- Text me too\n` }));
      assert.deepEqual(products().map((p) => [p.name, p.open]), [[e.meta.product, true]], `${e.slug} changed is listed`);
      stash();
      assert.ok(JSON.parse(store.get('intent-studio:library:v1')!)[e.meta.product], `${e.slug} changed is kept whole`);
    }
  } finally {
    if (before === undefined) delete g.localStorage;
    else g.localStorage = before;
  }
});
