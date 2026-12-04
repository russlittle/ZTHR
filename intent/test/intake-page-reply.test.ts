/**
 * What the intake page sends for each item, decided without a browser: the page passes what it shows and whether the
 * person chose it, and gets the reply. A recommendation the person never touched is sent as "default" (an assumption,
 * Pattern 19), whatever it is; one they chose is sent as their answer, which is also how they take back an earlier
 * correction: choosing the recommendation again is a later answer to the same item, and it overrides.
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { items, pageReply, type IntakeDef, type Item } from '../blocks/factory-intake/index.ts';
import { applyReply, walkWorkspace } from '../src/intake-cli.ts';

const no: Item = { id: 'no', kind: 'confirm', label: 'Paper forms are no longer used', why: 'So the tool does not print them.', default: false };
const yes: Item = { id: 'yes', kind: 'confirm', label: 'Credit is posted by the registrar', why: 'So the hand-off is right.', default: true };
const pick: Item = { id: 'pick', kind: 'choice', label: 'Where is the fee charged?', why: 'Money.', options: ['In Banner', 'In the tool'], default: 'In Banner' };
const many: Item = { id: 'many', kind: 'choices', label: 'Languages', why: 'Words.', options: ['English', 'Spanish', 'French'], default: ['English', 'Spanish'] };
const words: Item = { id: 'words', kind: 'text', label: 'Office name', why: 'Names.', default: 'Office of Prior Learning' };
const files: Item = { id: 'files', kind: 'files', label: 'Field list', why: 'Fields.', accept: ['csv'] };

test('a confirm whose recommendation is “no”, left untouched, is sent as the recommendation, not as an answer', () => {
  assert.deepEqual(pageReply(no, { value: false }), { state: 'default' });
  assert.deepEqual(pageReply(no, { value: false, chosen: false }), { state: 'default' });
  assert.deepEqual(pageReply(yes, { value: true }), { state: 'default' });
  assert.deepEqual(pageReply(no, {}), { state: 'default' });
});

test('an answer that differs from the recommendation is sent as given, chosen or not, with its note', () => {
  assert.deepEqual(pageReply(no, { value: true }), { state: 'given', value: true });
  assert.deepEqual(pageReply(yes, { value: false, note: ' It is the bursar ' }), { state: 'given', value: false, note: 'It is the bursar' });
  assert.deepEqual(pageReply(pick, { value: 'In the tool' }), { state: 'given', value: 'In the tool' });
  assert.deepEqual(pageReply(many, { value: ['Spanish', 'English', 'French'] }), { state: 'given', value: ['Spanish', 'English', 'French'] });
  assert.deepEqual(pageReply(many, { value: ['Spanish', 'English'] }), { state: 'default' }, 'the same options in another order are the recommendation');
  assert.deepEqual(pageReply(words, { value: '  Office of Prior Learning ' }), { state: 'default' });
  assert.deepEqual(pageReply(words, { value: 'COAR' }), { state: 'given', value: 'COAR' });
  assert.deepEqual(pageReply(pick, { value: 'In Banner', note: 'via the bursar' }), { state: 'given', value: 'In Banner', note: 'via the bursar' }, 'a note makes it theirs');
  assert.deepEqual(pageReply(pick, { value: 'In Banner', note: '   ' }), { state: 'default' }, 'a blank note is no note');
});

test('a recommendation the person chose is sent as their answer', () => {
  assert.deepEqual(pageReply(no, { value: false, chosen: true }), { state: 'given', value: false });
  assert.deepEqual(pageReply(yes, { value: true, chosen: true }), { state: 'given', value: true });
  assert.deepEqual(pageReply(pick, { value: 'In Banner', chosen: true }), { state: 'given', value: 'In Banner' });
  assert.deepEqual(pageReply(many, { value: ['Spanish', 'English'], chosen: true }), { state: 'given', value: ['Spanish', 'English'] });
  assert.deepEqual(pageReply(words, { value: 'Office of Prior Learning', chosen: true }), { state: 'given', value: 'Office of Prior Learning' });
});

test('a question passed on is sent as asked; files are never an answer', () => {
  assert.deepEqual(pageReply(pick, { value: 'In the tool', ask: { name: 'Reg', email: 'reg@example.edu', note: ' knows ' } }), { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: 'knows' });
  assert.deepEqual(pageReply(pick, { ask: { name: '', email: 'reg@example.edu' } }), { state: 'ask', name: '', email: 'reg@example.edu' }, 'half a person is still sent, so the check can say what is missing');
  assert.deepEqual(pageReply(pick, { value: 'In Banner', ask: { name: ' ', email: '' } }), { state: 'default' });
  assert.deepEqual(pageReply(files, { chosen: true }), { state: 'default' });
});

test('a sender takes back an earlier correction by choosing the recommendation again', () => {
  const CPL = resolve(import.meta.dirname, '../factory/walks/cpl');
  const def = JSON.parse(readFileSync(join(CPL, 'intake/form.json'), 'utf8')) as IntakeDef;
  const fee = items(def).find((x) => x.item.id === 'fee-when')!.item;
  const dir = mkdtempSync(join(tmpdir(), 'intake-back-'));
  try {
    const ws = join(dir, 'ws');
    cpSync(join(CPL, 'ws'), ws, { recursive: true });
    const from = join(dir, 'copy');
    mkdirSync(join(from, 'replies'), { recursive: true });
    mkdirSync(join(from, 'files'));
    const send = (file: string, at: string, reply: unknown) =>
      writeFileSync(join(from, 'replies', file), JSON.stringify({ submission: { form: def.id, version: def.version, from: { name: 'Cheryl', email: 'cheryl@example.edu' }, replies: { 'fee-when': reply }, files: [] }, receivedAt: at }));
    send('a', '2026-12-01T10:00:00Z', pageReply(fee, { value: fee.options![1], chosen: true }));
    // She goes back to the recommendation on the page and sends again.
    const back = pageReply(fee, { value: fee.default!, chosen: true });
    assert.notDeepEqual(back, { state: 'default' }, 'going back is sent, so it can override');
    send('b', '2026-12-02T10:00:00Z', back);
    applyReply(ws, from, def);
    const md = readFileSync(join(ws, 'sources', `intake-${def.id}.md`), 'utf8');
    const line = md.split('\n').find((l) => l.startsWith(`- ${fee.label}:`)) ?? '';
    assert.ok(line.startsWith(`- ${fee.label}: ${String(fee.default)} (the factory’s recommendation, confirmed by Cheryl)`), line);
    assert.ok(!md.includes(fee.options![1]!), 'the withdrawn correction is no longer the answer');
    const s = walkWorkspace(ws).prepared.statements.filter((x) => x.text.startsWith(`${fee.label}:`));
    assert.equal(s.length, 1);
    assert.equal(s[0]!.state, 'confirmed');
    assert.equal(s[0]!.supplied.kind, 'person');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an untouched item with no recommendation is unanswered, never an answer, whatever the page shows', () => {
  const words: Item = { id: 'w', kind: 'text', label: 'Office', why: 'Names.' };
  const long: Item = { id: 'l', kind: 'longtext', label: 'More', why: 'More.' };
  const many: Item = { id: 'm', kind: 'choices', label: 'Languages', why: 'Words.', options: ['English', 'Spanish'] };
  for (const i of [words, long]) {
    assert.deepEqual(pageReply(i, { value: '' }), { state: 'default' }, i.kind);
    assert.deepEqual(pageReply(i, { value: '   ', chosen: false }), { state: 'default' }, i.kind);
    assert.deepEqual(pageReply(i, { value: 'typed by no one' }), { state: 'default' }, i.kind);
    assert.deepEqual(pageReply(i, { value: 'COAR', chosen: true }), { state: 'given', value: 'COAR' }, i.kind);
    assert.deepEqual(pageReply(i, { value: '', note: 'see the bursar' }), { state: 'given', value: '', note: 'see the bursar' }, i.kind);
  }
  assert.deepEqual(pageReply(many, { value: [] }), { state: 'default' });
  assert.deepEqual(pageReply(many, { value: ['English'] }), { state: 'default' });
  assert.deepEqual(pageReply(many, { value: ['English'], chosen: true }), { state: 'given', value: ['English'] });
  assert.deepEqual(pageReply(many, { value: [], chosen: true }), { state: 'given', value: [] });
});
