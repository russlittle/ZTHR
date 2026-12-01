import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_LIMITS, checkIntake, checkSubmission, delegations, items, loadDraft, pageReply, progress, saveDraft, settle, toSource, toSources, type FileRef, type IntakeDef, type Item, type Merged, type Submission } from './index.ts';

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
        { id: 'langs', kind: 'choices', label: 'Languages students write in', why: 'So the page is offered in them.', options: ['English', 'Spanish', 'French'], default: ['English', 'Spanish'] },
        { id: 'rubric', kind: 'longtext', label: 'Anything about the rubric', why: 'So the rubric is yours.', default: 'Use the published rubric.' },
        { id: 'office', kind: 'text', label: 'Office name', why: 'So the tool uses your words.', default: 'Office of Prior Learning' },
      ],
    },
  ],
};

const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sha = 'a'.repeat(64);
const file = (o: Partial<FileRef> = {}): FileRef => ({ key: key(1), item: 'fields', name: 'fields.xlsx', size: 2048, sha256: sha, type: 'application/zip', ...o });
const sub = (o: Partial<Submission> = {}): Submission => ({ form: 'cpl', version: 2, from: { name: 'Cheryl', email: 'cheryl@example.edu' }, replies: {}, files: [], ...o });
const withItem = (i: { [K in keyof Item]?: Item[K] | undefined }, extra: Partial<IntakeDef> = {}): IntakeDef => ({ ...def, ...extra, sections: [{ ...def.sections[0]!, items: [{ id: 'x', kind: 'text', label: 'X', why: 'Because.', default: 'd', ...i } as Item] }] });

test('a well-made definition has no mistakes, and items come in page order with their section', () => {
  assert.deepEqual(checkIntake(def), []);
  assert.deepEqual(
    items(def).map((x) => `${x.section.id}/${x.item.id}`),
    ['registrar/posts', 'registrar/fee', 'registrar/fields', 'faculty/langs', 'faculty/rubric', 'faculty/office'],
  );
});

test('authoring mistakes are each named in a sentence', () => {
  assert.deepEqual(checkIntake({ ...def, id: 'Bad Id', version: 0, sections: [] }), ['the form id "Bad Id" must be lower case letters, digits and dashes', 'the version must be a whole number from 1', 'there are no sections']);
  assert.deepEqual(checkIntake({ ...def, version: 1.5 }), ['the version must be a whole number from 1']);
  assert.deepEqual(checkIntake({ ...def, id: '-x' }), ['the form id "-x" must be lower case letters, digits and dashes']);
  assert.deepEqual(checkIntake({ ...def, id: 'a'.repeat(65) }).length, 1);
  assert.deepEqual(checkIntake({ ...def, id: 'a'.repeat(64) }), []);
  assert.deepEqual(checkIntake({ ...def, sections: [{ id: 'S', title: 't', who: ' ', intro: '', items: [] }] }), ['the section id "S" must be lower case letters, digits and dashes', 'section "S" has no items', 'section "S" does not say who could answer it']);
  assert.deepEqual(checkIntake({ ...def, sections: [def.sections[0]!, { ...def.sections[1]!, id: 'registrar' }] }), ['the id "registrar" is used twice']);
  assert.deepEqual(checkIntake(withItem({ id: 'registrar' })), ['the id "registrar" is used twice']);
  assert.deepEqual(checkIntake(withItem({ kind: 'dial' as never })), ['item "x" has an unknown kind "dial"', 'item "x" recommends an answer it would not accept']);
  assert.deepEqual(checkIntake(withItem({ why: '  ' })), ['item "x" does not say why it helps']);
  assert.deepEqual(checkIntake(withItem({ kind: 'choice', options: ['a'], default: 'a' })), ['item "x" offers fewer than two options']);
  assert.deepEqual(checkIntake(withItem({ kind: 'choices', options: [], default: [] })), ['item "x" offers fewer than two options']);
  assert.deepEqual(checkIntake(withItem({ options: ['a', 'b'] })), ['item "x" has options but is not a choice']);
  assert.deepEqual(checkIntake(withItem({ kind: 'choice', options: ['a', 'a'], default: 'a' })), ['item "x" offers an option twice']);
  assert.deepEqual(checkIntake(withItem({ kind: 'files', default: undefined })), ['files item "x" needs accepted types and no default']);
  assert.deepEqual(checkIntake(withItem({ kind: 'files', default: undefined, accept: [] })), ['files item "x" needs accepted types and no default']);
  assert.deepEqual(checkIntake(withItem({ kind: 'files', accept: ['pdf'] })), ['files item "x" needs accepted types and no default']);
  assert.deepEqual(checkIntake(withItem({ kind: 'files', default: undefined, accept: ['pdf'] })), []);
  assert.deepEqual(checkIntake(withItem({ accept: ['pdf'] })), ['item "x" accepts files but is not a files item']);
  assert.deepEqual(checkIntake(withItem({ default: undefined })), ['item "x" has no recommended answer']);
});

test('a recommendation must be an answer the item itself accepts', () => {
  const bad = (i: Parameters<typeof withItem>[0]) => checkIntake(withItem(i));
  const msg = ['item "x" recommends an answer it would not accept'];
  assert.deepEqual(bad({ kind: 'confirm', default: 'yes' }), msg);
  assert.deepEqual(bad({ kind: 'confirm', default: false }), []);
  assert.deepEqual(bad({ kind: 'choice', options: ['a', 'b'], default: 'c' }), msg);
  assert.deepEqual(bad({ kind: 'choice', options: ['a', 'b'], default: ['a'] }), msg);
  assert.deepEqual(bad({ kind: 'choices', options: ['a', 'b'], default: ['a', 'c'] }), msg);
  assert.deepEqual(bad({ kind: 'choices', options: ['a', 'b'], default: ['a', 'a'] }), msg);
  assert.deepEqual(bad({ kind: 'choices', options: ['a', 'b'], default: 'a' }), msg);
  assert.deepEqual(bad({ kind: 'choices', options: ['a', 'b'], default: [] }), []);
  assert.deepEqual(bad({ kind: 'text', default: true }), msg);
  assert.deepEqual(bad({ kind: 'text', default: 'x'.repeat(500) }), []);
  assert.deepEqual(bad({ kind: 'text', default: 'x'.repeat(501) }), msg);
  assert.deepEqual(checkIntake(withItem({ kind: 'text', default: 'x'.repeat(11) }, { limits: { ...DEFAULT_LIMITS, text: 10 } })), msg);
  assert.deepEqual(checkIntake(withItem({ kind: 'text', default: 'x'.repeat(10) }, { limits: { ...DEFAULT_LIMITS, text: 10 } })), []);
  assert.deepEqual(bad({ kind: 'longtext', default: 'x'.repeat(5000) }), []);
  assert.deepEqual(checkIntake(withItem({ kind: 'longtext', default: '😀'.repeat(10) }, { limits: { ...DEFAULT_LIMITS, text: 10 } })), [], 'characters, not code units');
  assert.deepEqual(checkIntake(withItem({ kind: 'longtext', default: 'x'.repeat(11) }, { limits: { ...DEFAULT_LIMITS, text: 10 } })), msg);
});

test('an untouched page is a whole answer: every item takes its recommendation', () => {
  const s = settle(def, {});
  assert.deepEqual(
    s.map((x) => [x.item.id, x.state, x.value]),
    [
      ['posts', 'taken', true],
      ['fee', 'taken', 'In Banner'],
      ['fields', 'taken', null],
      ['langs', 'taken', ['English', 'Spanish']],
      ['rubric', 'taken', 'Use the published rubric.'],
      ['office', 'taken', 'Office of Prior Learning'],
    ],
  );
  assert.equal(s[0]!.section.id, 'registrar');
  assert.equal(s[3]!.section.id, 'faculty');
  assert.deepEqual(progress(def, {}), { total: 6, taken: 6, changed: 0, asked: 0 });
});

test('an answer that differs is a correction, one that matches is the recommendation, and a person can be asked instead', () => {
  const s = settle(def, {
    posts: { state: 'given', value: false },
    fee: { state: 'given', value: 'In Banner' },
    langs: { state: 'given', value: ['Spanish', 'English'] },
    rubric: { state: 'given', value: '  Use the published rubric. ' },
    office: { state: 'ask', name: 'Pat', email: 'pat@example.edu', note: 'knows' },
    fields: { state: 'default' },
  });
  assert.deepEqual(
    s.map((x) => [x.item.id, x.state, x.value]),
    [
      ['posts', 'changed', false],
      ['fee', 'taken', 'In Banner'],
      ['fields', 'taken', null],
      ['langs', 'taken', ['English', 'Spanish']],
      ['rubric', 'taken', 'Use the published rubric.'],
      ['office', 'ask', null],
    ],
  );
  assert.deepEqual(s[5]!.ask, { name: 'Pat', email: 'pat@example.edu', note: 'knows' });
  assert.deepEqual(settle(def, { office: { state: 'ask', name: 'Pat', email: 'p@e.edu' } })[5]!.ask, { name: 'Pat', email: 'p@e.edu' });
  assert.equal(settle(def, { office: { state: 'ask', name: 'Pat', email: 'p@e.edu', note: '' } })[5]!.ask!.note, undefined);
  const more = settle(def, { langs: { state: 'given', value: ['English'] }, rubric: { state: 'given', value: 'Other' }, fee: { state: 'given', value: 'In the tool' } });
  assert.deepEqual(more.filter((x) => x.state === 'changed').map((x) => x.item.id), ['fee', 'langs', 'rubric']);
  assert.equal(settle(def, { langs: { state: 'given', value: ['English', 'French'] } })[3]!.state, 'changed', 'same length, different options');
  assert.equal(settle(def, { posts: { state: 'given', value: true } })[0]!.state, 'taken');
  assert.equal(settle(def, { posts: { state: 'given', value: 'true' } })[0]!.state, 'changed', 'text is not a yes');
  assert.equal(settle(def, { langs: { state: 'given', value: 'English, Spanish' } })[3]!.state, 'changed');
  assert.deepEqual(progress(def, { posts: { state: 'given', value: false }, office: { state: 'ask', name: 'P', email: 'p@e.edu' } }), { total: 6, taken: 4, changed: 1, asked: 1 });
});

test('a complete reply from an untouched page is accepted', () => {
  assert.deepEqual(checkSubmission(def, sub()), []);
  assert.deepEqual(checkSubmission(def, sub({ files: [file()], note: 'Thanks' })), []);
  // The page always sends its answers and its list of files, even when both are empty: a reply without them is not one it makes.
  assert.deepEqual(checkSubmission(def, { ...sub(), replies: undefined as never, files: undefined as never }).map((p) => p.path), ['replies', 'files']);
});

test('who it is from, and which form and version, are checked', () => {
  assert.deepEqual(checkSubmission(def, sub({ form: 'other', version: 1 })), [
    { path: 'form', message: 'this reply is for "other", not "cpl"' },
    { path: 'version', message: 'the page has changed since this reply was started; reload it to carry on' },
  ]);
  assert.deepEqual(checkSubmission(def, sub({ from: { name: '', email: 'nope' } })), [
    { path: 'from.name', message: 'a name is needed' },
    { path: 'from.email', message: 'that does not look like an email address' },
  ]);
  assert.deepEqual(checkSubmission(def, sub({ from: undefined as never })).map((p) => p.path), ['from.name', 'from.email']);
  assert.deepEqual(checkSubmission(def, sub({ from: { name: 'x'.repeat(201), email: 'a@b.co' } })).map((p) => p.path), ['from.name']);
  assert.deepEqual(checkSubmission(def, sub({ from: { name: 'x'.repeat(200), email: 'a@b.co' } })), []);
  const lim = { ...def, limits: { ...DEFAULT_LIMITS, text: 3 } };
  assert.deepEqual(checkSubmission(lim, sub({ note: 'abcd' })), [{ path: 'note', message: 'a note can have at most 3 characters' }]);
  assert.deepEqual(checkSubmission(lim, sub({ note: 'abc' })), []);
  assert.deepEqual(checkSubmission(def, sub({ note: 5 as never })).map((p) => p.path), ['note']);
});

test('each reply is checked against its item', () => {
  const p = (replies: Submission['replies']) => checkSubmission(def, sub({ replies }));
  assert.deepEqual(p({ nope: { state: 'default' } }), [{ path: 'replies.nope', message: 'there is no such question' }]);
  assert.deepEqual(p({ fee: { state: 'given', value: 'Elsewhere' } }), [{ path: 'replies.fee', message: 'that is not one of the answers offered' }]);
  assert.deepEqual(p({ office: { state: 'given', value: 'x'.repeat(501) } }), [{ path: 'replies.office', message: 'that answer is too long' }]);
  assert.deepEqual(p({ rubric: { state: 'given', value: 7 as never } }), [{ path: 'replies.rubric', message: 'that answer is too long' }]);
  assert.deepEqual(p({ fields: { state: 'given', value: 'a file' } }), [{ path: 'replies.fields', message: 'files are sent as files, not as an answer' }]);
  assert.deepEqual(p({ posts: { state: 'maybe' } as never }), [{ path: 'replies.posts', message: 'the reply is not one the page makes' }]);
  assert.deepEqual(p({ posts: null as never }), [{ path: 'replies.posts', message: 'the reply is not one the page makes' }]);
  assert.deepEqual(p({ posts: { state: 'given', value: false }, fee: { state: 'given', value: 'In the tool' }, langs: { state: 'given', value: ['French'] }, fields: { state: 'default' } }), []);
  assert.deepEqual(p({ office: { state: 'ask', name: '', email: 'x' } }), [
    { path: 'replies.office.name', message: 'a name is needed' },
    { path: 'replies.office.email', message: 'that does not look like an email address' },
  ]);
  assert.deepEqual(p({ fields: { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: 'n'.repeat(2000) } }), []);
  assert.deepEqual(p({ fields: { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: 'n'.repeat(2001) } }), [{ path: 'replies.fields.note', message: 'a note can have at most 2000 characters' }]);
  assert.deepEqual(p({ fields: { state: 'ask', name: 'Reg', email: 'reg@example.edu', note: 3 as never } }), [{ path: 'replies.fields.note', message: 'a note can have at most 2000 characters' }]);
});

test('files must answer a request for files, in a kind it asks for, received once, within the limits', () => {
  const p = (files: FileRef[], d = def) => checkSubmission(d, sub({ files }));
  assert.deepEqual(p([file({ item: 'posts' })]), [{ path: 'files[0]', message: 'this file does not answer a request for files' }]);
  assert.deepEqual(p([file({ item: 'gone' })]), [{ path: 'files[0]', message: 'this file does not answer a request for files' }]);
  assert.deepEqual(p([file({ name: 'fields.exe' })]), [{ path: 'files[0]', message: 'this kind of file is not asked for here; send pdf, xlsx, csv' }]);
  assert.deepEqual(p([file({ name: 'xlsx' })]).length, 1, 'a name with no extension');
  assert.deepEqual(p([file({ name: '.csv' })]).length, 1, 'a name that is only an extension');
  assert.deepEqual(p([file({ name: 'FIELDS.CSV' })]), []);
  assert.deepEqual(p([file({ name: 'a.b.pdf' })]), []);
  assert.deepEqual(p([file({ key: 'not-a-key' })]), [{ path: 'files[0]', message: 'this file was not received, or is listed twice' }]);
  assert.deepEqual(p([file(), file()]), [{ path: 'files[1]', message: 'this file was not received, or is listed twice' }]);
  assert.deepEqual(p([file(), file({ key: key(2) })]), []);
  assert.deepEqual(p([file({ key: `x${key(1)}` })]).length, 1);
  assert.deepEqual(p([file({ key: `${key(1)}0` })]).length, 1);
  assert.deepEqual(p([file({ size: -1 })]), [{ path: 'files[0]', message: 'this file is larger than the page allows' }]);
  assert.deepEqual(p([file({ size: 1.5 })]).length, 1);
  assert.deepEqual(p([file({ size: 0 })]), []);
  assert.deepEqual(p([file({ size: DEFAULT_LIMITS.fileBytes })]), []);
  assert.deepEqual(p([file({ size: DEFAULT_LIMITS.fileBytes + 1 })]).length, 1);
  assert.deepEqual(p([file({ sha256: 'A'.repeat(64) })]), [{ path: 'files[0]', message: 'this file has no checksum' }]);
  assert.deepEqual(p([file({ sha256: 'a'.repeat(63) })]).length, 1);
  assert.deepEqual(p([file({ sha256: `x${'a'.repeat(64)}` })]).length, 1);
  assert.deepEqual(p([file({ sha256: `${'a'.repeat(64)}x` })]).length, 1);
  const two = { ...def, limits: { ...DEFAULT_LIMITS, files: 1 } };
  assert.deepEqual(p([file()], two), []);
  assert.deepEqual(p([file(), file({ key: key(2) })], two), [{ path: 'files', message: 'at most 1 files can be sent at once' }]);
});

test('a file with signs of student details is kept only when the sender says it holds none', () => {
  const msg = [{ path: 'files[0]', message: 'this file may hold student details: remove them and send it again, or confirm it holds none' }];
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ signs: { 'student id': 2 } })] })), msg);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ signs: { 'student id': 2 }, confirmed: 'yes' as never })] })), msg);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ signs: { 'student id': 2 }, confirmed: true })] })), []);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ signs: {} })] })), []);
});

test('a draft comes back as it was saved, for the same form, within its age', () => {
  const d = { from: { name: 'Cheryl', email: 'c@e.edu' }, replies: { fee: { state: 'given', value: 'In the tool' } as const, office: { state: 'ask', name: 'P', email: 'p@e.edu' } as const, posts: { state: 'default' } as const }, files: [file()], note: 'later' };
  const raw = saveDraft(def, d, 1000);
  assert.deepEqual(JSON.parse(raw).form, 'cpl');
  assert.deepEqual(JSON.parse(raw).version, 2);
  assert.deepEqual(loadDraft(def, raw, 2000), { ...d, dropped: [], savedAt: 1000 });
  assert.equal(loadDraft(def, raw, 1000 + 60 * 24 * 3600_000)?.savedAt, 1000, 'exactly at the limit is kept');
  assert.equal(loadDraft(def, raw, 1001 + 60 * 24 * 3600_000), null);
  assert.equal(loadDraft(def, raw, 1500, 500)?.savedAt, 1000);
  assert.equal(loadDraft(def, raw, 1501, 500), null);
  assert.equal(loadDraft({ ...def, id: 'other' }, raw, 2000), null);
  assert.equal(loadDraft(def, null, 2000), null);
  assert.equal(loadDraft(def, '', 2000), null);
  assert.equal(loadDraft(def, '{not json', 2000), null);
  assert.equal(loadDraft(def, 'null', 2000), null);
  assert.equal(loadDraft(def, JSON.stringify({ form: 'cpl', savedAt: '1000' }), 2000), null);
  assert.equal(loadDraft(def, JSON.stringify({ form: 'cpl' }), 2000), null);
});

test('a draft drops, and names, what the page no longer asks or would refuse', () => {
  const raw = JSON.stringify({
    form: 'cpl',
    version: 1,
    savedAt: 0,
    from: { name: 5, email: 'c@e.edu' },
    replies: { gone: { state: 'default' }, fee: { state: 'given', value: 'Nowhere' }, office: { state: 'ask', name: 'P' }, langs: { state: 'given', value: ['French'] }, posts: { state: 'odd' }, rubric: null },
    files: [file(), file({ item: 'posts', name: 'x.pdf' }), null],
  });
  const d = loadDraft(def, raw, 1)!;
  assert.deepEqual(d.replies, { langs: { state: 'given', value: ['French'] } });
  assert.deepEqual(d.dropped, ['gone', 'fee', 'office', 'posts', 'rubric', 'file x.pdf', 'file undefined']);
  assert.deepEqual(d.files, [file()]);
  assert.deepEqual(d.from, { email: 'c@e.edu' });
  assert.equal('note' in d, false);
  const bare = loadDraft(def, JSON.stringify({ form: 'cpl', savedAt: 0, note: 3 }), 1)!;
  assert.deepEqual(bare, { from: {}, replies: {}, files: [], dropped: [], savedAt: 0 });
  assert.deepEqual(loadDraft(def, JSON.stringify({ form: 'cpl', savedAt: 0, from: { name: 'N', email: 7 } }), 1)!.from, { name: 'N' });
  assert.deepEqual(loadDraft(def, JSON.stringify({ form: 'cpl', savedAt: 0, replies: { office: { state: 'ask', email: 'e@e.edu' } } }), 1)!.dropped, ['office']);
});

test('the reply becomes a source file the factory reads: every item, how it was settled, and every file by checksum', () => {
  const s = sub({
    note: 'Two things\nto add',
    replies: { posts: { state: 'given', value: false }, langs: { state: 'given', value: ['French'] }, office: { state: 'ask', name: 'Pat', email: 'pat@example.edu', note: 'runs\nthe office' }, rubric: { state: 'given', value: '' } },
    files: [file(), file({ key: key(2), name: 'map.pdf', size: 3 * 1024 * 1024, type: 'application/pdf', confirmed: true, signs: { grade: 1 } }), file({ key: key(3), name: 'tiny.csv', size: 10, type: 'text/plain' })],
  });
  assert.equal(
    toSource(def, s, '2026-12-01T10:00:00Z'),
    `# What Example University told the factory

Reply to "Help us build the CPL tool" (form cpl, version 2) from Cheryl <cheryl@example.edu>, received 2026-12-01T10:00:00Z.

Note from Cheryl: Two things / to add

## Registrar and Banner

- Approved credit is posted to Banner by the registrar: no (corrected; the factory had recommended “yes”).
- Where is the fee charged?: In Banner (the factory’s recommendation; not confirmed by Cheryl: an assumption).
- Banner field list: 3 files sent.
  - fields.xlsx (application/zip, 2 KB, sha256 aaaaaaaaaaaaaaaa, key ${key(1)})
  - map.pdf (application/pdf, 3.0 MB, sha256 aaaaaaaaaaaaaaaa, key ${key(2)}), checked by the sender for student details
  - tiny.csv (text/plain, 1 KB, sha256 aaaaaaaaaaaaaaaa, key ${key(3)})

## Faculty

- Languages students write in: French (corrected; the factory had recommended “English; Spanish”).
- Anything about the rubric: (left blank) (corrected; the factory had recommended “Use the published rubric.”).
- Office name: not answered yet; to be asked of Pat <pat@example.edu> (runs / the office).
`,
  );
});

test('a source file says when no files came, when one did, and who will send them', () => {
  const one = toSource(def, sub({ files: [file({ size: 1024 * 1024 - 1 })] }), 't');
  assert.ok(one.includes('- Banner field list: 1 file sent.\n  - fields.xlsx (application/zip, 1024 KB,'), one);
  assert.ok(toSource(def, sub({ files: [file({ size: 1024 * 1024 })] }), 't').includes('1.0 MB'));
  const none = toSource(def, sub({ note: '  ', replies: { fields: { state: 'ask', name: 'Reg', email: 'reg@example.edu' } } }), 't');
  assert.ok(none.includes('- Banner field list: none sent. To be sent by Reg <reg@example.edu>.\n'), none);
  assert.ok(!none.includes('Note from'));
  assert.ok(toSource(def, sub({ replies: { fields: { state: 'ask', name: 'Reg', email: 'r@e.edu', note: 'has\nthem' } } }), 't').includes('To be sent by Reg <r@e.edu> (has / them).'));
  assert.ok(toSource(def, sub({ replies: { office: { state: 'ask', name: 'Pat', email: 'p@e.edu' } } }), 't').includes('- Office name: not answered yet; to be asked of Pat <p@e.edu>.\n'));
  assert.ok(toSource(def, sub(), 't').includes('- Approved credit is posted to Banner by the registrar: yes (the factory’s recommendation; not confirmed by Cheryl: an assumption).'));
  assert.ok(toSource(def, sub(), 't').endsWith('(the factory’s recommendation; not confirmed by Cheryl: an assumption).\n'));
  const odd = { ...def, sections: [{ ...def.sections[1]!, items: [{ id: 'n', kind: 'longtext', label: 'N', why: 'w', default: '' } as Item] }] };
  assert.ok(toSource(odd, sub({ replies: { n: { state: 'given', value: 'new' } } }), 't').includes('- N: new (corrected; the factory had recommended “”).'));
  const nodefault = { ...def, sections: [{ ...def.sections[1]!, items: [{ id: 'n', kind: 'text', label: 'N', why: 'w' } as Item] }] };
  assert.ok(toSource(nodefault, sub({ replies: { n: { state: 'given', value: 'new' } } }), 't').includes('- N: new (corrected; the factory had recommended “”).'));
  assert.ok(toSource(nodefault, sub(), 't').includes('- N: (left blank) (the factory’s recommendation; not confirmed by Cheryl: an assumption).'));
});

test('everyone a reply hands questions to is listed once, with their items', () => {
  const s = sub({ replies: { fee: { state: 'ask', name: 'Reg', email: ' Reg@Example.edu ' }, fields: { state: 'ask', name: 'Registrar', email: 'reg@example.edu' }, office: { state: 'ask', name: 'Pat', email: 'pat@example.edu' }, posts: { state: 'given', value: true } } });
  assert.deepEqual(delegations(def, s), [
    { name: 'Reg', email: 'reg@example.edu', items: ['fee', 'fields'] },
    { name: 'Pat', email: 'pat@example.edu', items: ['office'] },
  ]);
  assert.deepEqual(delegations(def, sub()), []);
});

test('edges a mutant would blur: version 1, item ids, choices without options, odd values, notes on answers', () => {
  assert.deepEqual(checkIntake({ ...def, version: 1 }), []);
  assert.deepEqual(checkIntake(withItem({ id: 'X' })), ['the item id "X" must be lower case letters, digits and dashes']);
  assert.deepEqual(checkIntake(withItem({ kind: 'choice', options: undefined, default: 'x' })), ['item "x" offers fewer than two options', 'item "x" recommends an answer it would not accept']);
  assert.deepEqual(checkIntake(withItem({ kind: 'choices', options: undefined, default: ['x'] })), ['item "x" offers fewer than two options', 'item "x" recommends an answer it would not accept']);
  assert.equal(settle(def, { langs: { state: 'given', value: 'xy' } })[3]!.state, 'changed', 'a text is not a list, even of the same length');
  assert.equal(settle(def, { office: { state: 'given', value: true } })[5]!.state, 'changed', 'a yes is not a text');
  const padded = { ...def, sections: [{ ...def.sections[1]!, items: [{ id: 'o', kind: 'text', label: 'O', why: 'w', default: 'Office ' } as Item] }] };
  assert.equal(settle(padded, { o: { state: 'given', value: 'Office' } })[0]!.state, 'taken');
  const n = settle(def, { posts: { state: 'given', value: false, note: '  It is the bursar.  ' }, fee: { state: 'given', value: 'In Banner', note: 'sure' }, office: { state: 'given', value: 'x', note: '  ' } });
  assert.equal(n[0]!.note, 'It is the bursar.');
  assert.equal(n[1]!.note, 'sure');
  assert.equal(n[1]!.state, 'taken');
  assert.equal('note' in n[5]!, false);
  assert.equal('note' in settle(def, {})[0]!, false);
  const src = toSource(def, sub({ replies: { posts: { state: 'given', value: false, note: 'It is the\nbursar' }, fee: { state: 'given', value: '  In the tool \n now ' } } }), 't');
  assert.ok(src.includes('registrar: no (corrected; the factory had recommended “yes”). Note: It is the / bursar\n'), src);
  assert.ok(src.includes('- Where is the fee charged?: In the tool / now (corrected'), src);
  assert.deepEqual(checkSubmission(def, sub({ replies: { posts: { state: 'given', value: false, note: 'n'.repeat(2001) } } })), [{ path: 'replies.posts.note', message: 'a note can have at most 2000 characters' }]);
  assert.deepEqual(checkSubmission(def, sub({ replies: { posts: { state: 'given', value: false, note: 'n'.repeat(2000) } } })), []);
  const twoFiles = { ...def, sections: [def.sections[0]!, { ...def.sections[1]!, items: [{ id: 'samples', kind: 'files', label: 'Samples', why: 'w', accept: ['pdf'] } as Item] }] };
  const s2 = toSource(twoFiles, sub({ files: [file(), file({ key: key(2), item: 'samples', name: 's.pdf' })] }), 't');
  assert.ok(s2.includes('- Banner field list: 1 file sent.\n  - fields.xlsx'), s2);
  assert.ok(s2.includes('- Samples: 1 file sent.\n  - s.pdf'), s2);
  assert.equal(loadDraft(def, JSON.stringify(5), 1), null);
  assert.equal(loadDraft(def, JSON.stringify('cpl'), 1), null);
});

test('what the factory proposed is listed by id, not restated: confirmed only when the person chose it, otherwise an assumption', () => {
  const drawnDef = { ...def, sections: [{ ...def.sections[0]!, items: [{ ...def.sections[0]!.items[0]!, from: 'walk' }, { ...def.sections[0]!.items[1]!, from: 'walk' }, def.sections[0]!.items[2]!] }] };
  const src = toSource(drawnDef, sub(), 't');
  assert.ok(src.includes('## Registrar and Banner\n\n- Not confirmed by Cheryl; the factory\'s proposals stand as assumptions: posts, fee.\n- Banner field list: none sent.\n'), src);
  assert.ok(!src.includes('Approved credit is posted'));
  const changed = toSource(drawnDef, sub({ replies: { posts: { state: 'given', value: false } } }), 't');
  assert.ok(changed.includes('- Not confirmed by Cheryl; the factory\'s proposals stand as assumptions: fee.\n- Approved credit is posted to Banner by the registrar: no (corrected;'), changed);
  const noted = toSource(drawnDef, sub({ replies: { fee: { state: 'given', value: 'In Banner', note: 'via the bursar' } } }), 't');
  assert.ok(noted.includes('- Not confirmed by Cheryl; the factory\'s proposals stand as assumptions: posts.\n- Where is the fee charged?: In Banner (the factory’s recommendation, confirmed by Cheryl). Note: via the bursar'), noted);
  assert.ok(!toSource(drawnDef, sub({ replies: { posts: { state: 'ask', name: 'P', email: 'p@e.edu' }, fee: { state: 'given', value: 'In the tool' } } }), 't').includes('Confirmed as'));
  const chosen = toSource(drawnDef, sub({ replies: { posts: { state: 'given', value: true } } }), 't');
  assert.ok(chosen.includes('- Confirmed as the factory proposed: posts (by Cheryl).\n- Not confirmed by Cheryl; the factory\'s proposals stand as assumptions: fee.\n'), chosen);
});

test('a recommendation the sender never touched is written as an assumption, never as their answer', () => {
  const md = toSource(def, sub(), 't');
  assert.ok(!/accepted|confirmed as/i.test(md.replace(/not confirmed by Cheryl/g, '')), md);
  for (const label of ['Approved credit is posted to Banner by the registrar', 'Where is the fee charged?', 'Languages students write in', 'Anything about the rubric', 'Office name']) {
    assert.ok(md.includes(`- ${label}: `) && md.split(`- ${label}: `)[1]!.split('\n')[0]!.endsWith('(the factory’s recommendation; not confirmed by Cheryl: an assumption).'), `${label}\n${md}`);
  }
});

test('a recommendation the sender chose explicitly is written as confirmed by them', () => {
  const md = toSource(def, sub({ replies: { fee: { state: 'given', value: 'In Banner' } } }), 't');
  assert.ok(md.includes('- Where is the fee charged?: In Banner (the factory’s recommendation, confirmed by Cheryl).'), md);
  assert.ok(md.includes('- Office name: Office of Prior Learning (the factory’s recommendation; not confirmed by Cheryl: an assumption).'), md);
});

test('what the page sends for an item: an untouched recommendation stays the default, a choice or a note is the person’s, a name or email passes it on', () => {
  const [posts, fee, fields] = def.sections[0]!.items as [Item, Item, Item];
  assert.deepEqual(pageReply(fee, {}), { state: 'default' });
  assert.deepEqual(pageReply(fee, { value: 'In Banner' }), { state: 'default' }, 'the recommendation, untouched');
  assert.deepEqual(pageReply(fee, { value: 'In Banner', note: '   ' }), { state: 'default' }, 'a blank note is no note');
  assert.deepEqual(pageReply(fee, { chosen: true }), { state: 'default' }, 'nothing on screen sends nothing of the person’s');
  assert.deepEqual(pageReply(fee, { value: 'In the tool' }), { state: 'given', value: 'In the tool' });
  assert.deepEqual(pageReply(fee, { value: 'In Banner', chosen: true }), { state: 'given', value: 'In Banner' }, 'chosen: confirmed as theirs');
  assert.deepEqual(pageReply(fee, { value: 'In Banner', note: '  via the bursar ' }), { state: 'given', value: 'In Banner', note: 'via the bursar' });
  assert.deepEqual(pageReply(posts, { value: false }), { state: 'given', value: false });
  assert.deepEqual(pageReply(posts, { value: true }), { state: 'default' });
  assert.deepEqual(pageReply(fields, { value: 'x' as never, chosen: true, note: 'n' }), { state: 'default' }, 'files are sent as files, never as an answer');
  assert.deepEqual(pageReply(fee, { value: 'In the tool', ask: { name: ' Pat ', email: ' pat@example.edu ', note: ' knows ' } }), { state: 'ask', name: 'Pat', email: 'pat@example.edu', note: 'knows' });
  assert.deepEqual(pageReply(fields, { ask: { name: 'Pat', email: '' } }), { state: 'ask', name: 'Pat', email: '' });
  assert.deepEqual(pageReply(fee, { ask: { name: '  ', email: 'pat@example.edu', note: '  ' } }), { state: 'ask', name: '', email: 'pat@example.edu' });
  assert.deepEqual(pageReply(fee, { value: 'In the tool', ask: { name: '  ', email: ' ' } }), { state: 'given', value: 'In the tool' }, 'a blank name and email pass nothing on');
});

test('settling: a person asked, or a correction, is something the sender did', () => {
  const s = settle(def, { office: { state: 'ask', name: 'Pat', email: 'p@e.edu' }, fee: { state: 'given', value: 'In the tool' } });
  assert.equal(s[5]!.touched, true);
  assert.equal(s[1]!.touched, true);
  assert.equal(s[0]!.touched, false);
});

test('a reply that cannot be read is named exactly, and nothing more is read from it', () => {
  assert.deepEqual(checkSubmission(def, sub({ from: { name: 'Pat\nx', email: 'pat@example.edu' } })), [{ path: 'from.name', message: 'a name is one line, without control characters' }]);
  assert.deepEqual(checkSubmission(def, sub({ replies: null as never })), [{ path: 'replies', message: 'the answers could not be read; reload the page and send again' }]);
  assert.deepEqual(checkSubmission(def, sub({ files: undefined as never })), [{ path: 'files', message: 'the list of files could not be read; reload the page and send again' }]);
  const unreadable = [{ path: 'files[0]', message: 'this file could not be read; add it again' }];
  assert.deepEqual(checkSubmission(def, sub({ files: [null as never] })), unreadable);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ name: 5 as never })] })), unreadable);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ type: 5 as never })] })), unreadable);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ key: 5 as never })] })), unreadable);
  const oneLine = [{ path: 'files[0]', message: 'a file’s name and type are one line, without control characters' }];
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ name: 'a\nb.csv' })] })), oneLine);
  assert.deepEqual(checkSubmission(def, sub({ files: [file({ type: 'text/csv\u0000' })] })), oneLine);
});

test('text written into a source is one line: breaks become a slash, other control characters a space, angle brackets look-alikes', () => {
  const src = toSource(def, sub({ replies: { rubric: { state: 'given', value: 'a\vb\u0000c <d> Vote' } } }), 't');
  assert.ok(src.includes('- Anything about the rubric: a / b c ‹d› Vote (corrected;'), src);
});

/** The CPL page as the factory draws it: proposals from the walk, two files items, and a reply merged from several senders. */
const drawn: IntakeDef = {
  ...def,
  sections: [
    { ...def.sections[0]!, items: [{ ...def.sections[0]!.items[0]!, from: 'walk' }, { ...def.sections[0]!.items[1]!, from: 'walk' }, def.sections[0]!.items[2]!] },
    { ...def.sections[1]!, items: [def.sections[1]!.items[1]!, def.sections[1]!.items[2]!, { id: 'samples', kind: 'files', label: 'Samples', why: 'w', accept: ['pdf'] } as Item] },
  ],
};
const PAT = { name: 'Pat', email: 'pat@example.edu' };
const CHERYL = { name: 'Cheryl', email: 'cheryl@example.edu' };
const reply = sub({
  note: 'From the registrar',
  replies: { posts: { state: 'given', value: true }, fee: { state: 'given', value: 'In Banner' }, rubric: { state: 'given', value: 'Ours' }, samples: { state: 'ask', name: 'Reg', email: 'reg@example.edu' } },
  files: [file({ type: 'text/csv', name: 'f.csv' })],
});
const several: Merged = {
  who: { posts: PAT, rubric: CHERYL, samples: PAT },
  files: { [key(1)]: PAT },
  senders: [{ from: CHERYL, receivedAt: 'r1', note: 'From the registrar' }, { from: PAT, receivedAt: 'r2' }, { from: CHERYL, receivedAt: 'r3' }],
  asks: { fee: [{ name: 'Dean', email: 'dean@example.edu', note: 'signs off', by: PAT }], rubric: [{ name: 'Fac', email: 'fac@example.edu', by: CHERYL }] },
};
const IDENTITY = 'A sender is only the name and email they typed on the page, not authenticated: every “from”, “by” and “sent by” below names who a reply said it came from, and is marked unverified.';
const FILE_LINE = `  - f.csv (text/csv, 2 KB, sha256 aaaaaaaaaaaaaaaa, key ${key(1)})`;

test('one reply as the factory reads it: what the sender chose, and apart from it what the factory still assumes', () => {
  const { said, assumed } = toSources(drawn, reply, 't');
  assert.equal(
    said,
    `# What Example University told the factory

Reply to "Help us build the CPL tool" (form cpl, version 2) from Cheryl <cheryl@example.edu>, received t.

${IDENTITY}

Note from Cheryl: From the registrar

## Registrar and Banner

- Confirmed as the factory proposed: posts (by Cheryl), fee (by Cheryl).
- Banner field list: 1 file sent.
${FILE_LINE}

## Faculty

- Anything about the rubric: Ours (corrected; the factory had recommended “Use the published rubric.”).
- Samples: none sent. To be sent by Reg <reg@example.edu>.
`,
  );
  assert.equal(
    assumed,
    `# What the factory assumes for Example University

These were not chosen by Cheryl in reply to "Help us build the CPL tool" (form cpl, version 2): each is the factory's recommendation or request, standing as its assumption until a person answers it.

${IDENTITY}

## Faculty

- Office name: Office of Prior Learning (the factory’s recommendation; not confirmed by Cheryl: an assumption).
`,
  );
});

test('an untouched reply: the sender said nothing but who they are, and everything stands as the factory’s assumption', () => {
  const { said, assumed } = toSources(drawn, sub(), 't');
  assert.equal(said, `# What Example University told the factory\n\nReply to "Help us build the CPL tool" (form cpl, version 2) from Cheryl <cheryl@example.edu>, received t.\n\n${IDENTITY}\n`);
  assert.equal(
    assumed,
    `# What the factory assumes for Example University

These were not chosen by Cheryl in reply to "Help us build the CPL tool" (form cpl, version 2): each is the factory's recommendation or request, standing as its assumption until a person answers it.

${IDENTITY}

## Registrar and Banner

- Not confirmed by Cheryl; the factory's proposals stand as assumptions: posts, fee.
- Banner field list: none sent.

## Faculty

- Anything about the rubric: Use the published rubric. (the factory’s recommendation; not confirmed by Cheryl: an assumption).
- Office name: Office of Prior Learning (the factory’s recommendation; not confirmed by Cheryl: an assumption).
- Samples: none sent.
`,
  );
});

test('a reply that answers everything leaves the factory nothing to assume, and a reply with no note has no note line', () => {
  const all = sub({
    replies: { posts: { state: 'given', value: false }, fee: { state: 'given', value: 'In the tool' }, rubric: { state: 'given', value: 'Ours' }, office: { state: 'given', value: 'PLA' }, samples: { state: 'ask', name: 'Reg', email: 'reg@example.edu' } },
    files: [file({ type: 'text/csv', name: 'f.csv' })],
  });
  const { said, assumed } = toSources(drawn, all, 't');
  assert.equal(assumed, '');
  assert.equal(
    said,
    `# What Example University told the factory

Reply to "Help us build the CPL tool" (form cpl, version 2) from Cheryl <cheryl@example.edu>, received t.

${IDENTITY}

## Registrar and Banner

- Approved credit is posted to Banner by the registrar: no (corrected; the factory had recommended “yes”).
- Where is the fee charged?: In the tool (corrected; the factory had recommended “In Banner”).
- Banner field list: 1 file sent.
${FILE_LINE}

## Faculty

- Anything about the rubric: Ours (corrected; the factory had recommended “Use the published rubric.”).
- Office name: PLA (corrected; the factory had recommended “Office of Prior Learning”).
- Samples: none sent. To be sent by Reg <reg@example.edu>.
`,
  );
});

test('replies merged from several senders: every line names who it came from, unverified, and the later asks stand beside the answer', () => {
  const head = `# What Example University told the factory

Replies to "Help us build the CPL tool" (form cpl, version 2): Cheryl <cheryl@example.edu>, received r1; Pat <pat@example.edu>, received r2; Cheryl <cheryl@example.edu>, received r3.

${IDENTITY}

Note from Cheryl: From the registrar

## Registrar and Banner

- Confirmed as the factory proposed: posts (by Pat <pat@example.edu>, unverified), fee (by Cheryl).
- Where is the fee charged?: answered above; also to be asked of Dean <dean@example.edu> (signs off). (from Pat <pat@example.edu>, unverified)
- Banner field list: 1 file sent.
${FILE_LINE}, sent by Pat <pat@example.edu>, unverified

## Faculty

- Anything about the rubric: Ours (corrected; the factory had recommended “Use the published rubric.”). (from Cheryl <cheryl@example.edu>, unverified)
- Anything about the rubric: answered above; also to be asked of Fac <fac@example.edu>. (from Cheryl <cheryl@example.edu>, unverified)
`;
  const office = '- Office name: Office of Prior Learning (the factory’s recommendation; not confirmed by Cheryl or Pat: an assumption).\n';
  const samples = '- Samples: none sent. To be sent by Reg <reg@example.edu>. (from Pat <pat@example.edu>, unverified)\n';
  assert.equal(toSource(drawn, reply, 't', several), `${head}${office}${samples}`);
  const { said, assumed } = toSources(drawn, reply, 't', several);
  assert.equal(said, `${head}${samples}`);
  assert.equal(
    assumed,
    `# What the factory assumes for Example University

These were not chosen by Cheryl or Pat in reply to "Help us build the CPL tool" (form cpl, version 2): each is the factory's recommendation or request, standing as its assumption until a person answers it.

${IDENTITY}

## Faculty

${office}`,
  );
  const plain: Merged = { who: {}, files: {}, senders: [{ from: CHERYL, receivedAt: 'r1' }] };
  const p = toSources(drawn, sub({ replies: { posts: { state: 'given', value: true }, fee: { state: 'given', value: 'In Banner' } } }), 't', plain);
  assert.ok(p.said.startsWith(`# What Example University told the factory\n\nReplies to "Help us build the CPL tool" (form cpl, version 2): Cheryl <cheryl@example.edu>, received r1.\n\n${IDENTITY}\n\n## Registrar and Banner\n\n- Confirmed as the factory proposed: posts (by Cheryl), fee (by Cheryl).\n`), p.said);
});

test('a question passed to someone else is something the sender did: it is in what they said, never in what the factory assumes', () => {
  const { said, assumed } = toSources(drawn, sub({ replies: { office: { state: 'ask', name: 'Pat', email: 'p@e.edu' } } }), 't');
  assert.ok(said.includes('\n## Faculty\n\n- Office name: not answered yet; to be asked of Pat <p@e.edu>.\n'), said);
  assert.ok(!assumed.includes('Office name'), assumed);
});
