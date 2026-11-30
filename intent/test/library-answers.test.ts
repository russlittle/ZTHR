import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { answering, EARNED, expand, LIBRARY, libraryRate, MODIFY, reachable, sentences, weigh, type LibraryBlock } from '../src/answers.ts';
import { draft, leadComment } from '../tools/answers.ts';
import { declared, uncatalogued } from '../tools/import-blocks.ts';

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
  assert.deepEqual(dirs.filter((d) => !homes.has(`intent/blocks/${d}`)), [], 'run node tools/import-blocks.ts: it catalogues a new block from its own declaration (@answers, @asks in its opening comment)');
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

test('a partial answer is weighed by machine-native measures: earned lines reused against lines left to make', () => {
  const need = 'students book an appointment with an advisor and get a reminder';
  const m = answering(need).find((x) => x.block === 'booking')!;
  assert.ok(m);
  const at = (e: Partial<(typeof EARNED)[string]>) => weigh(need, m, LIBRARY, { ...EARNED, booking: { ...EARNED.booking!, ...e } });
  const base = at({});
  assert.ok(base.custom > 0 && base.reused > 0);
  // The same block, with more of its code already held by tests, is extended; with less, the part is made.
  const big = at({ lines: EARNED.booking!.lines * 10, mutation: 100 });
  assert.equal(big.take, true);
  assert.ok(big.earned >= big.custom);
  assert.match(big.reason, /^Extended: booking gives about \d+ lines for ".+" \(\d+% of it said\), \d+ of them held by \d+ tests at a 100% mutation score; about \d+ lines are left to make, so extending the block is cheaper than making the part$/);
  // Reuse is counted only where it is earned: no mutation score measured, or no tests, earns nothing.
  assert.equal(at({ lines: EARNED.booking!.lines * 10, mutation: null }).take, false);
  assert.equal(at({ lines: EARNED.booking!.lines * 10, mutation: 100, tests: 0 }).earned, 0);
  assert.equal(at({ lines: EARNED.booking!.lines * 10, mutation: 100, tests: 0 }).take, false);
  // Monotone: a higher mutation score never turns an extension into a make.
  for (let lines = 50; lines <= 2000; lines += 150) if (at({ lines, mutation: 50 }).take) assert.equal(at({ lines, mutation: 100 }).take, true, String(lines));
  // A block with no measured code is never taken, and says why.
  const none = weigh(need, { ...m, block: 'no-such-block' });
  assert.equal(none.take, false);
  assert.match(none.reason, /^Made: no-such-block has no measured code/);
  // Same need, same decision.
  assert.deepEqual(weigh(need, m), weigh(need, m));
});

test('the rate a need is made at is the library’s own, measured from every block’s lines and answers', () => {
  const r = libraryRate();
  assert.ok(r > 0 && Number.isFinite(r));
  for (const b of LIBRARY) assert.ok(EARNED[b.name], `${b.name} has its earned measures recorded (run tools/import-blocks.ts)`);
});

test('a new block is catalogued from its own declaration, so none reaches main uncatalogued', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blocks-'));
  const plant = (name: string, code: string, tests = '') => {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, 'index.ts'), code);
    if (tests) writeFileSync(join(dir, name, `${name}.test.ts`), tests);
  };
  plant(
    'hive-scale',
    "/**\n * Hive scale: weighs each bee hive through the winter. Extra prose.\n *\n * @answers keep bee hives alive through a hard winter by weighing each hive\n * @asks hive scale\n */\nimport { x } from '../validate/index.ts';\nexport const w = 1;\n",
    "test('a', () => {});\ntest('b', () => {});\n",
  );
  plant('queen-marks', '/**\n * Queen marks: the colour each year\'s queen is marked with, by the international five-year cycle.\n */\nexport const q = 1;\n');
  const out = uncatalogued(dir, new Set(['queen-marks-not-this']));
  assert.deepEqual(out.map((e) => e.name), ['hive-scale', 'queen-marks']);
  const hive = out[0]!;
  assert.equal(hive.purpose, 'Hive scale: weighs each bee hive through the winter');
  assert.deepEqual(hive.answers, ['keep bee hives alive through a hard winter by weighing each hive']);
  assert.deepEqual(hive.asks, ['hive scale']);
  assert.deepEqual(hive.requires, ['validate']);
  assert.equal(hive.tests, 2);
  assert.equal(hive.home, 'intent/blocks/hive-scale');
  // No declared answers: drafted from its own words, never left without.
  assert.ok(out[1]!.answers.length > 0);
  // Catalogued, the new block is reachable by its own need.
  const lib = [...LIBRARY, { ...hive, mutationFloor: null } as LibraryBlock];
  assert.equal(reachable(lib.at(-1)!, lib), 'keep bee hives alive through a hard winter by weighing each hive');
  // A block already in the catalogue is left as the catalogue has it.
  assert.deepEqual(uncatalogued(dir, new Set(['hive-scale', 'queen-marks'])), []);
  assert.equal(declared(dir, 'missing'), null);
});

test('importing catalogues every block built here, and records what each has earned', () => {
  const out = mkdtempSync(join(tmpdir(), 'catalog-'));
  const cat = JSON.parse(readFileSync(join(root, 'catalog', 'catalog.json'), 'utf8')) as { blocks: { name: string }[] };
  // Drop a block built here from the catalogue: importing puts it back, from its own declaration.
  writeFileSync(join(out, 'catalog.json'), JSON.stringify({ ...cat, blocks: cat.blocks.filter((b) => b.name !== 'people') }));
  execFileSync(process.execPath, [join(root, 'tools', 'import-blocks.ts'), join(root, 'library'), out], { stdio: 'pipe' });
  const back = (JSON.parse(readFileSync(join(out, 'catalog.json'), 'utf8')) as { blocks: LibraryBlock[] }).blocks;
  const people = back.find((b) => b.name === 'people')!;
  assert.ok(people, 'people is catalogued again');
  assert.equal(people.home, 'intent/blocks/people');
  for (const r of ['access-policy', 'accounts']) assert.ok(people.requires.includes(r), `people requires ${r}, read from its imports`);
  assert.ok(people.answers.length > 0 && people.tests > 0);
  const earned = JSON.parse(readFileSync(join(out, 'earned.json'), 'utf8')) as { blocks: Record<string, { lines: number }> };
  for (const b of back) assert.ok(earned.blocks[b.name] && earned.blocks[b.name]!.lines > 0, b.name);
});
