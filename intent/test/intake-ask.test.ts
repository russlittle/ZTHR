import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { checkIntake, items, settle, type IntakeDef } from '../blocks/factory-intake/index.ts';
import { place, type Overlay } from '../src/intake-ask.ts';
import { applyReply, intakeForm, walkWorkspace } from '../src/intake-cli.ts';

const CPL = resolve(import.meta.dirname, '../factory/walks/cpl');
const overlay = JSON.parse(readFileSync(join(CPL, 'intake/overlay.json'), 'utf8')) as Overlay;
const committed = JSON.parse(readFileSync(join(CPL, 'intake/form.json'), 'utf8')) as IntakeDef;

test('the CPL intake page is what the factory draws from the walk today', () => {
  const def = intakeForm(join(CPL, 'ws'), overlay);
  assert.deepEqual(committed, def, 'run: node src/cli.ts intake form --workspace factory/walks/cpl/ws --overlay factory/walks/cpl/intake/overlay.json --out factory/walks/cpl/intake/form.json');
  assert.deepEqual(checkIntake(def), []);
});

test('pressing on through the whole page is a complete answer: every question has a recommendation', () => {
  for (const s of settle(committed, {})) if (s.item.kind !== 'files') assert.notEqual(s.value, null, s.item.id);
});

test('everything the walk took on its own is asked, in the section of whoever would know', () => {
  const ids = items(committed).map((x) => `${x.section.id}/${x.item.id}`);
  for (const want of ['it/sign-in', 'it/notices', 'security/rules', 'security/never', 'faculty/people', 'access/people-students', 'registrar/needs-where-the-amounts-and-due-dates-come-from-and-ho', 'security/needs-which-staff-and-which-people-each-may-see']) assert.ok(ids.includes(want), want);
  // The walk's own defaults that changed nothing are still offered, so the institution sees every one.
  const w = walkWorkspace(join(CPL, 'ws'));
  const never = items(committed).find((x) => x.item.id === 'never')!.item;
  assert.equal(never.options!.length, w.prepared.statements.filter((s) => s.slot === 'constraints' && /^never:/i.test(s.text)).length);
  // Course outcomes come first from the registrar, with what research already found shown.
  const reg = committed.sections.find((s) => s.id === 'registrar')!;
  assert.equal(reg.items[0]!.id, 'course-catalog');
  assert.ok(reg.items[0]!.found!.some((f) => f.includes('27 courses')));
  const shown = JSON.stringify(committed, (k, v) => (k === 'from' || k === 'endpoint' ? undefined : v));
  assert.ok(!/\b(balloon|walk|lexicon|manifest|datum)s?\b/i.test(shown), 'no factory jargon on the page');
});

test('a question goes to the first section whose words appear in its label, or the last', () => {
  const sections = overlay.sections;
  assert.equal(place({ id: 'a', kind: 'confirm', label: 'Sent to the Registrar', why: 'w' }, sections), 'registrar');
  assert.equal(place({ id: 'a', kind: 'confirm', label: 'Something else entirely', why: 'w' }, sections), sections.at(-1)!.id);
});

test('a reply the receiver kept is written into the workspace as a source the walk reads, with its files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    const key = '00000000-0000-4000-8000-000000000001';
    writeFileSync(join(from, 'files', key), 'field,meaning\n');
    const sub = { form: 'cpl', version: committed.version, from: { name: 'Cheryl', email: 'cheryl@example.edu' }, replies: { 'fee-when': { state: 'given', value: committed.sections[0]!.items.find((i) => i.id === 'fee-when')!.options![1] } }, files: [{ key, item: 'banner-fields', name: 'Banner fields.csv', size: 14, sha256: createHash('sha256').update('field,meaning\n').digest('hex'), type: 'text/plain' }] };
    writeFileSync(join(from, 'replies', 'r1'), JSON.stringify({ submission: sub, receivedAt: '2026-12-01T10:00:00Z' }));
    writeFileSync(join(from, 'replies', 'r0'), JSON.stringify({ submission: { ...sub, from: { name: '', email: '' } }, receivedAt: '2026-12-02T10:00:00Z' }));
    const r = applyReply(ws, from, committed);
    assert.equal(r.files, 1);
    assert.equal(r.kept.receivedAt, '2026-12-01T10:00:00Z', 'a reply the page would refuse is never used');
    const md = readFileSync(join(ws, 'sources', 'intake-cpl.md'), 'utf8');
    assert.match(md, /^# What SUNY Empire State University told the factory/);
    assert.match(md, /When is the \$700 iCPL fee charged\?: When the office of academic review accepts the request \(corrected;/);
    assert.deepEqual(readdirSync(join(ws, 'intake', 'cpl', 'files')), [`${key}-Banner_fields.csv`]);
    // The walk reads the reply beside the intent and still stops nowhere; the page itself does not ask about it.
    assert.equal(walkWorkspace(ws).stops.length, 0);
    assert.deepEqual(intakeForm(ws, overlay), committed);
    rmSync(join(from, 'files', key));
    assert.throws(() => applyReply(ws, from, committed), /was not copied/);
    assert.throws(() => applyReply(ws, join(dir, 'none'), committed), /no accepted reply/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every reply is kept: a later reply never erases an earlier answer, and each answer names who gave it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'intake-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    const fee = committed.sections[0]!.items.find((i) => i.id === 'fee-when')!;
    const other = items(committed).find((x) => x.item.id !== 'fee-when' && (x.item.kind === 'text' || x.item.kind === 'longtext'))!.item;
    const base = { form: 'cpl', version: committed.version, files: [] };
    writeFileSync(join(from, 'replies', 'a'), JSON.stringify({ submission: { ...base, from: { name: 'Cheryl', email: 'cheryl@example.edu' }, replies: { 'fee-when': { state: 'given', value: fee.options![1] } } }, receivedAt: '2026-12-01T10:00:00Z' }));
    writeFileSync(join(from, 'replies', 'b'), JSON.stringify({ submission: { ...base, from: { name: 'Pat', email: 'pat@example.edu' }, replies: { [other.id]: { state: 'given', value: 'Written by Pat' } } }, receivedAt: '2026-12-02T10:00:00Z' }));
    const r = applyReply(ws, from, committed);
    assert.equal(r.all.length, 2, 'both replies are kept');
    const md = readFileSync(join(ws, 'sources', 'intake-cpl.md'), 'utf8');
    assert.ok(md.includes(`${fee.label}: ${fee.options![1]} (corrected`), 'the earlier correction survives a later reply that left it untouched');
    assert.match(md, new RegExp(`${fee.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: [^\n]*Cheryl <cheryl@example\.edu>`));
    assert.ok(md.includes('Written by Pat') && /Written by Pat[^\n]*Pat <pat@example\.edu>/.test(md), 'each answer names who gave it');
    assert.ok(!/\(the factory’s recommendation, accepted\)/.test(md), 'an untouched recommendation is never written as accepted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each group of people is offered once, however many wordings the walk read it under', () => {
  const people = items(committed).find((x) => x.item.id === 'people')!.item.options!;
  assert.equal(people.filter((p) => /registrar/i.test(p)).length, 1, people.join('; '));
});

test('a word read one way is named as the request says it, not by its lexicon entry', () => {
  for (const x of items(committed).filter((x) => x.item.id.startsWith('meant-constraints-'))) {
    const said = /says “(.+?)”/.exec(x.item.label)?.[1];
    assert.ok(said && x.item.why.includes(`“${said}”`), x.item.label);
  }
});
