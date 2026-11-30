import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deidentify, defaultRules, leakCheck, passages, type Known } from './index.ts';

const none = { rules: [] };
const clean = (text: string, known: Known, o: { rules?: typeof defaultRules } = none) => deidentify(text, { known, ...o }).text;

test('a known name goes in any case, with or without accents, spacing or hyphens, and as each of its parts', () => {
  const known = { name: ['María Elena López-García'] };
  assert.equal(clean('MARIA ELENA LOPEZ GARCIA wrote this.', known), '[NAME] wrote this.');
  assert.equal(clean('maria elena lopezgarcia', known), '[NAME]');
  assert.equal(clean('Ask Maria. Then López, then garcia.', known), 'Ask [NAME]. Then [NAME], then [NAME].');
  assert.equal(clean('Mariana and Elenas and Lopezes stay.', known), 'Mariana and Elenas and Lopezes stay.');
  assert.equal(clean('Lopez’s book and Lopez\'s pen', known), '[NAME]’s book and [NAME]\'s pen');
  assert.equal(clean('Mary Ann', { name: ['MaryAnn'] }), '[NAME]');
  assert.equal(clean('Mary - Ann', { name: ['MaryAnn'] }), '[NAME]');
  assert.equal(clean('Mary    Ann', { name: ['MaryAnn'] }), 'Mary    Ann', 'more than three characters apart are two words');
  assert.equal(clean('Mary\nAnn', { name: ['MaryAnn'] }), 'Mary\nAnn', 'a line break separates');
});

test('letters that do not decompose, compatibility forms and combining marks are folded too', () => {
  assert.equal(clean('Søren Łukasz Strasse', { name: ['Soren Lukasz Straße'] }), '[NAME]');
  assert.equal(clean('José came', { name: ['José'] }), '[NAME] came', 'the combining accent goes with the name');
  assert.equal(clean('ＭＡＲＩＡ', { name: ['Maria'] }), '[NAME]');
  assert.equal(clean('Æsa Ðor Þor ħal ıra ŀa œb', { name: ['aesa dor thor hal ira la oeb'] }), '[NAME]');
  assert.equal(clean('Ødegaard', { name: ['odegaard'] }), '[NAME]');
});

test('a name part that is an everyday word goes only with a capital', () => {
  const known = { name: ['Will Rose'] };
  assert.equal(clean('I will see Will and a rose by Rose; WILL ROSE.', known), 'I will see [NAME] and a rose by [NAME]; [NAME].');
  assert.equal(clean('will rose', known), '[NAME]', 'the whole name in any case');
  assert.equal(clean('I will go', { name: ['Will'] }), 'I will go');
  assert.equal(clean('Will goes', { name: ['Will'] }), '[NAME] goes');
});

test('initials: dotted, solid with three or more letters, and a single initial beside the name', () => {
  const known = { name: ['Maria Elena Lopez'] };
  assert.equal(clean('Signed M.E.L. and M. E. L. and MEL and M.L. and ML.', known), 'Signed [NAME] and [NAME] and [NAME] and [NAME] and ML.');
  assert.equal(clean('mel and m.e.l. and Mel', known), 'mel and m.e.l. and Mel', 'initials are capitals');
  assert.equal(clean('M. Lopez, and Lopez, M. and E Lopez', known), '[NAME], and [NAME] and [NAME]');
  assert.equal(clean('Q. Lopez and Lopez, Q.', known), 'Q. [NAME] and [NAME], Q.', 'not the person\'s initial');
  assert.equal(clean('AM. Lopez', known), 'AM. [NAME]');
  assert.equal(clean('Lopez, M.x', known), '[NAME], M.x');
  assert.equal(clean('M.   Lopez', known), 'M.   [NAME]');
  assert.equal(clean('JS ran', { name: ['Jo Smith'] }), 'JS ran', 'two letters solid are too common to be initials');
  assert.equal(clean('J.S. ran', { name: ['Jo Smith'] }), '[NAME] ran');
});

test('emails, phones, ids, employers, addresses and URLs through their variants', () => {
  assert.equal(clean('write mlopez@example.edu or MLopez or m.lopez', { email: ['mlopez@example.edu'] }), 'write [EMAIL] or [EMAIL] or [EMAIL]');
  const phone = { phone: ['+1 (555) 012-3456'] };
  assert.equal(clean('call 555.012.3456, 15550123456, 012 3456 or x5550123456y', phone), 'call [PHONE], [PHONE], [PHONE] or [PHONE]');
  assert.equal(clean('call 12-34', { phone: ['12-34'] }), 'call [PHONE]', 'a short phone is matched as written');
  assert.equal(clean('ids A00987654, a-00987654, 00987654 and 9876 stay?', { id: ['A00987654'] }), 'ids [ID], [ID], [ID] and 9876 stay?');
  assert.equal(clean('id 1234 and 12345', { id: ['1234'] }), 'id [ID] and 12345');
  assert.equal(clean('at Acme Widgets, Acme Widgets Inc. and ACME WIDGETS LLC', { employer: ['Acme Widgets, Inc.'] }), 'at [EMPLOYER], [EMPLOYER] and [EMPLOYER]');
  assert.equal(clean('at 12 Elm St. in Springfield, by 12 elm street', { address: ['12 Elm Street, Springfield'] }), 'at [ADDRESS]. in [ADDRESS], by [ADDRESS]');
  assert.equal(clean('at 9 Oak Ave and 9 Oak Avenue', { address: ['9 Oak Ave'] }), 'at [ADDRESS] and [ADDRESS]');
  assert.equal(clean('see linkedin.com/in/mlopez or www.linkedin.com/in/mlopez/', { url: ['https://www.linkedin.com/in/mlopez/'] }), 'see [URL] or [URL]/');
  assert.equal(clean('see example.org/me', { url: ['www.example.org/me'] }), 'see [URL]');
  assert.equal(clean('from Springfield', { hometown: ['Springfield'] }), 'from [HOMETOWN]', 'any other category is removed as a phrase');
  assert.equal(clean('a b', { name: ['a', ' '], id: [] }), 'a b', 'one character is not an identifier');
});

test('the default rules catch identifiers nobody listed', () => {
  const r = deidentify(
    'Mail jo@mail.example.com, see https://example.org/a?b=1. or www.example.net, @jo_s on social, a@b.co. ' +
      'Phones (555) 123-4567, 555-123-4567 and +44 20 7946 0958 but not +44 20 1. SSN 123-45-6789, ID AB123456 and 1234567, not $50000 or 2015-2019. ' +
      'Lives at 221 Baker Street, Apt 2B. Met Dr. Jane Smith and Prof Lee; 45 years old, aged 30, Age 7.',
  );
  assert.equal(
    r.text,
    'Mail [EMAIL], see [URL]. or [URL], [HANDLE] on social, [EMAIL]. ' +
      'Phones [PHONE], [PHONE] and [PHONE] but not +44 20 1. SSN [ID], ID [ID] and [ID], not $50000 or 2015-2019. ' +
      'Lives at [ADDRESS]. Met [NAME] and [NAME]; [AGE], [AGE], [AGE].',
  );
  assert.deepEqual(r.removed, { email: 2, url: 2, handle: 1, phone: 3, id: 3, address: 1, name: 2, age: 3 });
  assert.equal(deidentify('the call is 555 0100').text, 'the call is 555 0100', 'seven digits alone are not a phone');
  assert.equal(deidentify('Dr Who').text, '[NAME]');
  assert.deepEqual(defaultRules.map((r) => r.category), ['url', 'email', 'handle', 'phone', 'phone', 'id', 'id', 'address', 'name', 'age']);
});

test('rules: custom rules, a veto, empty matches, and a pattern that is not global is refused', () => {
  const rules = [{ category: 'demographic', pattern: /\bveteran\b/gi, accept: (m: string) => m !== 'Veteran' }, { category: 'empty', pattern: /x*/g }];
  assert.equal(deidentify('a veteran and a VETERAN, Veteran', { rules }).text, 'a [DEMOGRAPHIC] and a [DEMOGRAPHIC], Veteran');
  assert.throws(() => deidentify('a', { rules: [{ category: 'bad', pattern: /a/ }] }), (e: Error) => e instanceof TypeError && /bad rule's pattern must be global/.test(e.message));
});

test('overlapping removals become one, counted once, under the first and longest', () => {
  const r = deidentify('Dr. Maria Lopez and maria lopez@example.com.', { known: { name: ['Maria Lopez'] } });
  assert.equal(r.text, '[NAME] and [NAME].', 'the name runs into the email that follows it');
  assert.deepEqual(r.removed, { name: 2 });
  const s = deidentify('Write to jo.lopez@example.com', { known: { name: ['Lopez'] } });
  assert.equal(s.text, 'Write to [EMAIL]');
  assert.deepEqual(s.removed, { email: 1 });
  const t = deidentify('ab cd ef', { known: { x: ['ab cd'], y: ['cd ef'] }, rules: [] });
  assert.equal(t.text, '[X]');
  assert.deepEqual(t.removed, { x: 1 });
  const u = deidentify('ab cd', { known: { x: ['cd'], y: ['ab cd'] }, rules: [] });
  assert.deepEqual([u.text, u.removed], ['[Y]', { y: 1 }]);
  const v = deidentify('abcd', { known: {}, rules: [{ category: 'p', pattern: /ab/g }, { category: 'q', pattern: /b/g }, { category: 'r', pattern: /cd/g }] });
  assert.deepEqual([v.text, v.removed], ['[P][R]', { p: 1, r: 1 }], 'touching is not overlapping');
});

test('the removed map holds counts only, never the values', () => {
  const known = { name: ['Maria Lopez'], email: ['ml@example.edu'] };
  const r = deidentify('Maria Lopez (ml@example.edu) wrote this. Maria agreed.', { known });
  assert.deepEqual(r.removed, { name: 2, email: 1 });
  const logged = JSON.stringify({ removed: r.removed, leak: r.leak, passages: r.passages });
  for (const v of ['maria', 'lopez', 'ml@']) assert.ok(!logged.toLowerCase().includes(v));
  assert.equal(deidentify('nothing here', { known }).leak.ok, true);
  assert.deepEqual(deidentify('nothing here').removed, {});
});

test('passages: numbered paragraphs, whitespace collapsed, long ones split at sentence ends', () => {
  assert.deepEqual(passages('One.\n\nTwo\nlines.\n \n\n\nThree.\r\n\r\nFour'), [
    { n: 1, text: 'One.' },
    { n: 2, text: 'Two lines.' },
    { n: 3, text: 'Three.' },
    { n: 4, text: 'Four' },
  ]);
  assert.deepEqual(passages('Aaa bbb. Ccc ddd! Eee fff? "Ggg." Hhh (iii.) Jjj', 18), [
    { n: 1, text: 'Aaa bbb. Ccc ddd!' },
    { n: 2, text: 'Eee fff? "Ggg."' },
    { n: 3, text: 'Hhh (iii.) Jjj' },
  ]);
  assert.deepEqual(passages('Aaa. Bbb.', 9), [{ n: 1, text: 'Aaa. Bbb.' }], 'exactly the limit fits');
  assert.deepEqual(passages('Aaa. Bbb.', 8), [{ n: 1, text: 'Aaa.' }, { n: 2, text: 'Bbb.' }]);
  assert.deepEqual(passages('A sentence far longer than the limit stays whole. B.', 10), [{ n: 1, text: 'A sentence far longer than the limit stays whole.' }, { n: 2, text: 'B.' }]);
  assert.deepEqual(passages('e.g. this'), [{ n: 1, text: 'e.g. this' }]);
  assert.deepEqual(passages(' \n\n '), []);
  const long = Array.from({ length: 200 }, (_, i) => `Sentence ${i}.`).join(' ');
  const r = deidentify(long);
  assert.ok(r.passages.length > 1 && r.passages.every((p) => p.text.length <= 800));
  assert.equal(deidentify(long, { maxPassage: 5000 }).passages.length, 1);
});

test('the leak check finds every kind of survivor and says where, never what', () => {
  const known = { name: ['Maria Elena Lopez', 'Will Smith'], phone: ['555-012-3456'], id: ['A00987654'], email: ['mlopez@example.edu'] };
  assert.deepEqual(leakCheck('all clean, will do, smithy', known), { ok: true, leaks: [] });
  const r = leakCheck('Hi MARIA, ma ria, Will; 1-555-012-3456 x00987654; M.E.L. and M. L. and MEL and M. E [NAME], [NAME], E. MLOPEZ', known);
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.leaks.map((l) => `${l.category}:${l.check}`),
    ['name:value', 'name:value', 'name:value', 'phone:digits', 'phone:digits', 'phone:value', 'id:digits', 'name:initials', 'name:initials', 'name:initials', 'name:initials', 'name:initials', 'email:value'],
  );
  assert.deepEqual(r.leaks.slice(0, 4).map((l) => l.at), [3, 10, 18, 24]);
  assert.equal(r.leaks.find((l) => l.check === 'initials')!.at, 50);
  assert.deepEqual(leakCheck('ma    ria and ma\nria and m.e.l and M.E and Q. [NAME] and [NAME], Q. and [NAME] E and m. [NAME]', known), { ok: true, leaks: [] });
  assert.deepEqual(leakCheck('M.E.L', known).leaks.length, 1, 'the last dot may be missing');
  assert.deepEqual(leakCheck('M.\nE.\nL.', known).leaks.length, 1, 'a line break is whitespace between initials');
  assert.deepEqual(leakCheck('M.  E.  L.', known).leaks.length, 0);
  assert.deepEqual(leakCheck('MEl', known).leaks.length, 0);
  assert.deepEqual(leakCheck('M E L', known).leaks.length, 0);
  assert.deepEqual(leakCheck('M.E.', known).leaks.length, 0);
  assert.deepEqual(leakCheck('M.L.', known).leaks.length, 1, 'first and last');
  assert.deepEqual(leakCheck('W.S. Will.', { name: ['Will Smith'] }).leaks.map((l) => l.check), ['initials', 'value']);
  assert.deepEqual(leakCheck('ab', { x: ['abc'] }).leaks.length, 0);
});

test('the result proves itself: everything removed leaves a clean leak check', () => {
  const known = {
    name: ['María Elena López-García'],
    email: ['mlopez@example.edu'],
    phone: ['(555) 012-3456'],
    id: ['A00987654'],
    employer: ['Acme Widgets, Inc.'],
    address: ['12 Elm Street, Springfield'],
    url: ['https://www.linkedin.com/in/mlopez/'],
  };
  const essay = [
    'My name is MARIA ELENA LOPEZ GARCIA (M.E.L.G.), but friends call me Maria. Lopez’s book; López-García wrote it.',
    'Email mlopez@example.edu or m lopez. Call +1 555 012 3456 or 555.012.3456. Student ID A00987654 / 00987654.',
    'I worked at Acme Widgets for 5 years at 12 Elm St. Springfield. M. Lopez met Dr. Jane Smith; I am 45 years old.',
    'See linkedin.com/in/mlopez and https://example.org/x. I learned budgeting from 2015-2019 and saved $50000.',
  ].join('\n\n');
  const r = deidentify(essay, { known });
  assert.equal(r.leak.ok, true, JSON.stringify(r.leak));
  assert.equal(r.passages.length, 4);
  assert.match(r.text, /I learned budgeting from 2015-2019 and saved \$50000\./);
  assert.match(r.passages[2]!.text, /^I worked at \[EMPLOYER\] for 5 years at \[ADDRESS\] \[ADDRESS\]\. \[NAME\] met \[NAME\]; I am \[AGE\]\.$/);
  assert.deepEqual(deidentify(essay, { known }), r, 'deterministic');
  assert.equal(leakCheck(essay, known).ok, false);
  const kept = deidentify('Maria wrote', { known: { name: ['Maria'] }, rules: [{ category: 'x', pattern: /zzz/g }] });
  assert.equal(kept.text, '[NAME] wrote');
});

test('phone rules: with and without the country code and separators, and international numbers', () => {
  const d = (s: string) => deidentify(s).text;
  assert.equal(d('call 1 555 123 4567, +1-555-123-4567 or 1.555.123.4567'), 'call [PHONE], [PHONE] or [PHONE]');
  assert.equal(d('call 15551234567 or 5551234567 or (555)123-4567 or 555 1234567 or 555123 4567'), 'call [PHONE] or [PHONE] or [PHONE] or [PHONE] or [PHONE]');
  assert.equal(d('dial +44 11 22 33 44 55 or +4420794600958 or +44 12 34 56'), 'dial [PHONE] or [PHONE] or [PHONE]');
  assert.equal(d('not +44 12 34 5'), 'not +44 12 34 5', 'seven digits are too few for an international number');
});

test('the default rules: every street type, URL schemes, titles and ages written different ways', () => {
  const streets = ['Street', 'St', 'Avenue', 'Ave', 'Road', 'Rd', 'Boulevard', 'Blvd', 'Lane', 'Ln', 'Drive', 'Dr', 'Court', 'Ct', 'Place', 'Pl', 'Circle', 'Cir', 'Highway', 'Hwy', 'Parkway', 'Pkwy', 'Terrace', 'Ter', 'Way'];
  const text = streets.map((s, i) => `${i + 1} Elm ${s}, then`).join(' ');
  assert.equal(deidentify(text).text, streets.map(() => '[ADDRESS], then').join(' '));
  assert.equal(deidentify('see http://example.org/a and HTTPS://x.org').text, 'see [URL] and [URL]');
  assert.equal(deidentify('Dr.  Smith and Dr Jane  Smith').text, '[NAME] and [NAME]');
  assert.equal(deidentify('45years old, 1 year old, 5 yr old, 6-yrs-old, aged  30').text, '[AGE], [AGE], [AGE], [AGE], [AGE]');
});

test('variants are only made for the categories they belong to', () => {
  assert.equal(clean('Al went', { name: ['Al'] }), '[NAME] went');
  assert.equal(clean('a rose', { flower: ['Rose'] }), 'a [FLOWER]', 'only names have the capital rule');
  assert.equal(clean('was here', { name: undefined }), 'was here');
  assert.equal(clean('jo wrote to jo@ex.org', { contact: ['jo@ex.org'] }), 'jo wrote to [CONTACT]');
  assert.equal(clean('call x5550123y', { phone: ['555-0123'] }), 'call [PHONE]');
  assert.equal(clean('x1234y', { phone: ['12-34'] }), 'x1234y');
  assert.equal(clean('code 912345', { address: ['12345 Elm'] }), 'code 912345');
  assert.equal(clean('x12345', { id: ['12345'] }), '[ID]');
  assert.equal(clean('Blue sky, Blue Group', { team: ['Blue Group'] }), 'Blue sky, [TEAM]');
  assert.equal(clean('Blue Inc', { team: ['Blue'] }), '[TEAM] Inc');
  assert.equal(clean('ab.org', { site: ['http://ab.org'] }), 'ab.org');
  assert.equal(clean('example.org/r?u=z.com', { url: ['example.org/r?u=https://z.com'] }), 'example.org/r?u=z.com');
  assert.equal(clean('see https://example.org/x', { url: ['https://example.org/www.x'] }), 'see https://example.org/x');
  assert.equal(clean('Red and Blue; Red, Blue', { team: ['Red, Blue'] }), 'Red and Blue; [TEAM]');
  assert.equal(clean('at 12 Elm St', { address: ['12 elm street'] }), 'at [ADDRESS]');
  assert.equal(clean('at 12 Elm Street', { address: ['12 Elm St.'] }), 'at [ADDRESS]');
  assert.equal(clean('Đorđe', { name: ['Dorde'] }), '[NAME]');
});

test('initials only for names of two or more words, and only beside a name', () => {
  assert.equal(clean('S.W.H. wrote', {}), 'S.W.H. wrote');
  assert.equal(clean('M. Curie and M wrote', { name: ['Maria'] }), 'M. Curie and M wrote');
  assert.equal(clean('M. Acme', { name: ['Maria Lopez'], employer: ['Acme'] }), 'M. [EMPLOYER]');
  assert.equal(clean('M.  Lopez and Lopez M. and Lopez,  M.', { name: ['Maria Lopez'] }), '[NAME] and [NAME] and [NAME]');
  const t = deidentify('ab cd', { known: { x: ['ab'], y: ['ab cd'] }, rules: [] });
  assert.deepEqual([t.text, t.removed], ['[Y]', { y: 1 }], 'of two starting together, the longer');
  assert.deepEqual(passages('Two  spaces'), [{ n: 1, text: 'Two spaces' }]);
});

test('the leak check: gaps of three, dots between initials, two-letter initials and spaces beside [NAME]', () => {
  const known = { name: ['Maria Elena Lopez'] };
  assert.equal(leakCheck('ma - ria', known).leaks.length, 1);
  assert.equal(leakCheck('M,.E,.L', known).leaks.length, 0);
  assert.equal(leakCheck('ML', { name: ['Maria Lopez'] }).leaks.length, 0);
  assert.equal(leakCheck('M.  [NAME]', known).leaks.length, 1);
  assert.equal(leakCheck('[NAME] M.', known).leaks.length, 1);
  assert.equal(leakCheck('[NAME],  M.', known).leaks.length, 1);
});
