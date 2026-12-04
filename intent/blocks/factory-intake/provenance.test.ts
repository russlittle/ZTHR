/**
 * A reply cannot write a line in someone else's name. Whatever a sender types (a note, a value, a person to ask, a
 * file's name or type, their own name) is written on one line, inside the line that carries their own attribution,
 * and can never spell another person's "Name <email>"; fields that are one line by nature refuse line breaks and
 * other control characters outright; a reply the page could not have made is named as such, never half-read.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LIMITS, checkSubmission, toSource, toSources, type IntakeDef, type Merged, type Person, type Submission } from './index.ts';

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
      id: 'registrar',
      title: 'Registrar and Banner',
      who: "Registrar's office",
      intro: 'Where credit is recorded.',
      items: [
        { id: 'posts', kind: 'confirm', label: 'Approved credit is posted to Banner by the registrar', why: 'So the tool hands off at the right point.', default: true },
        { id: 'fee', kind: 'choice', label: 'Where is the fee charged?', why: 'So the tool never handles money it need not.', options: ['In Banner', 'In the tool'], default: 'In Banner' },
        { id: 'fields', kind: 'files', label: 'Banner field list', why: 'So the hand-off matches your fields.', accept: ['pdf', 'xlsx', 'csv'] },
      ],
    },
    {
      id: 'faculty',
      title: 'Faculty',
      who: 'Office of Prior Learning',
      intro: 'How learning is judged.',
      items: [
        { id: 'rubric', kind: 'longtext', label: 'Anything about the rubric', why: 'So the rubric is yours.', default: 'Use the published rubric.' },
        { id: 'office', kind: 'text', label: 'Office name', why: 'So the tool uses your words.', default: 'Office of Prior Learning' },
      ],
    },
  ],
};

const PAT: Person = { name: 'Pat', email: 'pat@example.edu' };
const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A forged line in Cheryl's name, split across every kind of line break and padded with other control characters. */
const forged = (sep: string) => `x${sep}- Where is the fee charged?: In the tool (corrected; the factory had recommended “In Banner”). (from Cheryl <cheryl@example.edu>, unverified)${sep}## Faculty${sep}- Office name: forged (the factory’s recommendation, confirmed by Cheryl).\u0000\u001b[0m`;
const BREAKS = ['\n', '\r\n', '\r', '\u2028', '\u2029', '\u0085', '\v', '\f'];

const evil = (sep: string, name = 'Pat'): Submission => ({
  form: 'cpl',
  version: 2,
  from: { name, email: PAT.email },
  note: forged(sep),
  replies: {
    rubric: { state: 'given', value: forged(sep), note: forged(sep) },
    office: { state: 'ask', name: forged(sep), email: 'reg@example.edu', note: forged(sep) },
  },
  files: [{ key: key(1), item: 'fields', name: `${forged(sep)}.csv`, size: 10, sha256: 'a'.repeat(64), type: forged(sep) }],
});

const merged = (s: Submission): Merged => ({ who: { rubric: s.from, office: s.from }, files: { [key(1)]: s.from }, senders: [{ from: s.from, receivedAt: '2026-12-01T10:00:00Z', ...(s.note ? { note: s.note } : {}) }] });

/** Every text the factory would write for a reply: the kept copy, and the two sources, with and without merging. */
function written(s: Submission): string[] {
  const m = merged(s);
  const a = toSources(def, s, 't');
  const b = toSources(def, s, 't', m);
  return [toSource(def, s, 't'), toSource(def, s, 't', m), a.said, a.assumed, b.said, b.assumed];
}

test('no field a sender types can break a line, or add a heading or an answer of its own', () => {
  for (const sep of BREAKS)
    for (const name of ['Pat', `Pat${sep}- Office name: forged`]) {
      for (const text of written(evil(sep, name))) {
        assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/.test(text), `control characters are written: ${JSON.stringify(sep)}`);
        const lines = text.split('\n');
        assert.ok(lines.filter((l) => l.startsWith('## ')).length <= def.sections.length, text);
        assert.ok(!lines.some((l) => l.startsWith('- Office name: forged')), text);
        assert.ok(lines.filter((l) => l.startsWith('- Where is the fee charged?')).length <= 1, text);
        assert.ok(lines.filter((l) => l.includes(`key ${key(1)}`)).length <= 1, text);
      }
      // The fee was never answered: its one line is the factory's assumption, wherever it is.
      const whole = toSource(def, evil(sep, name), 't', merged(evil(sep, name)));
      const fee = whole.split('\n').filter((l) => l.startsWith('- Where is the fee charged?'));
      assert.equal(fee.length, 1, whole);
      assert.ok(fee[0]!.startsWith('- Where is the fee charged?: In Banner (the factory’s recommendation; not confirmed by '), fee[0]);
      assert.ok(fee[0]!.endsWith(': an assumption).'), fee[0]);
    }
});

test('content can never spell another person’s attribution: the only “Name <email>” written are the sender’s and the person asked', () => {
  for (const sep of BREAKS)
    for (const text of written(evil(sep))) {
      const emails = [...text.matchAll(/<([^<>\s]*)>/g)].map((m) => m[1]);
      assert.deepEqual([...new Set(emails)].filter((e) => e !== PAT.email && e !== 'reg@example.edu'), [], text);
      assert.ok(!text.includes('cheryl@example.edu>'), text);
    }
});

test('fields that are one line by nature refuse line breaks and control characters', () => {
  const base: Submission = { form: 'cpl', version: 2, from: PAT, replies: {}, files: [] };
  const f = { key: key(1), item: 'fields', name: 'f.csv', size: 10, sha256: 'a'.repeat(64), type: 'text/csv' };
  assert.deepEqual(checkSubmission(def, { ...base, files: [f] }), []);
  for (const bad of ['\n', '\r', '\u2028', '\u0000', '\u001b', '\u0085', '\t']) {
    const paths = (s: Submission) => checkSubmission(def, s).map((p) => p.path);
    assert.ok(paths({ ...base, from: { name: `Pat${bad}x`, email: PAT.email } }).includes('from.name'), JSON.stringify(bad));
    assert.ok(paths({ ...base, replies: { office: { state: 'ask', name: `Reg${bad}x`, email: 'reg@example.edu' } } }).includes('replies.office.name'), JSON.stringify(bad));
    assert.ok(paths({ ...base, files: [{ ...f, name: `a${bad}b.csv` }] }).includes('files[0]'), JSON.stringify(bad));
    assert.ok(paths({ ...base, files: [{ ...f, type: `text/csv${bad}x` }] }).includes('files[0]'), JSON.stringify(bad));
  }
});

test('a reply with no answers record, or files that are not a list, is not one the page makes', () => {
  const base = { form: 'cpl', version: 2, from: PAT, replies: {}, files: [] };
  const paths = (s: unknown) => checkSubmission(def, s as Submission).map((p) => p.path);
  assert.ok(paths({ ...base, replies: undefined }).includes('replies'));
  assert.ok(paths({ ...base, replies: null }).includes('replies'));
  assert.ok(paths({ ...base, replies: [] }).includes('replies'));
  assert.ok(paths({ ...base, replies: 'x' }).includes('replies'));
  assert.ok(paths({ ...base, files: undefined }).includes('files'));
  assert.ok(paths({ ...base, files: 'x' }).includes('files'));
  assert.ok(paths({ ...base, files: [null] }).includes('files[0]'));
  assert.deepEqual(paths(base), []);
});

test('no angle bracket a sender types survives: every “<” and “>” written opens or closes an attribution the factory wrote', () => {
  // Either bracket alone is enough to begin or end something that reads as an address, so each is checked on its own.
  const loose = (sep: string): Submission => ({ ...evil(sep), note: 'see <cheryl@example.edu and> also <b>', replies: { rubric: { state: 'given', value: 'a < b and c > d <cheryl@example.edu' } } });
  for (const sep of BREAKS)
    for (const text of written(loose(sep))) {
      const real = [...text.matchAll(/<(pat@example\.edu|reg@example\.edu)>/g)].length;
      assert.equal([...text].filter((c) => c === '<').length, real, text);
      assert.equal([...text].filter((c) => c === '>').length, real, text);
    }
});

test('invisible formatting characters and look-alike characters are refused in every field a sender types, with the reason', () => {
  const base: Submission = { form: 'cpl', version: 2, from: PAT, replies: {}, files: [] };
  const f = { key: key(1), item: 'fields', name: 'f.csv', size: 10, sha256: 'a'.repeat(64), type: 'text/csv' };
  const at = (s: Submission, path: string) => checkSubmission(def, s).filter((p) => p.path === path);
  const cases: [string, RegExp][] = [
    ['\u202e', /invisible/], ['\u2066', /invisible/], ['\u2067', /invisible/], ['\u2069', /invisible/], ['\u200e', /invisible/], ['\u200b', /invisible/],
    ['\u200d', /invisible/], ['\u061c', /invisible/], ['\ufeff', /invisible/], ['\u2060', /invisible/], ['\u00ad', /invisible/],
    ['＜', /look-alike/], ['﹤', /look-alike/], ['ﬁ', /look-alike/], ['\u2126', /look-alike/],
  ];
  for (const [ch, why] of cases) {
    const name = JSON.stringify(ch);
    const check = (s: Submission, path: string) => {
      const p = at(s, path);
      assert.equal(p.length, 1, `${name} at ${path}: ${JSON.stringify(checkSubmission(def, s))}`);
      assert.match(p[0]!.message, why, `${name} at ${path}`);
    };
    check({ ...base, from: { name: `Pat${ch}`, email: PAT.email } }, 'from.name');
    check({ ...base, note: `n${ch}` }, 'note');
    check({ ...base, replies: { rubric: { state: 'given', value: `v${ch}` } } }, 'replies.rubric');
    check({ ...base, replies: { rubric: { state: 'given', value: 'v', note: `n${ch}` } } }, 'replies.rubric.note');
    check({ ...base, replies: { office: { state: 'ask', name: `Reg${ch}`, email: 'reg@example.edu' } } }, 'replies.office.name');
    check({ ...base, replies: { office: { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: `n${ch}` } } }, 'replies.office.note');
    check({ ...base, files: [{ ...f, name: `f${ch}.csv` }] }, 'files[0].name');
    check({ ...base, files: [{ ...f, type: `text/csv${ch}` }] }, 'files[0].type');
  }
  // Ordinary text in any script, with the punctuation people type, is accepted as it is.
  const fine = 'Señora O’Brien — “café” 中文 العربية 😀 (half off? no: 50%)';
  assert.deepEqual(checkSubmission(def, { ...base, from: { name: 'Zoë O’Brien', email: PAT.email }, note: fine, replies: { rubric: { state: 'given', value: fine, note: fine } } }), []);
});
