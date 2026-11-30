import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answering, expand, LIBRARY, MODIFY, reachable, sentences, type LibraryBlock } from '../src/answers.ts';
import { draft, leadComment } from '../tools/answers.ts';

const root = new URL('..', import.meta.url).pathname;

test('every library block declares the needs it answers', () => {
  assert.ok(LIBRARY.length >= 330);
  for (const b of LIBRARY) {
    assert.ok(b.answers.length > 0, `${b.name} says what it answers`);
    for (const a of b.answers) assert.ok(a.trim().length > 0, `${b.name} has no empty answer`);
    if (b.infrastructure !== undefined) assert.ok(b.infrastructure.trim().length > 10, `${b.name} says why it is infrastructure only`);
  }
});

test('gate: every block can be reached by a need, or is declared infrastructure only with a reason', () => {
  const unreachable = LIBRARY.filter((b) => !b.infrastructure && !reachable(b)).map((b) => b.name);
  assert.deepEqual(unreachable, [], 'a block no need reaches is a block no intent is ever built from: sharpen its answers in catalog.json');
});

test('gate: every block built here is in the catalogue, so none lands outside the search', () => {
  const dirs = readdirSync(join(root, 'blocks')).filter((d) => statSync(join(root, 'blocks', d)).isDirectory());
  const homes = new Set(LIBRARY.flatMap((b) => (b.home ? [b.home] : [])));
  assert.deepEqual(dirs.filter((d) => !homes.has(`intent/blocks/${d}`)), []);
});

test('planted: a block with no answers, a one-word answer, or an answer copied from another block is unreachable', () => {
  const add = (b: Partial<LibraryBlock>): LibraryBlock[] => [...LIBRARY, { name: 'planted', purpose: 'planted', requires: [], tests: 0, answers: [], ...b } as LibraryBlock];
  const none = add({ answers: [] });
  assert.equal(reachable(none.at(-1)!, none), null);
  const word = add({ answers: ['queues'] });
  assert.equal(reachable(word.at(-1)!, word), null);
  const copied = add({ answers: [...LIBRARY.find((b) => b.name === 'booking')!.answers] });
  assert.equal(reachable(copied.at(-1)!, copied), null, 'a copy is found only behind the block it was copied from');
  const own = add({ answers: ['keep bee hives alive through a hard winter by weighing each hive'] });
  assert.equal(reachable(own.at(-1)!, own), 'keep bee hives alive through a hard winter by weighing each hive');
});

test('a need finds the block that answers it, by its words or by the words people use for the same thing', () => {
  const top = (need: string) => answering(need).filter((m) => m.confidence >= MODIFY).map((m) => m.block);
  assert.ok(top('evaluators interview the student in real time').includes('booking'));
  assert.ok(top('forms as Word and PDF').includes('pdf-forms'));
  assert.ok(top('identifying details are removed by plain code before any model call').includes('deidentify'));
  assert.ok(top('the registrar must receive each award once, with every field Banner needs, and confirms it back').includes('sis-connector'));
  assert.ok(top('every screen and generated form meets WCAG 2.1 AA').includes('accessibility-checks'));
  // Synonyms widen the search: "interview" reaches the words of booking's answers.
  assert.ok(expand('an interview').widened.has('appointment'));
  assert.deepEqual(top('bees'), []);
  assert.deepEqual(top('fees are for the assessment service'), []);
});

test('one shared word is a coincidence, not an answer', () => {
  // "past" is a word of html-sanitize's answer by stem ("pasted"), but a past report is not pasted text.
  assert.ok(!answering('a past report').some((m) => m.block === 'html-sanitize' && m.confidence >= MODIFY));
});

test('the same need always finds the same blocks, in the same order', () => {
  const need = 'Every view, change and decision is recorded with who, when and why in a log nobody can edit or delete';
  assert.deepEqual(answering(need), answering(need));
  assert.ok(answering(need).length > 0);
});

test('a long statement is searched sentence by sentence', () => {
  assert.deepEqual(sentences('Hives weighed. Queens marked; frames counted (with a long aside that runs on for a while).'), ['Hives weighed.', 'Queens marked;', 'frames counted', 'with a long aside that runs on for a while .']);
});

test('drafted answers come from the purpose clauses and the opening sentence, without fragments', () => {
  const a = draft('Work assigned round-robin, least-loaded, by skill or by weight, within shifts and capacity, with fair shares and overrides', 'Assignment rules. Work goes to the right person.');
  assert.ok(a.every((x) => x.split(' ').length >= 3));
  assert.ok(a.some((x) => /round-robin/.test(x)));
  assert.ok(!a.includes('least-loaded'), 'a one-word clause is a fragment, not a need');
  assert.deepEqual(draft('Tiny', ''), ['tiny'], 'a block whose purpose has no clause long enough still answers its purpose');
  assert.equal(leadComment('/**\n * Line one.\n * Line two.\n */\nexport const x = 1;'), 'Line one. Line two.');
});

test('the catalogue is generated: importing the reference library again changes nothing', () => {
  const out = mkdtempSync(join(tmpdir(), 'catalog-'));
  copyFileSync(join(root, 'catalog', 'catalog.json'), join(out, 'catalog.json'));
  execFileSync(process.execPath, [join(root, 'tools', 'import-blocks.ts'), join(root, 'library'), out], { stdio: 'pipe' });
  assert.equal(readFileSync(join(out, 'catalog.json'), 'utf8'), readFileSync(join(root, 'catalog', 'catalog.json'), 'utf8'));
  for (const f of readdirSync(join(out, 'blocks'))) assert.equal(readFileSync(join(out, 'blocks', f), 'utf8'), readFileSync(join(root, 'catalog', 'blocks', f), 'utf8'), f);
  const report = execFileSync(process.execPath, [join(root, 'tools', 'answers.ts')], { encoding: 'utf8' });
  assert.equal(report, '', 'no block is without answers');
});
