/**
 * What a sender types, field by field: invisible, unassigned, private-use, broken and look-alike characters are
 * refused with where they are; text in every script passes as typed.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSubmission, DEFAULT_LIMITS, type IntakeDef, type Submission } from './index.ts';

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
const file = { key: '00000000-0000-4000-8000-000000000001', item: 'fields', name: 'f.csv', size: 10, sha256: 'a'.repeat(64), type: 'text/csv' };

/** The text in each field a sender types, and the path a problem with it is reported at. */
const fields = (t: string): [Submission, string][] => [
  [{ ...base, from: { name: `Pat ${t}`, email: PAT.email } }, 'from.name'],
  [{ ...base, note: `n ${t}` }, 'note'],
  [{ ...base, replies: { rubric: { state: 'given', value: `v ${t}` } } }, 'replies.rubric'],
  [{ ...base, replies: { office: { state: 'given', value: `v ${t}` } } }, 'replies.office'],
  [{ ...base, replies: { rubric: { state: 'given', value: 'v', note: `n ${t}` } } }, 'replies.rubric.note'],
  [{ ...base, replies: { office: { state: 'ask', name: `Reg ${t}`, email: 'reg@example.edu' } } }, 'replies.office.name'],
  [{ ...base, replies: { office: { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: `n ${t}` } } }, 'replies.office.note'],
  [{ ...base, files: [{ ...file, name: `f ${t}.csv` }] }, 'files[0].name'],
  [{ ...base, files: [{ ...file, type: `text/csv ${t}` }] }, 'files[0].type'],
];

test('invisible, unassigned, private-use and broken characters are refused in every field a sender types', () => {
  const bad: [string, RegExp][] = [
    ['͏', /invisible/], ['︀', /invisible/], ['x️', /invisible/], ['\u{e0100}', /invisible/], ['\u{e01ef}', /invisible/], ['᠋', /invisible/], ['᠍', /invisible/],
    ['ᅟ', /invisible/], ['ᅠ', /invisible/], ['⠀', /invisible/], ['￼', /invisible/], ['឴', /invisible/], ['឵', /invisible/], ['x⃣', /invisible/], ['a b', /invisible/],
    ['‌', /invisible/], ['x‍', /invisible/], ['﻿', /invisible/], ['‮', /invisible/],
    ['\ud800', /broken/], ['\udfff', /broken/], ['', /private-use/], ['\u{f0000}', /private-use/], ['͸', /does not assign/], ['﷐', /does not assign/], ['￿', /does not assign/],
    ['Ω', /look-alike/], [';', /look-alike/], ['ﬂ', /look-alike/], ['＞', /look-alike/],
  ];
  for (const [ch, why] of bad)
    for (const [s, path] of fields(ch)) {
      const p = checkSubmission(def, s).filter((x) => x.path === path);
      assert.equal(p.length, 1, `${JSON.stringify(ch)} at ${path}: ${JSON.stringify(checkSubmission(def, s))}`);
      assert.match(p[0]!.message, why, `${JSON.stringify(ch)} at ${path}`);
    }
});

test('text people type passes in every field: joiners where the script needs them, emoji, fullwidth and halfwidth forms, jamo, decomposed accents, typographic signs', () => {
  const fine = [
    'می‌خواهم', 'گفت‌وگو', 'क्‍ष', 'क्‌ष', 'ന്‍', 'ශ්‍රී', 'န်‌တ', '👩‍💻', '👨‍👩‍👧‍👦', '🏳️‍🌈', '❤️', '1️⃣', '🇺🇸', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '👍🏽',
    'ＡＢＣ１２３（株）', 'ｶﾀｶﾅ', '田中　太郎', '①Ⅻ', 'ㄱㄴㄷ', '각', 'Việt', '…', 'a b', '²™℃№',
  ];
  for (const t of fine) for (const [s, path] of fields(t)) assert.deepEqual(checkSubmission(def, s), [], `${JSON.stringify(t)} at ${path}`);
});
