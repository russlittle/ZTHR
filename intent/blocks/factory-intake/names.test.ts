/**
 * A name that mixes scripts, or looks like another sender's, is kept and flagged for a person to confirm, never
 * refused; a name in one script, any script, is a name. What was typed is stored in NFC.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSubmission, DEFAULT_LIMITS, nameCheck, toSource, type IntakeDef, type Submission } from './index.ts';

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
  for (const one of ['Наталья Иванова', 'Αλέξανδρος', 'محمد علي', '山田 太郎', '田中ゆき', '김민준', 'प्रिया', 'Zoë O’Brien', 'ＰＡＴ', 'Nguyễn'])
    assert.equal(nameCheck(one, ['Cheryl', 'Pat']), null, one);
  assert.match(nameCheck('Chery1', ['Cheryl', 'Pat']) ?? '', /looks like “Cheryl”.*a person must confirm/);
  assert.match(nameCheck('Pat', ['Cheryl', 'Pаt']) ?? '', /looks like/);
  assert.equal(nameCheck('Cheryl', ['Cheryl', 'cheryl']), null, 'the same name is not a look-alike of itself');
  assert.equal(nameCheck('Pat​'), null, 'a refused name has no flag: it is refused');
});

test('the source names a flagged sender with why a person must confirm who it is, and stores what was typed in NFC', () => {
  const sub: Submission = { ...base, from: { name: 'Сheryl', email: 'c@example.edu' }, note: 'Việt', replies: { office: { state: 'given', value: 'Nguyễn' } } };
  const md = toSource(def, sub, 't', { who: { office: sub.from }, files: {}, senders: [{ from: sub.from, receivedAt: 't', note: sub.note! }] });
  assert.match(md, /\(from Сheryl <c@example\.edu>, unverified; the name mixes scripts \(Cyrillic, Latin\)[^)]*\)\)?/);
  assert.ok(md.includes('Việt') && md.includes('Nguyễn'), md);
  assert.ok(!md.includes('̂'), 'stored composed');
});
