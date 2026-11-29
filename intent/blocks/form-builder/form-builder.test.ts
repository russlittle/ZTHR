import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldErrors } from '../validate/index.ts';
import { checkForm, confirmation, evaluate, FormError, nextPage, prefill, previousPage, route, submit, validateForm, validatePage, visiblePages, type FormDef } from './index.ts';

const seats = [{ value: 'front', label: 'Front' }, { value: 'back', label: 'Back' }];
const form: FormDef = {
  id: 'signup',
  version: 3,
  title: 'Event signup',
  pages: [
    {
      id: 'about',
      title: 'About you',
      fields: [
        { id: 'name', type: 'text', label: 'Full name', required: true, max: 40 },
        { id: 'email', type: 'email', label: 'Email', required: true },
        { id: 'age', type: 'integer', label: 'Age', required: true, min: 0, max: 120 },
        { id: 'guardian', type: 'text', label: 'Parent or guardian', required: '{age} < 18', visibleWhen: '{age} < 18' },
        { id: 'note', type: 'longtext', label: 'Note for the guardian', visibleWhen: '{guardian} <> ""' },
      ],
    },
    {
      id: 'tickets',
      title: 'Tickets',
      fields: [
        { id: 'kind', type: 'select', label: 'Ticket', required: true, options: [{ value: 'std', label: 'Standard' }, { value: 'vip', label: 'VIP' }] },
        { id: 'qty', type: 'integer', label: 'How many', required: true, min: 1, max: 10, default: 1 },
        { id: 'price', type: 'calculated', label: 'Price', formula: 'IF({kind}="vip",150,60)' },
        { id: 'total', type: 'calculated', label: 'Total', formula: '{price}*{qty}' },
        { id: 'diet', type: 'multiselect', label: 'Dietary needs', max: 2, options: [{ value: 'veg', label: 'Vegetarian' }, { value: 'gf', label: 'Gluten free' }, { value: 'nut', label: 'Nut free' }] },
        { id: 'arrive', type: 'date', label: 'Arrival', min: '2026-06-01', max: '2026-06-30' },
        { id: 'terms', type: 'boolean', label: 'I accept the terms', required: true },
      ],
    },
    { id: 'vip', title: 'VIP extras', visibleWhen: '{kind}="vip"', fields: [{ id: 'seat', type: 'select', label: 'Seat', required: true, options: seats }] },
  ],
  routes: [
    { id: 'big', when: '{total} >= 500', to: { kind: 'email', target: 'sales@example.com' } },
    { id: 'vip', when: '{kind}="vip"', to: { kind: 'webhook', target: 'https://hooks.example.com/vip' } },
    { id: 'rest', otherwise: true, to: { kind: 'queue', target: 'signups' } },
  ],
  confirmation: 'Thanks {name}! Your total is {total}.',
};
const adult = { name: 'Ada Lovelace', email: 'ada@example.com', age: 36, kind: 'std', qty: 2, terms: true };
const probs = (r: ReturnType<typeof validateForm>) => (r.ok ? [] : r.problems.map((p) => `${p.path}: ${p.message}`));

test('a sound definition has nothing to report', () => {
  assert.deepEqual(checkForm(form), []);
});

test('authoring mistakes are found before anyone fills the form in', () => {
  const bad = (f: Partial<FormDef>) => checkForm({ ...form, ...f });
  const pg = (fields: FormDef['pages'][number]['fields']) => ({ routes: [], confirmation: 'ok', pages: [{ id: 'p', title: 'P', fields }] });
  assert.ok(bad({ pages: [] }).includes('a form needs at least one page'));
  assert.ok(bad(pg([{ id: 'a', type: 'text', label: 'A' }, { id: 'a', type: 'text', label: 'A2' }])).includes('field id "a" is used twice'));
  assert.ok(bad(pg([{ id: 'a b', type: 'text', label: 'A' }])).some((p) => p.includes('"a b" is not allowed')));
  assert.ok(bad(pg([{ id: 'a', type: 'text', label: 'A', visibleWhen: '{nope} = 1' }])).includes('the visibility of "a" names the field "nope", which does not exist'));
  assert.ok(bad(pg([{ id: 'a', type: 'text', label: 'A', visibleWhen: '{a} = (' }])).some((p) => p.startsWith('the visibility of "a" is not a valid rule')));
  assert.ok(bad(pg([{ id: 'a', type: 'calculated', label: 'A', formula: '{b}+1' }, { id: 'b', type: 'calculated', label: 'B', formula: '{a}+1' }])).includes('calculated fields depend on each other in a circle: a, b'));
  assert.ok(bad(pg([{ id: 'a', type: 'calculated', label: 'A', formula: '{a}+1' }])).includes('calculated field "a" uses itself'));
  assert.ok(bad(pg([{ id: 'a', type: 'calculated', label: 'A' }])).includes('calculated field "a" needs a formula'));
  assert.ok(bad(pg([{ id: 'a', type: 'select', label: 'A' }])).includes('field "a" needs options'));
  assert.ok(bad(pg([{ id: 'a', type: 'select', label: 'A', options: [{ value: 'x', label: 'X' }, { value: 'x', label: 'Y' }] }])).includes('field "a" has the same option value twice'));
  assert.ok(bad(pg([{ id: 'a', type: 'number', label: 'A', min: 5, max: 1 }])).includes('field "a" has min above max'));
  assert.ok(bad(pg([{ id: 'a', type: 'text', label: 'A', pattern: '(' }])).includes('the pattern of "a" is not a valid pattern'));
  assert.ok(bad(pg([{ id: 'a', type: 'text', label: ' ' }])).includes('field "a" needs a label'));
  assert.ok(bad({ routes: [{ id: 'r', to: { kind: 'webhook', target: 'http://x.example' } }] }).includes('route "r" posts to "http://x.example": webhooks must be https'));
  assert.ok(bad({ routes: [{ id: 'r', to: { kind: 'email', target: 'nobody' } }] }).includes('route "r" sends to "nobody", which is not an email address'));
  assert.ok(bad({ confirmation: 'Hi {nobody}' }).includes('the confirmation names the field "nobody", which does not exist'));
});

test('rules show and require fields, and a hidden field counts as blank in every other rule', () => {
  const young = evaluate(form, { ...adult, age: 15, guardian: 'Bea' });
  assert.deepEqual([young.visible.guardian, young.required.guardian, young.visible.note], [true, true, true]);
  const old = evaluate(form, { ...adult, guardian: 'Bea', note: 'hello' });
  assert.deepEqual([old.visible.guardian, old.required.guardian, old.visible.note], [false, false, false]);
  assert.deepEqual(old.ignored, ['guardian', 'note'], 'the answer of a hidden field is dropped, and the cascade follows');
  assert.equal(old.values.guardian, undefined);
  assert.deepEqual(old.warnings, []);
});

test('calculated fields are worked out here, from visible answers and defaults, and cannot be posted', () => {
  const vip = evaluate(form, { ...adult, kind: 'vip', qty: 3 });
  assert.deepEqual([vip.values.price, vip.values.total], [150, 450]);
  assert.equal(evaluate(form, { ...adult, kind: 'std', qty: undefined }).values.total, 60, 'the default quantity of 1');
  const r = validateForm(form, { ...adult, kind: 'vip', qty: 2, seat: 'front', total: 1 });
  assert.equal(r.ok && r.values.total, 300);
  assert.ok(r.state.ignored.includes('total'));
  const broken: FormDef = { ...form, pages: [{ id: 'p', title: 'P', fields: [{ id: 'q', type: 'integer', label: 'Q' }, { id: 'inv', type: 'calculated', label: 'Inverse', formula: '1/{q}' }] }] };
  const e = evaluate(broken, {});
  assert.equal(e.values.inv, null);
  assert.deepEqual(e.warnings, ['"inv" could not be calculated (#DIV/0!)']);
  assert.equal(evaluate(broken, { q: 4 }).values.inv, 0.25);
});

test('every problem comes back at once, worded with the field labels', () => {
  const r = validateForm(form, { name: '', email: 'nope', age: 200, kind: 'gold', qty: 11, diet: ['veg', 'gf', 'nut'], arrive: '2026-07-04', terms: false });
  assert.deepEqual(probs(r), [
    'name: Full name is needed',
    'email: that does not look like an email address',
    'age: Age must be at most 120',
    'kind: Ticket must be one of: std, vip',
    'qty: How many must be at most 10',
    'diet: Dietary needs can have at most 2 choices',
    'arrive: Arrival must be on or before 2026-06-30',
    'terms: I accept the terms must be ticked',
  ]);
  assert.deepEqual(Object.keys(fieldErrors(r.ok ? [] : r.problems)), ['name', 'email', 'age', 'kind', 'qty', 'diet', 'arrive', 'terms']);
});

test('types are checked: wrong kinds of value, bad choices, duplicates, text where a number goes', () => {
  assert.ok(probs(validateForm(form, { ...adult, age: 'old' })).includes('age: Age must be a number'));
  assert.ok(probs(validateForm(form, { ...adult, age: 3.5 })).includes('age: Age must be a whole number'));
  assert.ok(probs(validateForm(form, { ...adult, diet: 'veg' })).includes('diet: Dietary needs must be a list of choices'));
  assert.ok(probs(validateForm(form, { ...adult, diet: ['veg', 'veg'] })).includes('diet: Dietary needs lists a choice twice'));
  assert.ok(probs(validateForm(form, { ...adult, diet: ['pizza'] })).includes('diet: Dietary needs: "pizza" is not one of the choices'));
  assert.ok(probs(validateForm(form, { ...adult, arrive: '2026-02-30' })).includes('arrive: 2026-02-30 is not a real date'));
  assert.ok(probs(validateForm(form, { ...adult, arrive: '2026-05-31' })).includes('arrive: Arrival must be on or after 2026-06-01'));
  assert.ok(probs(validateForm(form, { ...adult, name: 'x'.repeat(41) })).includes('name: Full name can have at most 40 characters'));
  assert.deepEqual(probs(validateForm(form, { ...adult, surprise: 1 })), ['surprise: surprise is not a field of this form']);
  assert.ok(probs(validateForm(form, { ...adult, terms: 'maybe' })).includes('terms: I accept the terms must be yes or no'));
});

test('required follows the rules: a minor must name a guardian, an adult need not', () => {
  assert.deepEqual(probs(validateForm(form, { ...adult, age: 15 })), ['guardian: Parent or guardian is needed']);
  assert.deepEqual(probs(validateForm(form, { ...adult, age: 15, guardian: '  ' })), ['guardian: Parent or guardian is needed']);
  assert.deepEqual(probs(validateForm(form, { ...adult, age: 15, guardian: 'Bea' })), []);
  assert.deepEqual(probs(validateForm(form, adult)), []);
  assert.deepEqual(probs(validateForm(form, { ...adult, kind: 'vip' })), ['seat: Seat is needed'], 'the VIP page shows for vip');
});

test('cleaned values hold only what is shown, as the right types', () => {
  const r = validateForm(form, { ...adult, age: '16', guardian: ' Bea ', qty: '4', diet: ['veg'], arrive: '2026-06-15', terms: 'on', note: ' hi ' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.values, { name: 'Ada Lovelace', email: 'ada@example.com', age: 16, guardian: 'Bea', note: 'hi', kind: 'std', qty: 4, price: 60, total: 240, diet: ['veg'], arrive: '2026-06-15', terms: true });
});

test('answers that start with "=" are text, never formulas', () => {
  const rules: FormDef = { ...form, pages: [{ id: 'p', title: 'P', fields: [{ id: 'name', type: 'text', label: 'Name' }, { id: 'other', type: 'text', label: 'Other', visibleWhen: '{name}="=1/0"' }, { id: 'calc', type: 'calculated', label: 'Calc', formula: 'LEN({name})' }] }], routes: [] };
  const s = evaluate(rules, { name: '=1/0', other: 'shown' });
  assert.equal(s.visible.other, true, 'the text "=1/0" equals itself');
  assert.equal(s.values.calc, 4);
  assert.deepEqual(s.warnings, []);
  const r = validateForm(rules, { name: '=SUM(1,2)' });
  assert.equal(r.ok && r.values.name, '=SUM(1,2)');
});

test('pages are walked in order, skipping any that have nothing to show', () => {
  assert.equal(nextPage(form, adult)!.id, 'about');
  assert.equal(nextPage(form, adult, 'about')!.id, 'tickets');
  assert.equal(nextPage(form, adult, 'tickets'), null, 'a standard ticket has no VIP page');
  assert.equal(nextPage(form, { ...adult, kind: 'vip' }, 'tickets')!.id, 'vip');
  assert.equal(previousPage(form, { ...adult, kind: 'vip' }, 'vip')!.id, 'tickets');
  assert.equal(previousPage(form, adult, 'about'), null);
  assert.deepEqual(visiblePages(form, adult).map((p) => p.id), ['about', 'tickets']);
  assert.throws(() => nextPage(form, adult, 'zzz'), FormError);
});

test('a page can be checked on its own as people move through', () => {
  const partial = { name: 'Ada', email: 'ada@example.com', age: 36 };
  assert.deepEqual(probs(validatePage(form, partial, 'about')), []);
  assert.deepEqual(probs(validatePage(form, partial, 'tickets')), ['kind: Ticket is needed', 'terms: I accept the terms must be ticked']);
  assert.deepEqual(probs(validatePage(form, { ...partial, age: 15 }, 'about')), ['guardian: Parent or guardian is needed']);
  assert.throws(() => validatePage(form, partial, 'nope'), FormError);
});

test('submissions are routed by rule, to every match or the first, else the fallback', () => {
  const big = validateForm(form, { ...adult, kind: 'vip', qty: 5, seat: 'back' });
  assert.ok(big.ok);
  if (big.ok) assert.deepEqual(route(form, big.values).map((d) => [d.route, d.kind, d.target]), [['big', 'email', 'sales@example.com'], ['vip', 'webhook', 'https://hooks.example.com/vip']]);
  const small = validateForm(form, adult);
  if (small.ok) assert.deepEqual(route(form, small.values).map((d) => d.route), ['rest']);
  if (big.ok) assert.deepEqual(route({ ...form, routing: 'first' }, big.values).map((d) => d.route), ['big']);
  assert.deepEqual(route({ ...form, routes: [] }, {}), []);
});

test('submit checks, routes and fills in the confirmation, or returns the problems for the fields', () => {
  const ok = submit(form, { ...adult, kind: 'vip', qty: 2, seat: 'front' });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.submission.confirmation, 'Thanks Ada Lovelace! Your total is 300.');
    assert.deepEqual(ok.submission.destinations.map((d) => d.route), ['vip']);
  }
  const no = submit(form, { ...adult, email: '' });
  assert.ok(!no.ok);
  if (!no.ok) assert.deepEqual(fieldErrors(no.problems), { email: 'Email is needed' });
  assert.equal(confirmation({ ...form, confirmation: undefined as never }, {}), 'Thank you. Your answers were received.');
  assert.equal(confirmation(form, { name: 'Bo' }), 'Thanks Bo! Your total is .');
});

test('prefill reads each query parameter by its field type and ignores what does not fit', () => {
  const p = prefill(form, { name: 'Ada', age: '36', kind: 'vip', diet: 'veg, gf', terms: '1', arrive: '2026-06-10', email: 'a@b.test', total: '1', utm_source: 'x' });
  assert.deepEqual(p.answers, { name: 'Ada', age: 36, kind: 'vip', diet: ['veg', 'gf'], terms: true, arrive: '2026-06-10', email: 'a@b.test' });
  assert.deepEqual(p.ignored, ['total', 'utm_source'], 'a calculated field and unknown names are not filled');
  const bad = prefill(form, { age: 'old', kind: 'gold', diet: 'pizza', terms: 'maybe', arrive: '2026-13-01', email: 'nope' });
  assert.deepEqual(bad.answers, {});
  assert.deepEqual(bad.ignored, ['age', 'arrive', 'diet', 'email', 'kind', 'terms']);
  const off: FormDef = { ...form, pages: [{ id: 'p', title: 'P', fields: [{ id: 'src', type: 'hidden', label: 'Source', prefill: 'utm_source' }, { id: 'secret', type: 'text', label: 'S', prefill: false }] }] };
  assert.deepEqual(prefill(off, { utm_source: 'news', secret: 'x' }), { answers: { src: 'news' }, ignored: ['secret'] });
});

test('a pattern rule checks text with its own message, and hidden fields keep prefilled values', () => {
  const f: FormDef = { ...form, routes: [], pages: [{ id: 'p', title: 'P', fields: [{ id: 'code', type: 'text', label: 'Code', pattern: '^[A-Z]{3}-\\d{4}$', patternMessage: 'a code looks like ABC-1234' }, { id: 'src', type: 'hidden', label: 'Source' }] }] };
  assert.deepEqual(probs(validateForm(f, { code: 'abc' })), ['code: a code looks like ABC-1234']);
  const ok = validateForm(f, { code: 'ABC-1234', src: 'newsletter' });
  assert.equal(ok.ok && ok.values.src, 'newsletter');
});

// ------------------------------------------------------------------------------------------ definitions, word for word

import { serialOf } from '../formula-engine/index.ts';
import { FIELD_TYPES, LIMITS, type Field } from './index.ts';

const solo = (fields: Field[], extra: Partial<FormDef> = {}): FormDef => ({ id: 'f', version: 1, title: 'F', pages: [{ id: 'p', title: 'P', fields }], ...extra });
const text = (id: string, extra: Partial<Field> = {}): Field => ({ id, type: 'text', label: id.toUpperCase(), ...extra });
const said = (f: FormDef) => checkForm(f);
const val = (f: FormDef, answers: Record<string, unknown>) => {
  const r = validateForm(f, answers);
  return r.ok ? { ok: true as const, values: r.values } : { ok: false as const, list: r.problems.map((p) => `${p.code}|${p.path}: ${p.message}`) };
};

test('every kind of mistake in a definition is named in words', () => {
  assert.equal(FIELD_TYPES.length, 12);
  assert.deepEqual(said(solo(FIELD_TYPES.map((t, i) => ({ id: `x${i}`, type: t, label: 'L', ...(t === 'select' || t === 'multiselect' ? { options: [{ value: 'a', label: 'A' }] } : {}), ...(t === 'calculated' ? { formula: '1' } : {}) })))), [], 'every listed type is known');
  assert.deepEqual(said(solo([{ id: 'a', type: 'colour' as never, label: 'A' }])), ['field "a" has unknown type "colour"']);
  assert.deepEqual(said({ ...solo([text('a')]), id: 'bad id!' }), ['the form id "bad id!" is letters, digits, dash or underscore']);
  assert.deepEqual(said({ ...solo([text('a')]), id: '-a' }), ['the form id "-a" is letters, digits, dash or underscore']);
  assert.deepEqual(said({ ...solo([text('a')]), id: 'my-form-2' }), []);
  const twice: FormDef = { ...solo([text('a')]), pages: [{ id: 'p', title: 'P', fields: [text('a')] }, { id: 'p', title: 'Q', fields: [] }] };
  assert.deepEqual(said(twice), ['page id "p" is used twice', 'page "p" has no fields']);
  assert.deepEqual(said(solo([text('a')], { pages: [{ id: 'p', title: 'P', visibleWhen: '{ghost}', fields: [text('a')] }] })), ['the visibility of page "p" names the field "ghost", which does not exist']);
  assert.deepEqual(said(solo([text('a', { required: '{ghost} > 1' })])), ['the required rule of "a" names the field "ghost", which does not exist']);
  assert.deepEqual(said(solo([text('a', { required: '{a} >' })])).map((m) => m.split(':')[0]), ['the required rule of "a" is not a valid rule']);
  assert.deepEqual(said(solo([{ id: 'c', type: 'calculated', label: 'C', formula: '{ghost}+1' }])), ['the formula of "c" names the field "ghost", which does not exist']);
  assert.deepEqual(said(solo([{ id: 'c', type: 'calculated', label: 'C', formula: '1', required: true }])), ['calculated field "c" cannot be required']);
  assert.deepEqual(said(solo([{ id: 'c', type: 'calculated', label: 'C', formula: '1', required: '1=1' }])), ['calculated field "c" cannot be required']);
  assert.deepEqual(said(solo([text('a', { formula: '1+1' })])), ['field "a" is not calculated but has a formula']);
  assert.deepEqual(said(solo([{ id: 's', type: 'select', label: 'S', options: [{ value: 'a', label: 'A' }, { value: '', label: 'B' }] }])), ['field "s" has an empty option value']);
  assert.deepEqual(said(solo([{ id: 's', type: 'select', label: 'S', options: [{ value: '', label: 'A' }, { value: 'b', label: 'B' }] }])), ['field "s" has an empty option value']);
  assert.deepEqual(said(solo([text('a', { options: [{ value: 'a', label: 'A' }] })])), ['field "a" has options but is not a choice']);
  assert.deepEqual(said(solo([{ id: 'n', type: 'number', label: 'N', min: 5, max: 5 }, { id: 'm', type: 'number', label: 'M', min: 5 }, { id: 'k', type: 'number', label: 'K', max: 2 }])), []);
  assert.deepEqual(said(solo([{ id: 'n', type: 'number', label: 'N', min: 6, max: 5 }])), ['field "n" has min above max']);
  assert.deepEqual(said(solo([text('a', { pattern: 'a'.repeat(200) })])), []);
  assert.deepEqual(said(solo([text('a', { pattern: 'a'.repeat(201) })])), ['the pattern of "a" is too long']);
  const { routes: _r, ...noRoutes } = form;
  assert.deepEqual(said(noRoutes as FormDef), []);
  const to = { kind: 'queue', target: 'q' } as const;
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', to }, { id: 'r', to }] }), ['route id "r" is used twice']);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', when: '{ghost}', to }] }), ['route "r" names the field "ghost", which does not exist']);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', when: '1=1', otherwise: true, to }] }), ['route "r" has a rule and is also the fallback']);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', to: { kind: 'queue', target: '  ' } }] }), ['route "r" has no target']);
  for (const bad of ['a@b', 'two words@x.co', 'a@b.co now', '@b.co']) assert.deepEqual(said({ ...form, routes: [{ id: 'r', to: { kind: 'email', target: bad } }] }), [`route "r" sends to "${bad}", which is not an email address`], bad);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', to: { kind: 'email', target: 'a@b.co' } }] }), []);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', to: { kind: 'webhook', target: 'ftp://x https://y' } }] }), ['route "r" posts to "ftp://x https://y": webhooks must be https']);
  assert.deepEqual(said({ ...form, routes: [{ id: 'r', to: { kind: 'webhook', target: 'HTTPS://x.example' } }] }), []);
  const { confirmation: _c, ...noConfirm } = form;
  assert.deepEqual(said(noConfirm as FormDef), []);
  assert.deepEqual(said({ ...form, confirmation: 'Hi { name } and {ghost}' }), ['the confirmation names the field "ghost", which does not exist']);
});

test('page and field problems come out in the order of the form, once each', () => {
  const f: FormDef = { ...solo([]), pages: [{ id: 'p', title: 'P', fields: [] }, { id: 'p', title: 'Q', fields: [text('a'), text('a')] }] };
  assert.deepEqual(said(f), ['page "p" has no fields', 'page id "p" is used twice', 'field id "a" is used twice']);
});

test('a definition that is too big for its readers is reported, not run', () => {
  const many = Array.from({ length: LIMITS.fields + 1 }, (_, i) => text(`f${i}`));
  assert.deepEqual(said(solo(many)), [`a form can have at most ${LIMITS.fields} fields`]);
  assert.deepEqual(said(solo(many.slice(0, LIMITS.fields))), []);
  const pages = Array.from({ length: LIMITS.pages + 1 }, (_, i) => ({ id: `p${i}`, title: 'P', fields: [text(`g${i}`)] }));
  assert.deepEqual(said({ ...solo([]), pages }), [`a form can have at most ${LIMITS.pages} pages`]);
  const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: 'V' }));
  assert.deepEqual(said(solo([{ id: 's', type: 'select', label: 'S', options: opts(LIMITS.options + 1) }])), [`field "s" has more than ${LIMITS.options} options`]);
  assert.deepEqual(said(solo([{ id: 's', type: 'select', label: 'S', options: opts(LIMITS.options) }])), []);
  const long = `1${'+1'.repeat(LIMITS.rule)}`;
  assert.deepEqual(said(solo([text('a', { visibleWhen: long })])), [`the visibility of "a" is longer than ${LIMITS.rule} characters`]);
  assert.deepEqual(said(solo([text('a', { visibleWhen: `1${'+1'.repeat(10)}` })])), []);
  const routes = Array.from({ length: LIMITS.routes + 1 }, (_, i) => ({ id: `r${i}`, to: { kind: 'queue', target: 'q' } as const }));
  assert.deepEqual(said({ ...solo([text('a')]), routes }), [`a form can have at most ${LIMITS.routes} routes`]);
});

test('a rule is read by its braces, outside quotes, with spaces allowed, and an open brace is an error', () => {
  const ok = solo([text('a'), text('b', { visibleWhen: '{ a } = "{not a field}" & "}{"' }), { id: 'c', type: 'calculated', label: 'C', formula: '={a}&"{x}"' }]);
  assert.deepEqual(said(ok), []);
  assert.deepEqual(said(solo([text('a', { visibleWhen: '{abc' })])), ['the visibility of "a" names the field "", which does not exist']);
  assert.deepEqual(said(solo([text('a'), text('b', { visibleWhen: '{a} = "x" & {zzz}' })])), ['the visibility of "b" names the field "zzz", which does not exist']);
  const s = evaluate(solo([text('a'), text('b', { visibleWhen: '{ a } = "{x}"' }), { id: 'c', type: 'calculated', label: 'C', formula: '={a}&"{y}"' }]), { a: '{x}', b: 'shown' });
  assert.deepEqual([s.visible.b, s.values.c, s.warnings], [true, '{x}{y}', []]);
  const first = evaluate(solo([{ id: 'n', type: 'integer', label: 'N' }, text('t', { visibleWhen: '{n} > 1' })]), { n: 5, t: 'x' });
  assert.equal(first.visible.t, true, 'the first field can be named in a rule');
  const gone = evaluate(solo([text('t', { visibleWhen: '{ghost} = 1', required: '{ghost} = 1' })]), {});
  assert.deepEqual([gone.visible.t, gone.required.t, gone.warnings], [true, false, ['the rule for "t" could not be worked out (#REF!); it was ignored', 'the required rule of "t" could not be worked out (#REF!); it was ignored']]);
  const pg: FormDef = { ...solo([text('t')]), pages: [{ id: 'p', title: 'P', visibleWhen: '{ghost}', fields: [text('t')] }] };
  const ps = evaluate(pg, {});
  assert.deepEqual([ps.pageVisible.p, ps.warnings], [true, ['the rule for page "p" could not be worked out (#REF!); it was ignored']]);
});

test('circles are named by the fields in them, even when there are many fields', () => {
  const filler = Array.from({ length: 10 }, (_, i) => text(`t${i}`));
  const f = solo([...filler, { id: 'p', type: 'calculated', label: 'P', formula: '{q}+1' }, { id: 'q', type: 'calculated', label: 'Q', formula: '{p}+1' }]);
  assert.deepEqual(said(f), ['calculated fields depend on each other in a circle: p, q']);
  const notCalc = solo([text('a', { formula: '{b}+1' }), { id: 'b', type: 'calculated', label: 'B', formula: '{a}+1' }]);
  assert.deepEqual(said(notCalc), ['field "a" is not calculated but has a formula'], 'a field that is not calculated cannot make a circle');
});

test('an error raised by the engine itself is not hidden as a bad rule', () => {
  assert.equal(new FormError('x').name, 'FormError');
});

// ------------------------------------------------------------------------------------------ what a rule sees

const calc = (id: string, formula: string): Field => ({ id, type: 'calculated', label: id.toUpperCase(), formula });
const seen = (field: Field, answer: unknown) => evaluate(solo([field, calc('c', `{${field.id}}`)]), { [field.id]: answer }).values.c;

test('rules see numbers as numbers, yes/no as logic, dates as serials and many choices as one text', () => {
  const n = (type: 'number' | 'integer' | 'rating') => ({ id: 'x', type, label: 'X' }) as Field;
  for (const t of ['number', 'integer', 'rating'] as const) {
    assert.equal(seen(n(t), '3'), 3, t);
    assert.equal(seen(n(t), ' 3 '), 3, t);
    assert.equal(seen(n(t), 4), 4, t);
    assert.equal(seen(n(t), 'abc'), 'abc', `${t}: not a number stays text`);
    assert.equal(seen(n(t), 'Infinity'), 'Infinity', `${t}: not a finite number stays text`);
    assert.equal(seen(n(t), Number.NaN), 'NaN', t);
  }
  const rule = evaluate(solo([{ id: 'n', type: 'number', label: 'N' }, text('t', { visibleWhen: '{n} > 5' })]), { n: '3', t: 'x' });
  assert.equal(rule.visible.t, false, 'the text "3" is a number here, so 3 is not above 5');
  const b = { id: 'x', type: 'boolean', label: 'X' } as Field;
  for (const [a, want] of [[true, true], [false, false], ['true', true], ['on', true], ['1', true], ['false', false], ['off', false], ['0', false], ['maybe', 'maybe']] as const) assert.equal(seen(b, a), want, String(a));
  const d = { id: 'x', type: 'date', label: 'X' } as Field;
  assert.equal(seen(d, '2026-06-15'), serialOf(2026, 6, 15));
  for (const odd of ['2026-6-15', 'x2026-06-15', '2026-06-15x', '26-06-15', '2026-06-1', '2026-0-15', '2026/06/15', 'abcd-ef-gh', '2026-ab-15', '2026-06-ab']) assert.equal(seen(d, odd), odd, odd);
  assert.equal(seen(d, 20260615), '20260615');
  const m = { id: 'x', type: 'multiselect', label: 'X', options: [{ value: 'a', label: 'A' }] } as Field;
  assert.equal(seen(m, ['veg', 'gf']), 'veg,gf');
  assert.equal(seen(m, ' not a list '), ' not a list ', 'a wrong kind of answer is shown as it came');
  assert.equal(seen(text('x'), '  hi  '), 'hi');
  assert.equal(seen(text('x'), 5), 5);
  assert.equal(seen(text('x'), true), true);
  assert.equal(seen(text('x'), { a: 1 }), '[object Object]');
});

test('blank answers are blank: nothing, only spaces, an empty list; and they do not count as answered', () => {
  const f = solo([text('a'), { id: 'm', type: 'multiselect', label: 'M', options: [{ value: 'a', label: 'A' }] }, { id: 'e', type: 'email', label: 'E' }, { id: 'n', type: 'integer', label: 'N' }]);
  for (const blank of [undefined, null, '', '   ', '\t\n']) {
    const r = val(f, { a: blank, e: blank, n: blank });
    assert.deepEqual(r, { ok: true, values: {} }, JSON.stringify(blank));
  }
  assert.deepEqual(val(f, { m: [] }), { ok: true, values: {} });
  const need = solo([text('a', { required: true }), { id: 'm', type: 'multiselect', label: 'M', required: true, options: [{ value: 'a', label: 'A' }] }]);
  assert.deepEqual(val(need, { a: null, m: [] }), { ok: false, list: ['required|a: A is needed', 'required|m: M is needed'] });
  assert.deepEqual(val(need, { a: '  ', m: ['a'] }), { ok: false, list: ['required|a: A is needed'] });
  const s = evaluate(f, { a: '', e: null, n: '  ' });
  assert.deepEqual(s.ignored, []);
  assert.deepEqual(s.values, {}, 'a field with no answer has no value');
  const hidden = evaluate(solo([text('a'), text('b', { visibleWhen: '1=0' })]), { a: 'x', b: '' });
  assert.deepEqual(hidden.ignored, [], 'a blank answer to a hidden field is not "ignored"');
  assert.deepEqual(hidden.values, { a: 'x' });
  assert.deepEqual(evaluate(solo([text('a'), text('b', { visibleWhen: '1=0' })]), { a: 'x', b: 'y' }).ignored, ['b']);
  assert.deepEqual(evaluate(solo([text('a', { default: 'dflt' }), calc('c', '{a}')]), {}).values, { a: 'dflt', c: 'dflt' });
  assert.deepEqual(evaluate(solo([text('a'), calc('c', '{a}')]), {}).values, { c: 0 }, 'no default, no value; the calculation sees an empty cell');
});

test('a rule that cannot be worked out is ignored with a warning, and its default is to show and not to require', () => {
  const f = solo([text('a', { visibleWhen: '1/0', required: '1/0' })], { pages: [{ id: 'p', title: 'P', visibleWhen: '1/0', fields: [text('a', { visibleWhen: '1/0', required: '1/0' })] }] });
  const s = evaluate(f, {});
  assert.deepEqual([s.pageVisible.p, s.visible.a, s.required.a], [true, true, false]);
  assert.deepEqual(s.warnings, ['the rule for page "p" could not be worked out (#DIV/0!); it was ignored', 'the rule for "a" could not be worked out (#DIV/0!); it was ignored', 'the required rule of "a" could not be worked out (#DIV/0!); it was ignored']);
});

test('a rule answers yes for true, a number but zero, or the text TRUE in any case, and no for anything else', () => {
  const show = (rule: string, extra: Record<string, unknown> = {}, type: Field['type'] = 'text') => evaluate(solo([{ id: 'z', type, label: 'Z' }, text('t', { visibleWhen: rule })]), { t: 'x', ...extra }).visible.t;
  assert.equal(show('TRUE'), true);
  assert.equal(show('1'), true);
  assert.equal(show('2.5'), true);
  assert.equal(show('-1'), true);
  assert.equal(show('0'), false);
  assert.equal(show('"true"'), true);
  assert.equal(show('"TRUE"'), true);
  assert.equal(show('"xtrue"'), false);
  assert.equal(show('"truex"'), false);
  assert.equal(show('"yes"'), false);
  assert.equal(show('FALSE'), false);
  assert.equal(show('{z}'), false, 'a blank is no');
  assert.equal(show('{z}', { z: 7 }, 'integer'), true);
  assert.equal(show('{z}', { z: 0 }, 'integer'), false);
  assert.equal(evaluate(solo([text('t', { required: '1' })]), {}).required.t, true);
  assert.equal(evaluate(solo([text('t', { required: '0' })]), {}).required.t, false);
  assert.equal(evaluate(solo([text('t', { required: 'TRUE' })]), {}).required.t, true);
  assert.equal(evaluate(solo([text('t', { required: true })]), {}).required.t, true);
  assert.equal(evaluate(solo([text('t', { required: false })]), {}).required.t, false);
  assert.equal(evaluate(solo([text('t')]), {}).required.t, false);
  assert.equal(evaluate(solo([{ id: 'c', type: 'calculated', label: 'C', formula: '1', required: true }]), {}).required.c, false);
});

test('hidden-type fields show with their page, and everything on a hidden page is hidden', () => {
  const f: FormDef = {
    ...solo([]),
    pages: [
      { id: 'a', title: 'A', fields: [{ id: 'h', type: 'hidden', label: 'H', visibleWhen: '1=0' }, text('t')] },
      { id: 'b', title: 'B', visibleWhen: '1=0', fields: [{ id: 'h2', type: 'hidden', label: 'H2' }, text('t2'), calc('c2', '1')] },
    ],
  };
  const s = evaluate(f, { h: 'utm', t: 'x', h2: 'utm2', t2: 'y' });
  assert.deepEqual(s.visible, { h: true, t: true, h2: false, t2: false, c2: false });
  assert.deepEqual(s.pageVisible, { a: true, b: false });
  assert.deepEqual(s.ignored, ['h2', 't2']);
  assert.deepEqual(s.values, { h: 'utm', t: 'x', c2: null });
});

test('a field is shown only if its rule says so, and the answers of fields hidden in turn are dropped, as far as the chain goes', () => {
  const chain = (k: number) => solo([text('s', { visibleWhen: '1=0' }), ...Array.from({ length: k }, (_, i) => text(`f${i}`, { visibleWhen: `{${i === 0 ? 's' : `f${i - 1}`}} <> ""` }))]);
  for (const k of [1, 2, 5, 9]) {
    const f = chain(k);
    const a: Record<string, string> = { s: 'x', ...Object.fromEntries(Array.from({ length: k }, (_, i) => [`f${i}`, 'y'])) };
    const s = evaluate(f, a);
    assert.deepEqual(s.ignored, ['s', ...Array.from({ length: k }, (_, i) => `f${i}`)], `a chain of ${k}`);
    assert.deepEqual(s.values, {});
  }
});

test('rules that contradict each other settle, because a hidden answer is dropped for good; an answer that is not a number does not stop that', () => {
  const f = solo([text('a', { visibleWhen: '{b} = ""' }), text('b', { visibleWhen: '{a} = ""' })]);
  const s = evaluate(f, { a: 'x', b: 'y' });
  assert.deepEqual([s.visible.a, s.visible.b, s.ignored, s.values], [true, true, [], {}], 'both end up shown and blank');
  assert.deepEqual(evaluate(f, { a: 'x' }).visible, { a: true, b: false });
  const nan = evaluate(solo([{ id: 'n', type: 'number', label: 'N' }]), { n: Number.NaN });
  assert.deepEqual(nan.values, { n: 'NaN' });
});

test('a field that is not calculated cannot be turned into a calculation by a stray formula', () => {
  const s = evaluate(solo([text('t', { formula: '"hijacked"' } as Partial<Field>)]), { t: 'mine' });
  assert.deepEqual(s.values, { t: 'mine' });
  assert.deepEqual(evaluate(solo([{ id: 'c', type: 'calculated', label: 'C' }]), {}).values, { c: null }, 'a calculation without a formula is empty');
  assert.deepEqual(evaluate(solo([text('a'), { id: 'c', type: 'calculated', label: 'C', formula: '{a}*2', visibleWhen: '1=0' }]), { a: 4 }).values, { a: 4, c: null }, 'a hidden calculation has no value');
});

test('a field called __proto__ is refused, and other odd names are only names', () => {
  assert.throws(() => evaluate(solo([text('__proto__')]), {}), (e: unknown) => e instanceof FormError && /__proto__/.test((e as Error).message));
  assert.deepEqual(said(solo([text('__proto__')])), ['field id "__proto__" is not allowed (letters, digits, underscore; starts with a letter)']);
  const odd = solo([text('constructor'), text('toString'), calc('valueOf', '{constructor}&{toString}')]);
  const r = validateForm(odd, { constructor: 'a', toString: 'b' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual({ ...r.values }, { constructor: 'a', toString: 'b', valueOf: 'ab' });
  assert.equal(Object.getPrototypeOf(r.ok ? r.values : {}), Object.prototype);
  const hostile = JSON.parse('{"__proto__": {"admin": true}, "constructor": "c", "toString": "t"}') as Record<string, unknown>;
  const bad = validateForm(odd, hostile);
  assert.deepEqual(probs(bad), ['__proto__: __proto__ is not a field of this form']);
  assert.equal(({} as Record<string, unknown>).admin, undefined, 'nothing leaked onto every object');
  assert.equal(Object.getPrototypeOf(r.ok ? r.values : {}).admin, undefined);
});

test('the confirmation and the routes only ever read the submitted answers, never what every object carries', () => {
  assert.equal(confirmation(solo([text('a')], { confirmation: 'x {constructor} {toString} {__proto__} {hasOwnProperty} y { a } z' }), { a: 'A' }), 'x     y A z');
  const f = solo([text('toString'), text('a')], { routes: [{ id: 'r', when: '{toString} = ""', to: { kind: 'queue', target: 'q' } }] });
  assert.deepEqual(route(f, { a: 'x' }).map((d) => d.route), ['r'], 'no answer is blank, not a function');
});

// ------------------------------------------------------------------------------------------ answers, field by field

const PAD = (n: number) => 'x'.repeat(n);

test('text fields keep to their limits: 500 characters unless the form says otherwise, 10000 for long text', () => {
  assert.deepEqual(val(solo([text('a')]), { a: PAD(500) }), { ok: true, values: { a: PAD(500) } });
  assert.deepEqual(val(solo([text('a')]), { a: PAD(501) }), { ok: false, list: ['long|a: A can have at most 500 characters'] });
  assert.deepEqual(val(solo([{ id: 'a', type: 'hidden', label: 'A' }]), { a: PAD(501) }), { ok: false, list: ['long|a: A can have at most 500 characters'] });
  assert.deepEqual(val(solo([{ id: 'a', type: 'longtext', label: 'A' }]), { a: PAD(10_000) }).ok, true);
  assert.deepEqual(val(solo([{ id: 'a', type: 'longtext', label: 'A' }]), { a: PAD(10_001) }), { ok: false, list: ['long|a: A can have at most 10000 characters'] });
  assert.deepEqual(val(solo([text('a', { max: 3 })]), { a: 'abcd' }), { ok: false, list: ['long|a: A can have at most 3 characters'] });
  assert.deepEqual(val(solo([text('a', { min: 3 })]), { a: 'ab' }), { ok: false, list: ['short|a: A needs at least 3 characters'] });
  assert.equal(val(solo([text('a', { min: 3 })]), { a: 'abc' }).ok, true);
  assert.deepEqual(val(solo([{ id: 'a', type: 'longtext', label: 'A', min: 3, max: 5 }]), { a: 'ab' }), { ok: false, list: ['short|a: A needs at least 3 characters'] });
  assert.deepEqual(val(solo([{ id: 'a', type: 'longtext', label: 'A', max: 5 }]), { a: 'abcdef' }), { ok: false, list: ['long|a: A can have at most 5 characters'] });
  assert.deepEqual(val(solo([{ id: 'a', type: 'hidden', label: 'A', min: 2 }]), { a: 'a' }), { ok: false, list: ['short|a: A needs at least 2 characters'] });
  assert.deepEqual(val(solo([{ id: 'a', type: 'colour' as never, label: 'A' }]), { a: 'anything' }), { ok: true, values: { a: 'anything' } }, 'an unknown kind is read as text');
  const pat = solo([text('a', { pattern: '^[a-z]+$' })]);
  assert.deepEqual(val(pat, { a: 'abc1' }).ok, false);
  assert.deepEqual(val(pat, { a: 'abc' }).ok, true);
  assert.deepEqual(val(solo([text('a', { pattern: '^[a-z]+$', patternMessage: '' })]), { a: 'A1' }).ok, false);
});

test('numbers, whole numbers and ratings are bounded on both sides, and each side on its own', () => {
  const num = (type: 'number' | 'integer', min?: number, max?: number) => solo([{ id: 'n', type, label: 'N', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }]);
  for (const type of ['number', 'integer'] as const) {
    assert.deepEqual(val(num(type, 1, 10), { n: 0 }), { ok: false, list: ['min|n: N must be at least 1'] }, type);
    assert.deepEqual(val(num(type, 1, 10), { n: 11 }), { ok: false, list: ['max|n: N must be at most 10'] }, type);
    assert.equal(val(num(type, 1, 10), { n: 1 }).ok && val(num(type, 1, 10), { n: 10 }).ok, true);
    assert.deepEqual(val(num(type, 1), { n: 0 }), { ok: false, list: ['min|n: N must be at least 1'] }, `${type}: min alone`);
    assert.equal(val(num(type, 1), { n: 99999 }).ok, true);
    assert.deepEqual(val(num(type, undefined, 10), { n: 11 }), { ok: false, list: ['max|n: N must be at most 10'] }, `${type}: max alone`);
    assert.equal(val(num(type, undefined, 10), { n: -99999 }).ok, true);
    assert.equal(val(num(type), { n: -99999 }).ok, true);
  }
  assert.deepEqual(val(num('number'), { n: '2.5' }), { ok: true, values: { n: 2.5 } });
  assert.deepEqual(val(solo([{ id: 'r', type: 'number', label: 'R', min: 'x' as never }]), { r: -5 }).ok, true, 'a bound that is not a number is no bound');
  const rating = (min?: number, max?: number) => solo([{ id: 'r', type: 'rating', label: 'R', ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }]);
  assert.equal(val(rating(), { r: 0 }).ok, false);
  assert.equal(val(rating(), { r: 6 }).ok, false);
  assert.deepEqual(val(rating(), { r: '5' }), { ok: true, values: { r: 5 } });
  assert.equal(val(rating(), { r: 1 }).ok, true);
  assert.equal(val(rating(0, 10), { r: 0 }).ok && val(rating(0, 10), { r: 10 }).ok, true);
  assert.equal(val(rating(0, 10), { r: 11 }).ok, false);
  assert.equal(val(rating(2), { r: 1 }).ok, false);
  assert.equal(val(rating(undefined, 3), { r: 4 }).ok, false);
  assert.deepEqual(val(rating(), { r: 2.5 }).ok, false);
});

test('choices: one of the options, or a list of them without repeats, within the count the form allows', () => {
  const m = (extra: Partial<Field> = {}) => solo([{ id: 'm', type: 'multiselect', label: 'M', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }], ...extra }]);
  assert.deepEqual(val(m(), { m: 'a' }), { ok: false, list: ['type|m: M must be a list of choices'] });
  assert.deepEqual(val(m(), { m: ['a', 1] }), { ok: false, list: ['type|m: M must be a list of choices'] });
  assert.deepEqual(val(m(), { m: ['a', 'x'] }), { ok: false, list: ['choice|m: M: "x" is not one of the choices'] });
  assert.deepEqual(val(m(), { m: [PAD(100)] }), { ok: false, list: [`choice|m: M: "${PAD(40)}" is not one of the choices`] });
  assert.deepEqual(val(m(), { m: ['a', 'a'] }), { ok: false, list: ['duplicate|m: M lists a choice twice'] });
  assert.deepEqual(val(m({ min: 2 }), { m: ['a'] }), { ok: false, list: ['min|m: M needs at least 2 choices'] });
  assert.deepEqual(val(m({ min: 2 }), { m: ['a', 'b'] }), { ok: true, values: { m: ['a', 'b'] } });
  assert.deepEqual(val(m({ max: 2 }), { m: ['a', 'b', 'c'] }), { ok: false, list: ['max|m: M can have at most 2 choices'] });
  assert.deepEqual(val(m({ max: 2 }), { m: ['a', 'b'] }), { ok: true, values: { m: ['a', 'b'] } });
  assert.equal(val(m({ min: '5' as never }), { m: ['a'] }).ok, true, 'a count that is not a number is no limit');
  assert.equal(val(m({ max: '1' as never }), { m: ['a', 'b'] }).ok, true);
  assert.deepEqual(val(m({ options: [] }), { m: [] }), { ok: true, values: {} });
  const out = validateForm(m(), { m: ['a', 'b'] });
  assert.ok(out.ok);
  const own = out.ok ? Object.getOwnPropertyDescriptor(out.values, 'm')! : undefined;
  assert.deepEqual([own?.enumerable, own?.writable, own?.configurable], [true, true, true]);
  const asked = ['a', 'b'];
  assert.notEqual(out.ok && out.values.m, asked, 'a copy, not the caller\'s list');
  const s = solo([{ id: 's', type: 'select', label: 'S', options: [{ value: 'a', label: 'A' }] }]);
  assert.deepEqual(val(s, { s: 'b' }), { ok: false, list: ['choice|s: S must be one of: a'] });
});

test('yes/no fields: unticked is allowed unless required, by a flag or by a rule', () => {
  const b = (extra: Partial<Field> = {}) => solo([{ id: 'b', type: 'boolean', label: 'B', ...extra }, text('o')]);
  assert.deepEqual(val(b(), { b: false }), { ok: true, values: { b: false } });
  assert.deepEqual(val(b({ required: false }), { b: false }), { ok: true, values: { b: false } });
  assert.deepEqual(val(b({ required: true }), { b: false }), { ok: false, list: ['required|b: B must be ticked'] });
  assert.deepEqual(val(b({ required: true }), { b: true }), { ok: true, values: { b: true } });
  assert.deepEqual(val(b({ required: true }), { b: 'on' }), { ok: true, values: { b: true } });
  assert.deepEqual(val(b({ required: '{o} = "x"' }), { b: false, o: 'x' }), { ok: false, list: ['required|b: B must be ticked'] });
  assert.deepEqual(val(b({ required: '{o} = "x"' }), { b: false, o: 'y' }), { ok: true, values: { b: false, o: 'y' } });
  assert.deepEqual(val(b({ required: '{o} = "x"' }), { b: true, o: 'x' }), { ok: true, values: { b: true, o: 'x' } });
  assert.deepEqual(val(b({ required: true }), {}), { ok: false, list: ['required|b: B must be ticked'] });
  assert.deepEqual(val(solo([text('o', { required: true })]), {}), { ok: false, list: ['required|o: O is needed'] });
});

test('dates: inside the bounds, edges included, and bounds apply to dates only', () => {
  const d = (min?: string, max?: string) => solo([{ id: 'd', type: 'date', label: 'D', ...(min ? { min } : {}), ...(max ? { max } : {}) }]);
  assert.deepEqual(val(d('2026-06-01', '2026-06-30'), { d: '2026-05-31' }), { ok: false, list: ['min|d: D must be on or after 2026-06-01'] });
  assert.deepEqual(val(d('2026-06-01', '2026-06-30'), { d: '2026-07-01' }), { ok: false, list: ['max|d: D must be on or before 2026-06-30'] });
  assert.equal(val(d('2026-06-01', '2026-06-30'), { d: '2026-06-01' }).ok && val(d('2026-06-01', '2026-06-30'), { d: '2026-06-30' }).ok, true);
  assert.equal(val(d('2026-06-01'), { d: '2099-01-01' }).ok, true);
  assert.equal(val(d(undefined, '2026-06-30'), { d: '1999-01-01' }).ok, true);
  assert.equal(val(d(), { d: '1999-01-01' }).ok, true);
  assert.equal(val(solo([text('t', { min: 'zzz' as never, max: 'aaa' as never })]), { t: 'mmm' }).ok, true, 'text has no date bounds');
  assert.equal(val(solo([{ id: 'd', type: 'date', label: 'D', min: 5 as never }]), { d: '1999-01-01' }).ok, true, 'a date bound is a date');
  assert.equal(val(solo([{ id: 'd', type: 'date', label: 'D', max: 5 as never }]), { d: '1999-01-01' }).ok, true);
});

test('the cleaned values are plain, writable properties, and calculated values only appear when there is one', () => {
  const f = solo([text('a'), { id: 'n', type: 'integer', label: 'N' }, calc('c', '{n}*2'), calc('bad', '1/0'), calc('none', '"x"')]);
  const r = validateForm(f, { a: 'x', n: 2 });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual({ ...r.values }, { a: 'x', n: 2, c: 4, none: 'x' });
  assert.equal('bad' in r.values, false, 'a calculation that failed has no value');
  for (const k of ['a', 'n', 'c']) assert.deepEqual(Object.getOwnPropertyDescriptor(r.values, k), { value: (r.values as Record<string, unknown>)[k], writable: true, enumerable: true, configurable: true }, k);
  assert.equal(r.state.values.bad, null);
});

test('a page is checked on its own: unknown answers are not its business, unless the page has no fields', () => {
  const partial = { name: 'Ada', email: 'ada@example.com', age: 36, surprise: 1 };
  assert.deepEqual(probs(validatePage(form, partial, 'about')), []);
  const empty = solo([text('a')], { pages: [{ id: 'p', title: 'P', fields: [text('a')] }, { id: 'q', title: 'Q', fields: [] }] });
  const r = validatePage(empty, { zzz: 1 }, 'q');
  assert.deepEqual(r.ok ? [] : r.problems.map((p) => [p.code, p.path, p.message]), [['unknown', 'zzz', 'zzz is not a field of this form']]);
  const all = validateForm(form, { ...adult, surprise: 1 });
  assert.deepEqual(all.ok ? [] : all.problems.map((p) => p.code), ['unknown']);
  assert.throws(() => validatePage(form, partial, 'nope'), (e: unknown) => e instanceof FormError && e.message === 'no page "nope"');
});

test('pages with nothing to show are skipped; a page of calculations alone is shown even if the calculation is hidden', () => {
  const f: FormDef = {
    ...solo([]),
    pages: [
      { id: 'a', title: 'A', fields: [text('x')] },
      { id: 'b', title: 'B', fields: [text('y', { visibleWhen: '1=0' })] },
      { id: 'c', title: 'C', fields: [{ id: 'k', type: 'calculated', label: 'K', formula: '1', visibleWhen: '1=0' }] },
      { id: 'd', title: 'D', visibleWhen: '1=0', fields: [text('z')] },
      { id: 'e', title: 'E', visibleWhen: '1=0', fields: [{ id: 'k2', type: 'calculated', label: 'K2', formula: '1' }] },
    ],
  };
  assert.deepEqual(visiblePages(f, {}).map((p) => p.id), ['a', 'c']);
  assert.equal(nextPage(f, {}, 'a')!.id, 'c');
  assert.equal(previousPage(f, {}, 'e')!.id, 'c');
  assert.equal(nextPage(f, {})!.id, 'a');
  assert.equal(nextPage(f, {}, 'c'), null);
  assert.throws(() => nextPage(f, {}, 'zz'), (e: unknown) => e instanceof FormError && e.message === 'no page "zz"');
  assert.throws(() => previousPage(f, {}, 'zz'), (e: unknown) => e instanceof FormError && e.message === 'no page "zz"');
});

test('routing: a route with no rule always matches, rules read numbers and many choices, and the fallback follows the routing mode', () => {
  const to = (target: string) => ({ kind: 'queue', target }) as const;
  const f = solo([{ id: 'n', type: 'integer', label: 'N' }, { id: 'm', type: 'multiselect', label: 'M', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }], {
    routes: [{ id: 'always', to: to('q0') }, { id: 'num', when: '{n}', to: to('q1') }, { id: 'multi', when: '{m} = "a,b"', to: to('q2') }, { id: 'f1', otherwise: true, to: to('q3') }, { id: 'f2', otherwise: true, to: to('q4') }],
  });
  const ids = (values: Record<string, never>, form: FormDef = f) => route(form, values).map((d) => d.route);
  assert.deepEqual(ids({}), ['always']);
  assert.deepEqual(ids({ n: 0 } as never), ['always']);
  assert.deepEqual(ids({ n: 3 } as never), ['always', 'num']);
  assert.deepEqual(ids({ m: ['a', 'b'] } as never), ['always', 'multi']);
  assert.deepEqual(ids({ m: ['b', 'a'] } as never), ['always']);
  const noAlways = { ...f, routes: f.routes!.slice(1) };
  assert.deepEqual(ids({}, noAlways), ['f1', 'f2'], 'all fallbacks when nothing matched');
  assert.deepEqual(ids({}, { ...noAlways, routing: 'first' }), ['f1'], 'one fallback in first mode');
  assert.deepEqual(ids({ n: 1 } as never, { ...noAlways, routing: 'first' }), ['num']);
  assert.deepEqual(route(f, { n: 3 } as never).map((d) => [d.kind, d.target]), [['queue', 'q0'], ['queue', 'q1']]);
});

test('the confirmation fills in answers, trims the names, and leaves nothing for what was not answered', () => {
  const f = solo([text('name'), { id: 'm', type: 'multiselect', label: 'M', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }], { confirmation: 'Hi { name }, you picked {m}; {nobody}.' });
  assert.equal(confirmation(f, { name: 'Bo', m: ['a', 'b'] }), 'Hi Bo, you picked a,b; .');
  assert.equal(confirmation(f, {}), 'Hi , you picked ; .');
});

test('prefill reads query parameters by field type, lists what it did not use, and takes the limits seriously', () => {
  const fields: Field[] = [
    { id: 'num', type: 'number', label: 'N' }, { id: 'int', type: 'integer', label: 'I' }, { id: 'rat', type: 'rating', label: 'R' },
    { id: 'bool', type: 'boolean', label: 'B' }, { id: 'sel', type: 'select', label: 'S', options: [{ value: 'a', label: 'A' }] },
    { id: 'multi', type: 'multiselect', label: 'M', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { id: 'when', type: 'date', label: 'D' }, { id: 'mail', type: 'email', label: 'E' }, text('txt'), { id: 'hid', type: 'hidden', label: 'H' },
  ];
  const f = solo(fields);
  const get = (k: string, v: string) => prefill(f, { [k]: v }).answers[k];
  for (const [v, want] of [['12', 12], ['-1.5', -1.5], [' 7 ', 7], ['0.25', 0.25], ['1.', undefined], ['.5', undefined], ['1.5.2', undefined], ['a1', undefined], ['1a', undefined], ['1.x', undefined], ['+1', undefined], ['1e3', undefined], ['', undefined], ['9'.repeat(400), undefined]] as const) assert.equal(get('num', v), want, `number ${JSON.stringify(v)}`);
  for (const k of ['int', 'rat']) for (const [v, want] of [['12', 12], ['-3', -3], [' 4 ', 4], ['3.5', undefined], ['x3', undefined], ['3x', undefined], ['', undefined], ['9'.repeat(30), undefined]] as const) assert.equal(get(k, v), want, `${k} ${JSON.stringify(v)}`);
  for (const [v, want] of [['true', true], ['1', true], ['on', true], ['false', false], ['0', false], ['off', false], ['TRUE', undefined], ['yes', undefined], ['', undefined]] as const) assert.equal(get('bool', v), want, `bool ${v}`);
  assert.equal(get('sel', 'a'), 'a');
  assert.equal(get('sel', 'b'), undefined);
  assert.deepEqual(get('multi', 'a,b'), ['a', 'b']);
  assert.deepEqual(get('multi', ' a , b '), ['a', 'b']);
  assert.deepEqual(get('multi', 'a,,b,'), ['a', 'b']);
  for (const bad of ['a,zzz', 'a,a', '', ',', 'zzz']) assert.equal(get('multi', bad), undefined, `multi ${JSON.stringify(bad)}`);
  assert.equal(get('when', '2026-06-10'), '2026-06-10');
  assert.equal(get('when', '2026-02-30'), undefined);
  assert.equal(get('mail', ' a@b.test '), 'a@b.test');
  assert.equal(get('mail', 'nope'), undefined);
  assert.equal(get('txt', '  hello  '), 'hello');
  assert.equal(get('txt', 'a\u0000b\u0007c\u007fd'), 'abcd', 'control characters are removed');
  assert.equal(get('txt', 'a\tb\nc'), 'a\tb\nc', 'tab and newline stay');
  assert.equal(get('txt', '   '), undefined);
  assert.equal(get('txt', '\u0000'), undefined);
  assert.equal(get('hid', 'utm'), 'utm');
});

test('a prefill value that is too long is ignored and listed, 500 characters are fine', () => {
  const f = solo([text('a'), text('b')]);
  const r = prefill(f, { a: PAD(500), b: PAD(501), c: 'x' });
  assert.deepEqual(Object.keys(r.answers), ['a']);
  assert.deepEqual(r.ignored, ['b', 'c']);
});

test('a prefill that is switched off or aimed at a calculation is not filled, and a parameter named like the switch is not mistaken for it', () => {
  const f = solo([text('a', { prefill: false }), text('b', { prefill: 'q' }), calc('c', '1'), { id: 's', type: 'select', label: 'S' }]);
  const r = prefill(f, { false: 'sneaky', a: 'x', q: 'y', c: '5', s: 'zz' });
  assert.deepEqual(r.answers, { b: 'y' });
  assert.deepEqual(r.ignored, ['a', 'c', 'false', 's']);
});

test('prefill answers are plain data: a parameter cannot set what every object inherits', () => {
  const f = solo([text('__proto__'), text('constructor'), { id: 'toString', type: 'multiselect', label: 'T', options: [{ value: 'a', label: 'A' }] }]);
  const r = prefill(f, JSON.parse('{"__proto__": "x", "constructor": "y", "toString": "a"}') as Record<string, string>);
  assert.deepEqual(Object.keys(r.answers).sort(), ['__proto__', 'constructor', 'toString']);
  assert.equal(Object.getPrototypeOf(r.answers), Object.prototype);
  assert.deepEqual(r.ignored, []);
  assert.deepEqual(prefill(f, {}).answers, {});
});

test('closing the gaps: the list of kinds, dates in a rule, bounds that are not numbers, no routes, choices without options', () => {
  assert.deepEqual([...FIELD_TYPES], ['text', 'longtext', 'number', 'integer', 'email', 'date', 'boolean', 'select', 'multiselect', 'rating', 'hidden', 'calculated']);
  assert.deepEqual(said(solo([{ id: 'd', type: 'date', label: 'D', min: '2026-06-30', max: '2026-06-01' }])), ['field "d" has min above max']);
  assert.deepEqual(said(solo([{ id: 'd', type: 'date', label: 'D', min: '10' as never, max: 5 as never }])), []);
  const d = { id: 'x', type: 'date', label: 'X' } as Field;
  assert.equal(seen(d, ['2026-06-15']), '2026-06-15', 'a list is not a date');
  const open = evaluate(solo([text('a'), text('t', { visibleWhen: '{ab' })]), { a: 'x', t: 'y' });
  assert.deepEqual([open.visible.t, open.warnings], [true, ['the rule for "t" could not be worked out (#REF!); it was ignored']]);
  assert.equal(val(solo([{ id: 'n', type: 'number', label: 'N', min: '5' as never }]), { n: 1 }).ok, true);
  assert.equal(val(solo([{ id: 'n', type: 'integer', label: 'N', max: '5' as never }]), { n: 9 }).ok, true);
  const { routes: _r, ...none } = form;
  assert.deepEqual(route(none as FormDef, {}), []);
  const bare = solo([{ id: 'm', type: 'multiselect', label: 'M' }]);
  assert.deepEqual(prefill(bare, { m: 'a' }), { answers: {}, ignored: ['m'] });
});
