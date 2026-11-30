import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { freshApp } from '../journeys/kit.ts';
import { bullets, neverFor, paragraph, records, roleOf, statementOf } from './records.ts';
import { freshUi } from './state.ts';
import { render } from './views.ts';

const PRODUCT = fileURLToPath(new URL('../..', import.meta.url));
const INTENT = fileURLToPath(new URL('../../../intent/factory/walks/cpl/intent.md', import.meta.url));

test('the intent is read by its own labels and headings, and a missing one is said plainly', () => {
  const md = '# T\n\nEnd in mind: a.\n\n## What each person may never do\n\n- Never: x.\n- Never: y.\n\n## Next\n- z';
  assert.equal(paragraph(md, 'End in mind'), 'a.');
  assert.deepEqual(bullets(md, 'What each person may never do'), ['x.', 'y.']);
  assert.throws(() => paragraph(md, 'Why now'), /no "Why now:"/);
  assert.throws(() => bullets(md, 'Nope'), /no "Nope"/);
});

test('a part is named by the first sentence of its own comment', () => {
  assert.equal(statementOf('/**\n * The FERPA view, for the auditor: every disclosure.\n * More.\n */\nexport {}'), 'The FERPA view, for the auditor: every disclosure.');
  assert.equal(statementOf('/** One line only. */'), 'One line only.');
});

test('journeys and refusals are put with the role they concern', () => {
  assert.equal(roleOf('other-side-office-of-prior-learning-staff'), 'opl');
  assert.equal(roleOf('refusal-the-registrar-records-credit-the-committee-has-n'), 'registrar');
  assert.equal(roleOf('refusal-auditors-change-any-record-they-review'), 'auditor');
  assert.equal(roleOf('refusal-evaluators-pull-up-a-student-they-are-not-assign'), 'evaluator');
  assert.equal(roleOf('first-time-a-student-tells-their-story-in-their-own-word'), 'student');
  assert.deepEqual(neverFor('registrar', ['the registrar records credit.', 'auditors change records.']), ['the registrar records credit.']);
});

test('About, training per role and the as-built glass box are generated from the records', async () => {
  const rec = await records({ product: PRODUCT, intent: INTENT, commit: 'abc1234def', now: new Date('2026-11-30T12:00:00Z') });
  assert.match(rec.about.endInMind, /tell their story/);
  assert.ok(rec.about.never.length >= 9 && rec.about.comesToDo.length >= 9);
  assert.ok(rec.about.standards.some((s) => /CAEL/.test(s)));
  assert.ok(rec.research.length > 5 && rec.research.some((r) => r.source));
  assert.equal(rec.training.length, 7);
  for (const role of ['student', 'evaluator', 'opl', 'committee', 'registrar', 'auditor']) assert.ok(rec.training.find((t) => t.role === role)!.steps.length > 0, `${role} has steps`);
  assert.equal(rec.asBuilt.parts.length, readdirSync(`${PRODUCT}/src/parts`).length);
  assert.ok(rec.asBuilt.parts.every((p) => p.statement.length > 10 && p.tests > 0));
  assert.ok(rec.asBuilt.blocks.some((b) => b.block === 'model-panel'));
  assert.ok(rec.asBuilt.journeys.length >= 45 && rec.asBuilt.journeys.every((j) => !j.error && j.forbidden.length === 0));
  assert.ok(rec.asBuilt.orders.total > 100 && rec.asBuilt.gaps.open > 0);
  const cpl = await freshApp();
  const about = render(cpl, { ...freshUi(), view: 'about' }, rec);
  assert.match(about, /End in mind|tell their story/);
  assert.match(about, /abc1234def/);
  const training = render(cpl, { ...freshUi(), view: 'training', train: 'evaluator' }, rec);
  assert.match(training, /Training: Evaluator/);
  assert.match(training, /Record my blind score/);
  const built = render(cpl, { ...freshUi(), view: 'asbuilt' }, rec);
  assert.match(built, /The glass box/);
  assert.match(built, /model-panel/);
  assert.match(render(cpl, { ...freshUi(), view: 'fit' }, rec), /Credit for Prior Learning Policy|catalog/);
});
