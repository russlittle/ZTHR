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
    ['\u034f', /invisible/], ['\ufe00', /invisible/], ['x\ufe0f', /invisible/], ['\u{e0100}', /invisible/], ['\u{e01ef}', /invisible/], ['\u180b', /invisible/], ['\u180d', /invisible/],
    ['\u115f', /invisible/], ['\u1160', /invisible/], ['\u2800', /invisible/], ['\ufffc', /invisible/], ['\u17b4', /invisible/], ['\u17b5', /invisible/], ['x\u20e3', /invisible/], ['a\u1680b', /invisible/],
    ['\u200c', /invisible/], ['x\u200d', /invisible/], ['\ufeff', /invisible/], ['\u202e', /invisible/],
    ['\ud800', /broken/], ['\udfff', /broken/], ['\ue000', /private-use/], ['\u{f0000}', /private-use/], ['\u0378', /does not assign/], ['\ufdd0', /does not assign/], ['\uffff', /does not assign/],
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
    'می\u200cخواهم', 'گفت\u200cوگو', 'क\u094d\u200dष', 'क\u094d\u200cष', 'ന\u0d4d\u200d', 'ශ\u0dca\u200dර\u0dd3', 'န\u103a\u200cတ', '👩\u200d💻', '👨\u200d👩\u200d👧\u200d👦', '🏳\ufe0f\u200d🌈', '❤\ufe0f', '1\ufe0f\u20e3', '🇺🇸', '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}', '👍🏽',
    'ＡＢＣ１２３（株）', 'ｶﾀｶﾅ', '田中\u3000太郎', '①Ⅻ', 'ㄱㄴㄷ', '각', 'Vie\u0302\u0323t', '…', 'a\u00a0b', '²™℃№',
  ];
  for (const t of fine) for (const [s, path] of fields(t)) assert.deepEqual(checkSubmission(def, s), [], `${JSON.stringify(t)} at ${path}`);
});
