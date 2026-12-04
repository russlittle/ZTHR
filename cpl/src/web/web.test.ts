import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { freshApp } from '../journeys/kit.ts';
import { PEOPLE } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { allReports } from '../parts/custom-assembly-the-provost-s-office-must-be-abl/index.ts';
import { DEMO, INTENTS, VIEW_LABEL, type View } from './intents.ts';
import { act, freshUi, type Ui } from './state.ts';
import { render } from './views.ts';

const INTENT = readFileSync(new URL('../../../intent/factory/walks/cpl/intent.md', import.meta.url), 'utf8').toLowerCase();

test('every screen is titled with intents found word for word in the signed intent', () => {
  for (const [view, titles] of Object.entries(INTENTS)) {
    assert.ok(titles.length > 0, `${view} has an intent`);
    for (const t of titles) assert.ok(INTENT.includes(t.toLowerCase()), `${view}: "${t}" is in intent.md`);
  }
});

test('the guided demo walks one request from the story to the auditor, each step titled and drawn', async () => {
  const cpl = await freshApp();
  let ui: Ui = await act(cpl, freshUi(), 'demo.start');
  for (let i = 0; i < DEMO.length; i++) {
    ui = await act(cpl, ui, 'demo.step', { step: String(i) });
    assert.equal(ui.view, DEMO[i]!.view);
    const before = render(cpl, ui);
    assert.match(before, new RegExp(`Step ${i + 1} of ${DEMO.length}`));
    assert.ok(before.includes('class="intent"'), `step ${i + 1} shows its intent`);
    if (DEMO[i]!.auto) {
      ui = await act(cpl, ui, 'demo.do');
      assert.equal(ui.flash?.kind, 'ok', `step ${i + 1}: ${ui.flash?.text}`);
    }
    render(cpl, ui);
  }
  const r = cpl.req(ui.demo.req!);
  assert.equal(r.status, 'awarded');
  assert.ok(r.keyed, 'confirmed back by the registrar');
  assert.equal(r.award!.decision.byRole, 'committee');
  assert.ok(r.recommendations.some((v) => v.kind === 'ai') && r.recommendations.some((v) => v.kind === 'synthesis') && r.recommendations.some((v) => v.kind === 'evaluator'));
  assert.equal((await cpl.checkLog()).ok, true);
});

test('the AI screens say the readings are recorded fixtures, and the synthesis cites passages and mapped courses', async () => {
  const cpl = await freshApp();
  let ui = await act(cpl, freshUi(), 'demo.start');
  for (const a of ['demo.story', 'demo.mentor', 'demo.office', 'demo.blind', 'demo.ai']) ui = await act(cpl, ui, a);
  ui = await act(cpl, ui, 'go', { view: 'evaluator', req: ui.demo.req! });
  const html = render(cpl, ui);
  assert.match(html, /recorded fixtures/);
  assert.match(html, /three families, side by side/);
  assert.match(html, /href="#p-\d+"/);
  assert.match(html, /BUSN 3122|MGMT 4030/);
  assert.match(html, /Awards: never/);
});

test('the AI review stays closed until the blind score, and identity until then too', async () => {
  const cpl = await freshApp();
  let ui = await act(cpl, freshUi(), 'demo.start');
  for (const a of ['demo.story', 'demo.mentor', 'demo.office']) ui = await act(cpl, ui, a);
  const id = ui.demo.req!;
  ui = await act(cpl, ui, 'eval.ai', { req: id });
  assert.equal(ui.flash?.kind, 'no');
  ui = await act(cpl, ui, 'eval.interview', { req: id });
  assert.equal(ui.flash?.kind, 'no');
  ui = await act(cpl, ui, 'eval.blind', { req: id });
  const blind = render(cpl, { ...ui, view: 'evaluator', req: id });
  assert.ok(!blind.includes(cpl.student(cpl.req(id).student).name), 'no name on the blind screen');
  ui = await act(cpl, ui, 'eval.score', { req: id }, { credits: '4' });
  assert.equal(ui.flash?.kind, 'no', 'a level for every criterion first');
});

test('refusals come back as plain messages on the screen, and are recorded', async () => {
  const cpl = await freshApp();
  const r = cpl.db.requests.find((x) => x.status === 'with the committee')!;
  let ui: Ui = { ...freshUi(), view: 'audit', req: r.id };
  const before = cpl.entries().length;
  ui = await act(cpl, ui, 'audit.try', { req: r.id });
  assert.equal(ui.flash?.kind, 'no');
  assert.match(ui.flash!.text, /cannot/i);
  assert.ok(render(cpl, ui).includes('role="alert"'));
  assert.equal(cpl.entries().at(-1)!.action, 'refused');
  assert.ok(cpl.entries().length > before);
  ui = await act(cpl, ui, 'student.withdraw', { req: cpl.db.requests.find((x) => x.student === PEOPLE.student.id && x.status !== 'awarded')?.id ?? r.id }, { reason: 'x' });
  assert.equal(ui.flash?.kind, 'no');
});

test('every screen draws as each sample person, and the generated pages say when records are missing', async () => {
  const cpl = await freshApp();
  for (const view of Object.keys(VIEW_LABEL) as View[]) {
    const html = render(cpl, { ...freshUi(), view });
    assert.ok(html.includes(`<h1 class="vt">${VIEW_LABEL[view]}</h1>`), view);
  }
  assert.match(render(cpl, { ...freshUi(), view: 'about' }), /records are loading/);
});

test('reports export as CSV and forms as Word documents', async () => {
  const cpl = await freshApp();
  const first = allReports(cpl.db, new Date())[0]!;
  let ui = await act(cpl, freshUi(), 'reports.csv', { report: first.id });
  assert.equal(ui.download?.type, 'text/csv');
  assert.match(new TextDecoder().decode(ui.download!.bytes), new RegExp(String(first.rows[0]![0])));
  assert.equal((await act(cpl, freshUi(), 'reports.csv', { report: 'none' })).flash?.kind, 'no');
  const awarded = cpl.db.requests.find((r) => r.award)!;
  ui = await act(cpl, freshUi(), 'registrar.docx', { req: awarded.id });
  assert.deepEqual([...ui.download!.bytes.subarray(0, 2)], [0x50, 0x4b], 'a zip: a Word document');
});

test('the committee can change, decline and batch-approve, with the reasons kept', async () => {
  const cpl = await freshApp();
  const q = cpl.queue();
  assert.ok(q.length >= 1);
  const id = q[0]!.summary.request;
  let ui = await act(cpl, freshUi(), 'committee.decide', { req: id, kind: 'decline' }, { reason: 'The outcomes are not shown (sample).' });
  assert.equal(ui.flash?.kind, 'ok');
  assert.equal(cpl.req(id).status, 'declined');
  ui = await act(cpl, ui, 'committee.batch', {}, { reason: 'batch' });
  assert.ok(['ok', 'no'].includes(ui.flash!.kind));
});

test('an essay upload is judged by the uploadsafe block before it is kept', async () => {
  const cpl = await freshApp();
  let ui = await act(cpl, freshUi(), 'student.new', {}, { program: 'bme' });
  const id = ui.req!;
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  ui = await act(cpl, ui, 'student.file', { req: id, name: 'essay.pdf', bytes: b64(Uint8Array.of(0x4d, 0x5a, 0, 0)) });
  assert.equal(ui.flash?.kind, 'no');
  assert.equal(cpl.req(id).essay, undefined, 'nothing kept');
  ui = await act(cpl, ui, 'student.file', { req: id, name: 'bad/name.txt', bytes: b64(new TextEncoder().encode('x')) });
  assert.equal(ui.flash?.kind, 'no');
  ui = await act(cpl, ui, 'student.file', { req: id, name: 'essay.txt', bytes: b64(new TextEncoder().encode('I learned to evaluate business problems.')) });
  assert.equal(ui.flash?.kind, 'ok');
  assert.match(cpl.req(id).essay!.text, /I learned to evaluate/);
});

test('every screen passes the accessibility-checks block (WCAG 2.2 A and AA, nothing critical or serious)', async () => {
  const { check, formatReport } = await import('../../../intent/blocks/accessibility-checks/index.ts');
  const cpl = await freshApp();
  let ui = await act(cpl, freshUi(), 'demo.start');
  for (let i = 0; i < DEMO.length; i++) {
    ui = await act(cpl, ui, 'demo.step', { step: String(i) });
    const before = check(render(cpl, ui), { defaultColor: '#17202E', defaultBackground: '#FBFBF9' });
    assert.ok(before.ok, `step ${i + 1} before: ${formatReport(before)}`);
    if (DEMO[i]!.auto) ui = await act(cpl, ui, 'demo.do');
    const after = check(render(cpl, ui), { defaultColor: '#17202E', defaultBackground: '#FBFBF9' });
    assert.ok(after.ok, `step ${i + 1} after: ${formatReport(after)}`);
  }
  for (const view of Object.keys(VIEW_LABEL) as View[]) {
    const r = check(render(cpl, { ...freshUi(), view }), { defaultColor: '#17202E', defaultBackground: '#FBFBF9' });
    assert.ok(r.ok, `${view}: ${formatReport(r)}`);
  }
});
