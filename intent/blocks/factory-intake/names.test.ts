/**
 * A name that mixes scripts, or looks like another sender's, is kept and flagged for a person to confirm, never
 * refused; a name in one script, any script, is a name. What was typed is stored in NFC.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSubmission, DEFAULT_LIMITS, IDENTITY, nameCheck, toSource, toSources, type IntakeDef, type Submission } from './index.ts';

const def: IntakeDef = {
  id: 'cpl',
  version: 2,
  title: 'Help us build the CPL tool',
  for: 'Example University',
  intro: 'Thank you.',
  privacy: 'No student details.',
  limits: DEFAULT_LIMITS,
  sections: [
    {
      id: 'faculty',
      title: 'Faculty',
      who: 'Office of Prior Learning',
      intro: 'How learning is judged.',
      items: [
        { id: 'rubric', kind: 'longtext', label: 'Anything about the rubric', why: 'So the rubric is yours.', default: 'Use the published rubric.' },
        { id: 'office', kind: 'text', label: 'Office name', why: 'So the tool uses your words.', default: 'Office of Prior Learning' },
        { id: 'fields', kind: 'files', label: 'Field list', why: 'So the hand-off matches.', accept: ['csv'] },
      ],
    },
  ],
};
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const base: Submission = { form: 'cpl', version: 2, from: PAT, replies: {}, files: [] };

test('a name that mixes scripts, or looks like another sender’s, is flagged for a person to confirm; a name in one script, any script, is not', () => {
  for (const mixed of ['Сheryl', 'Сhеryl Smith', 'Αlice', 'Pat Оbrien'] as const) {
    assert.deepEqual(checkSubmission(def, { ...base, from: { name: mixed, email: PAT.email } }), [], `${mixed} is kept, not refused`);
    assert.match(nameCheck(mixed) ?? '', /mixes scripts \((Cyrillic, Latin|Greek, Latin)\).*a person must confirm/, mixed);
  }
  for (const one of ['Наталья Иванова', 'Αλέξανδρος', 'محمد علي', '山田 太郎', '田中ゆき', '김민준', 'प\u094dरिया', 'Zoë O’Brien', 'ＰＡＴ', 'Nguye\u0302\u0303n'])
    assert.equal(nameCheck(one, ['Cheryl', 'Pat']), null, one);
  assert.match(nameCheck('Chery1', ['Cheryl', 'Pat']) ?? '', /looks like “Cheryl”.*a person must confirm/);
  assert.match(nameCheck('Pat', ['Cheryl', 'Pаt']) ?? '', /looks like/);
  assert.equal(nameCheck('Cheryl', ['Cheryl', 'cheryl']), null, 'the same name is not a look-alike of itself');
  assert.equal(nameCheck('Pat\u200b'), null, 'a refused name has no flag: it is refused');
});

test('the source names a flagged sender with why a person must confirm who it is, and stores what was typed in NFC', () => {
  const sub: Submission = { ...base, from: { name: 'Сheryl', email: 'c@example.edu' }, note: 'Vie\u0302\u0323t', replies: { office: { state: 'given', value: 'Nguye\u0302\u0303n' } } };
  const md = toSource(def, sub, 't', { who: { office: sub.from }, files: {}, senders: [{ from: sub.from, receivedAt: 't', note: sub.note! }] });
  assert.match(md, /\(from Сheryl <c@example\.edu>, unverified; the name mixes scripts \(Cyrillic, Latin\)[^)]*\)\)?/);
  assert.ok(md.includes('Việt') && md.includes('Nguyễn'), md);
  assert.ok(!md.includes('\u0302'), 'stored composed');
});

test('a name that is refused has no flag, and a refused name among the others is not compared', () => {
  assert.equal(nameCheck('Сheryl\u200b'), null);
  assert.equal(nameCheck('Сheryl\ud800'), null);
  assert.equal(nameCheck('Pat', ['P\ud800t', 'Cheryl']), null);
  assert.equal(nameCheck('Pat', ['Pаt\u200b']), null);
});

test('an unflagged sender is named as unverified and nothing more; both sources say who a sender is', () => {
  const sub: Submission = { ...base, replies: { office: { state: 'given', value: 'COAR' } } };
  const m = { who: { office: PAT }, files: {}, senders: [{ from: PAT, receivedAt: 't' }] };
  assert.ok(toSource(def, sub, 't', m).includes('(from Pat <pat@example.edu>, unverified)'));
  assert.ok(IDENTITY.length > 100 && /not authenticated/.test(IDENTITY));
  const both = toSources(def, sub, 't', m);
  assert.ok(both.said.includes(IDENTITY) && both.assumed.includes(IDENTITY));
});

test('the record of who said each line covers confirmed recommendations and every file line, with their senders', () => {
  const proposed: IntakeDef = {
    ...def,
    sections: [{ ...def.sections[0]!, items: [{ id: 'sso', kind: 'confirm', label: 'Sign-in is SSO', why: 'Access.', default: true, from: 'intent' }, ...def.sections[0]!.items] }],
  };
  const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
  const f = { key: '00000000-0000-4000-8000-000000000001', item: 'fields', name: 'f.csv', size: 10, sha256: 'a'.repeat(64), type: 'text/csv' };
  const sub: Submission = { ...base, replies: { sso: { state: 'given', value: true } }, files: [f] };
  const { said, provenance } = toSources(proposed, sub, 't', { who: { sso: PAT }, files: { [f.key]: CHERYL }, senders: [{ from: CHERYL, receivedAt: 's' }, { from: PAT, receivedAt: 't' }] });
  const lines = said.split('\n');
  const at = (start: string) => String(lines.findIndex((l) => l.startsWith(start)) + 1);
  assert.deepEqual(provenance[at('- Confirmed as the factory proposed: sso')], [PAT]);
  assert.deepEqual(provenance[at('  - f.csv')], [CHERYL]);
  assert.deepEqual(provenance[at('- Field list: 1 file sent.')], [CHERYL]);
  assert.ok(lines[Number(at('  - f.csv')) - 1]!.endsWith(', sent by Cheryl <cheryl@example.edu>, unverified'));
});
