import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { pdf, width as helvWidth } from '../pdf/index.ts';
import { FormError, FormsError, addFields, appearanceMatrix, displayed, fill, flatten, missingRequired, pageGeometry, pageRefs, placement, readDoc, readForm, serialize } from './index.ts';
import { dict as pdict, name as pname, ref as pref, textOf, textString } from './index.ts';
import type { PageGeometry, PdfDict, PdfObj } from './index.ts';

const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

function stream(dictBody: string, data: string): string {
  return `<< ${dictBody} /Length ${Buffer.byteLength(data, 'latin1')} >>\nstream\n${data}\nendstream`;
}

/** A classic PDF from numbered object bodies. */
function build(objs: Record<number, string>, root = 1): Buffer {
  const max = Math.max(...Object.keys(objs).map(Number));
  let out = '%PDF-1.7\n%\xe2\xe3\xcf\xd3\n';
  const offs: Record<number, number> = {};
  for (let n = 1; n <= max; n++) {
    if (objs[n] === undefined) continue;
    offs[n] = Buffer.byteLength(out, 'latin1');
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const x = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= max; n++) out += offs[n] === undefined ? '0000000000 00000 f \n' : `${String(offs[n]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${max + 1} /Root ${root} 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const FORM_XOBJ = (w: number, h: number, body: string) => stream(`/Type /XObject /Subtype /Form /BBox [0 0 ${w} ${h}]`, body);
const W = '/Type /Annot /Subtype /Widget';

/** A two-page application form with every kind of field. */
function formPdf(over: Record<number, string> = {}): Buffer {
  return build({
    1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 20 0 R 25 0 R 31 0 R 32 0 R 40 0 R 33 0 R 50 0 R] /DR << /Font << /Helv 5 0 R >> >> /DA (/Helv 0 Tf 0 g) >> >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 20 0 R 26 0 R 27 0 R 31 0 R 32 0 R 40 0 R] >>',
    4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate 90 /Contents 6 0 R /Annots [33 0 R 51 0 R 52 0 R 53 0 R] >>',
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    6: stream('', 'BT /F1 12 Tf 50 750 Td (Application form) Tj ET'),
    10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 20 /DA (/Helv 12 Tf 0 g) /Ff 2 /P 3 0 R /F 4 >>`,
    11: `<< ${W} /FT /Tx /T (zip) /Rect [100 660 200 680] /MaxLen 5 /Ff 16777216 /DA (/Helv 12 Tf 0 g) /MK << /BC [0] >> >>`,
    12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /Ff 4096 /DA (/Helv 10 Tf 0 g) >>`,
    13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /Ff 1 /V (R-1) >>`,
    14: `<< ${W} /FT /Tx /T (pin) /Rect [320 700 400 720] /Ff 8192 /DA (/Helv 12 Tf 0 g) >>`,
    20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Off /AS /Off /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>`,
    23: FORM_XOBJ(14, 14, '0 0 14 14 re S 2 2 m 12 12 l S'),
    24: FORM_XOBJ(14, 14, '0 0 14 14 re S'),
    25: '<< /FT /Btn /Ff 32768 /T (plan) /Kids [26 0 R 27 0 R] /V /Off >>',
    26: `<< ${W} /Parent 25 0 R /Rect [100 470 114 484] /AS /Off /AP << /N << /basic 23 0 R /Off 24 0 R >> >> >>`,
    27: `<< ${W} /Parent 25 0 R /Rect [200 470 214 484] /AS /Off /AP << /N << /pro 23 0 R /Off 24 0 R >> >> >>`,
    31: `<< ${W} /FT /Ch /Ff 131072 /T (country) /Rect [100 430 300 450] /Opt [[(us) (United States)] [(ca) (Canada)]] /DA (/Helv 12 Tf 0 g) >>`,
    32: `<< ${W} /FT /Ch /Ff 2097152 /T (langs) /Rect [100 350 300 420] /Opt [(en) (fr) (de)] /DA (/Helv 10 Tf 0 g) >>`,
    33: `<< ${W} /FT /Tx /T (second) /Rect [100 100 300 120] /DA (/Helv 12 Tf 0 g) >>`,
    40: `<< ${W} /FT /Sig /T (sig) /Rect [100 300 300 340] >>`,
    50: '<< /T (person) /Kids [52 0 R 53 0 R] /FT /Tx >>',
    51: '<< >>',
    52: `<< ${W} /Parent 50 0 R /T (first) /Rect [320 600 400 620] /DA (/Helv 12 Tf 0 g) >>`,
    53: `<< ${W} /Parent 50 0 R /T (last) /Rect [320 570 400 590] /DA (/Helv 12 Tf 0 g) >>`,
    ...over,
  });
}

const get = (b: Uint8Array, name: string) => readForm(b).fields.find((f) => f.name === name)!;

test('the form is read: types, flags, limits, options, and which page each widget is on', () => {
  const form = readForm(formPdf());
  assert.equal(form.pages, 2);
  assert.equal(form.needAppearances, false);
  assert.deepEqual(form.fields.map((f) => [f.name, f.type]), [
    ['name', 'text'], ['zip', 'text'], ['notes', 'text'], ['ref', 'text'], ['pin', 'text'], ['agree', 'checkbox'], ['plan', 'radio'], ['country', 'combo'], ['langs', 'list'], ['sig', 'signature'], ['second', 'text'],
    ['person.first', 'text'], ['person.last', 'text'],
  ]);
  const name = form.fields[0]!;
  assert.deepEqual([name.required, name.maxLen, name.readOnly, name.value], [true, 20, false, null]);
  assert.deepEqual(name.widgets, [{ object: 10, page: 0, rect: [100, 700, 300, 720], onState: null }]);
  const zip = form.fields[1]!;
  assert.deepEqual([zip.comb, zip.maxLen], [true, 5]);
  assert.equal(form.fields[2]!.multiline, true);
  assert.deepEqual([form.fields[3]!.readOnly, form.fields[3]!.value], [true, 'R-1']);
  assert.equal(form.fields[4]!.password, true);
  assert.deepEqual(form.fields[5]!.widgets[0]!.onState, 'Yes');
  assert.equal(form.fields[5]!.value, null, '/Off is no value');
  assert.deepEqual(form.fields[6]!.widgets.map((w) => w.onState), ['basic', 'pro']);
  assert.deepEqual(form.fields[7]!.options, [{ value: 'us', label: 'United States' }, { value: 'ca', label: 'Canada' }]);
  assert.deepEqual([form.fields[8]!.multiSelect, form.fields[8]!.options.map((o) => o.value)], [true, ['en', 'fr', 'de']]);
  assert.equal(form.fields[10]!.widgets[0]!.page, 1);
  assert.equal(form.fields[11]!.widgets[0]!.page, 1);
  const unlisted = readForm(formPdf({ 4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate 90 /Contents 6 0 R /Annots [33 0 R 53 0 R] >>' }));
  assert.equal(unlisted.fields.find((f) => f.name === 'person.first')!.widgets[0]!.page, null, 'a widget no page lists has no page');
});

test('filling text puts the value in the field and draws it, as an update after the original bytes', () => {
  const src = formPdf();
  const { pdf: out, filled } = fill(src, { name: 'Ana Rivera' });
  assert.deepEqual(filled, ['name']);
  assert.equal(Buffer.compare(Buffer.from(out).subarray(0, src.length), src), 0);
  assert.equal(get(out, 'name').value, 'Ana Rivera');
  const t = latin(out).slice(src.length);
  assert.match(t, /\(Ana Rivera\) Tj/);
  assert.match(t, /\/BBox \[0 0 200 20\]/);
  assert.match(t, /\/Tx BMC/);
  assert.match(t, /\/Prev \d+/);
  const d = readDoc(out);
  const w = d.get(10) as PdfDict;
  const ap = d.resolve(w.entries.get('AP')) as PdfDict;
  assert.equal(serialize(ap.entries.get('N')!).endsWith(' 0 R'), true);
});

test('text is placed by alignment, and long text in an automatic size shrinks to fit', () => {
  const src = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 20 /DA (/Helv 0 Tf 0 g) /Q 2 /Ff 2 /P 3 0 R /F 4 >>` });
  const short = latin(fill(src, { name: 'Hi' }).pdf).slice(src.length);
  const m = /BT \/F0 ([\d.]+) Tf 0 g ([\d.]+) ([\d.]+) Td \(Hi\) Tj ET/.exec(short)!;
  assert.equal(m[1], '12', 'automatic size is the height less margins, capped at 12');
  const x = Number(m[2]);
  assert.ok(x > 170 && x < 200, `right aligned near the right edge, got ${x}`);
  const long = latin(fill(src, { name: 'MMMMMMMMMMMMMMMMMMMM' }).pdf).slice(src.length);
  assert.ok(Number(/Tf/.exec(long) && /BT \/F0 ([\d.]+) Tf/.exec(long)![1]) < 12, 'shrunk');
});

test('every problem is reported at once, and nothing is written when there is any', () => {
  const src = formPdf();
  let err: unknown;
  try {
    fill(src, { name: 'x'.repeat(21), nope: 'a', ref: 'changed', zip: 'ab\ncd', agree: 'maybe', country: 'mx', langs: ['en', 'zz'], sig: 'text', plan: 'gold', notes: 5 as unknown as string });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof FormError);
  assert.ok(err instanceof FormsError);
  const probs = Object.fromEntries((err as FormError).problems.map((p) => [p.field, p.why]));
  assert.equal(probs.name, 'the value has 21 characters; at most 20 fit');
  assert.equal(probs.nope, 'there is no field with that name');
  assert.equal(probs.ref, 'the field is read-only');
  assert.equal(probs.zip, 'a single-line field cannot hold a line break');
  assert.equal(probs.agree, 'a check box is true, false or "Yes"');
  assert.equal(probs.country, 'not among the options: mx');
  assert.equal(probs.langs, 'not among the options: zz');
  assert.equal(probs.sig, 'a signature field is signed, not filled');
  assert.equal(probs.plan, 'choose one of: basic, pro');
  assert.equal(probs.notes, 'a text field takes text');
  assert.equal((err as FormError).problems.length, 10);
  assert.throws(() => fill(src, { zip: 'a\nb' }), /cannot hold a line break/);
  assert.throws(() => fill(src, { country: ['us', 'ca'] }), /only one option/);
});

test('comb fields put one character in each cell', () => {
  const src = formPdf();
  const t = latin(fill(src, { zip: '45402' }).pdf).slice(src.length);
  const cells = [...t.matchAll(/BT \/F0 12 Tf 0 g ([\d.]+) [\d.]+ Td \((\d)\) Tj ET/g)];
  assert.deepEqual(cells.map((m) => m[2]), ['4', '5', '4', '0', '2']);
  const xs = cells.map((m) => Number(m[1]));
  xs.forEach((x, i) => assert.ok(x > i * 20 && x < (i + 1) * 20, `character ${i} is inside its 20-point cell: ${x}`));
  assert.match(t, /0 G 1 w/, 'the border from /MK is drawn');
  assert.throws(() => fill(src, { zip: '454021' }), /at most 5 fit/);
});

test('multiline text wraps inside the box and keeps its line breaks', () => {
  const src = formPdf();
  const text = 'First line\nA much longer second line that cannot possibly fit within a box two hundred points wide';
  const t = latin(fill(src, { notes: text }).pdf).slice(src.length);
  const lines = [...t.matchAll(/Td \(([^)]*)\) Tj/g)].map((m) => m[1]);
  assert.equal(lines[0], 'First line');
  assert.ok(lines.length >= 3, `wrapped into ${lines.length} lines`);
  assert.equal(lines.slice(1).join(' '), 'A much longer second line that cannot possibly fit within a box two hundred points wide');
  assert.equal(get(fill(src, { notes: text }).pdf, 'notes').value, text);
});

test('password fields show bullets in the appearance and keep the real value', () => {
  const src = formPdf();
  const out = fill(src, { pin: 's3cret' }).pdf;
  assert.match(latin(out).slice(src.length), /\(\*{6}\) Tj/);
  assert.ok(!latin(out).slice(src.length).includes('(s3cret) Tj'));
  assert.equal(get(out, 'pin').value, 's3cret');
});

test('characters outside the drawn font are shown as ? but the value keeps them', () => {
  const src = formPdf();
  const out = fill(src, { name: 'Zoë ✓' }).pdf;
  assert.equal(get(out, 'name').value, 'Zoë ✓');
  assert.ok(latin(out).slice(src.length).includes('(Zo\xeb ?) Tj'));
});

test('check boxes and radio groups switch states, and only the chosen button shows', () => {
  const src = formPdf();
  const on = fill(src, { agree: true, plan: 'pro' }).pdf;
  assert.equal(get(on, 'agree').value, 'Yes');
  assert.equal(get(on, 'plan').value, 'pro');
  const d = readDoc(on);
  assert.equal(serialize((d.get(20) as PdfDict).entries.get('AS')!), '/Yes');
  assert.equal(serialize((d.get(26) as PdfDict).entries.get('AS')!), '/Off');
  assert.equal(serialize((d.get(27) as PdfDict).entries.get('AS')!), '/pro');
  const off = fill(on, { agree: false, plan: null }).pdf;
  assert.equal(get(off, 'agree').value, null);
  assert.equal(get(off, 'plan').value, null);
  assert.equal(serialize((readDoc(off).get(27) as PdfDict).entries.get('AS')!), '/Off');
  assert.equal(get(fill(src, { agree: 'Yes' }).pdf, 'agree').value, 'Yes', 'the state name works as true');
});

test('a check box with no drawings gets some, so it shows in every viewer', () => {
  const bare = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Off >>` });
  assert.equal(get(bare, 'agree').widgets[0]!.onState, null);
  const out = fill(bare, { agree: true }).pdf;
  const t = latin(out).slice(bare.length);
  assert.match(t, /\/N <<\/Off \d+ 0 R \/Yes \d+ 0 R>>|\/N <<\/Yes \d+ 0 R \/Off \d+ 0 R>>/);
  assert.match(t, /1 J 1 j/, 'the tick is drawn from lines');
});

test('choice fields: the export value is stored, the label is drawn, and lists highlight the choice', () => {
  const src = formPdf();
  const out = fill(src, { country: 'ca', langs: ['en', 'de'] }).pdf;
  assert.equal(get(out, 'country').value, 'ca');
  assert.deepEqual(get(out, 'langs').value, ['en', 'de']);
  const t = latin(out).slice(src.length);
  assert.match(t, /\(Canada\) Tj/);
  assert.match(t, /\/I \[0 2\]/);
  assert.match(t, /0\.6 0\.75 0\.85 rg/);
  assert.match(t, /\(fr\) Tj/);
  const editable = Buffer.from(latin(formPdf()).replace('/Ff 131072', '/Ff 393216'), 'latin1');
  assert.equal(get(fill(editable, { country: 'Mexico' }).pdf, 'country').value, 'Mexico', 'an editable combo takes any text');
});

test('fields in a name hierarchy are filled by their full name', () => {
  const out = fill(formPdf(), { 'person.first': 'Ana', 'person.last': 'Rivera' }).pdf;
  assert.equal(get(out, 'person.first').value, 'Ana');
  assert.equal(get(out, 'person.last').value, 'Rivera');
});

test('lock marks filled fields read-only, and a second fill is then refused', () => {
  const out = fill(formPdf(), { name: 'Ana' }, { lock: true }).pdf;
  assert.equal(get(out, 'name').readOnly, true);
  assert.throws(() => fill(out, { name: 'Eve' }), /read-only/);
});

test('fills accumulate: each is another update, and earlier values stay', () => {
  const a = fill(formPdf(), { name: 'Ana' }).pdf;
  const b = fill(a, { zip: '45402' }).pdf;
  const c = fill(b, { name: 'Ana R' }).pdf;
  assert.equal(get(c, 'name').value, 'Ana R');
  assert.equal(get(c, 'zip').value, '45402');
  assert.equal(Buffer.compare(Buffer.from(c).subarray(0, a.length), Buffer.from(a)), 0);
  assert.equal(fill(c, {}).pdf, c, 'nothing to fill, nothing written');
});

test('required fields still empty are listed', () => {
  const form = readForm(formPdf());
  assert.deepEqual(missingRequired(form), ['name']);
  assert.deepEqual(missingRequired(form, { name: 'Ana' }), []);
  assert.deepEqual(missingRequired(readForm(fill(formPdf(), { name: 'Ana' }).pdf)), []);
  assert.deepEqual(missingRequired(form, { name: '' }), ['name']);
});

test('flattening draws the filled values into the page and removes the field', () => {
  const filled = fill(formPdf(), { name: 'Ana Rivera', agree: true, plan: 'basic', country: 'us' }).pdf;
  const r = flatten(filled, ['name', 'agree', 'plan', 'country']);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.flattened, ['name', 'agree', 'plan', 'country']);
  const after = readForm(r.pdf).fields.map((f) => f.name);
  assert.deepEqual(after, ['zip', 'notes', 'ref', 'pin', 'langs', 'sig', 'second', 'person.first', 'person.last']);
  const d = readDoc(r.pdf);
  const page = d.get(3) as PdfDict;
  const annots = d.resolve(page.entries.get('Annots')) as unknown[];
  assert.equal(annots.length, 11 - 5, 'name, agree, both radio widgets, and country are gone from the page');
  const contents = d.resolve(page.entries.get('Contents')) as unknown[];
  assert.equal(contents.length, 4, 'q, the old content, Q, and the drawing');
  const t = latin(r.pdf);
  assert.match(t, /\/FlatFm0 Do Q/);
  assert.match(t, /\/FlatFm3 Do Q/);
  assert.match(serialize((d.resolve(page.entries.get('Resources')) as PdfDict).entries.get('XObject')!), /FlatFm0 \d+ 0 R/);
  assert.ok(serialize((d.resolve(page.entries.get('Resources')) as PdfDict).entries.get('Font')!).includes('F1'), 'the page\'s own fonts stay');
  assert.match(t, /q 1 0 0 1 100 700 cm \/FlatFm0 Do Q/, 'the name field\'s drawing sits at its rectangle');
});

test('a field showing nothing (a button that is off) is flattened by removing it; one with no drawing at all is left alone', () => {
  const r = flatten(formPdf(), ['agree', 'plan', 'name']);
  assert.deepEqual(r.flattened, ['agree', 'plan']);
  assert.deepEqual(r.skipped, [{ field: 'name', why: 'the widget has no appearance to draw' }]);
  assert.equal(readForm(r.pdf).fields.some((f) => f.name === 'agree'), false);
  assert.equal(readForm(r.pdf).fields.some((f) => f.name === 'name'), true);
});

test('flattening everything that can be drawn leaves a plain page; signature fields stay put', () => {
  const full = fill(formPdf(), { name: 'Ana', zip: '45402', notes: 'hello', pin: '1', country: 'ca', langs: ['fr'], second: 'two', 'person.first': 'A', 'person.last': 'B', agree: true, plan: 'pro' }).pdf;
  const r = flatten(full);
  assert.deepEqual(r.skipped, [{ field: 'ref', why: 'the widget has no appearance to draw' }, { field: 'sig', why: 'a signature field is not flattened' }]);
  assert.ok(r.flattened.includes('name') && r.flattened.includes('second'));
  const rem = readForm(r.pdf).fields.map((f) => f.name);
  assert.deepEqual(rem.filter((n) => n !== 'ref' && n !== 'sig'), []);
  const d = readDoc(r.pdf);
  assert.ok((d.get(1) as PdfDict).entries.has('AcroForm'), 'the form stays while a field remains');
  assert.throws(() => flatten(full, ['missing']), /no field with that name/);
});

test('flattening a document with no fields changes nothing', () => {
  const plain = pdf([{ p: 'hello' }], { title: 't' });
  assert.deepEqual(flatten(plain), { pdf: plain, flattened: [], skipped: [] });
});

test('flattening removes the form from the catalog when every field is gone', () => {
  const only = addFields(pdf([{ p: 'hello' }], { title: 't' }), [{ name: 'a', type: 'text', page: 0, rect: [50, 50, 150, 70], value: 'x' }]);
  const r = flatten(only);
  assert.deepEqual(r.flattened, ['a']);
  assert.equal((readDoc(r.pdf).get(1) as PdfDict).entries.has('AcroForm'), false);
  assert.equal(readForm(r.pdf).fields.length, 0);
});

test('an appearance is fitted to its rectangle by the standard matrix algorithm', () => {
  assert.deepEqual(appearanceMatrix([0, 0, 10, 10], [], [100, 200, 120, 230]), [2, 0, 0, 3, 100, 200]);
  assert.deepEqual(appearanceMatrix([5, 5, 15, 15], [1, 0, 0, 1, 0, 0], [0, 0, 10, 10]), [1, 0, 0, 1, -5, -5]);
  // A quarter turn: the box 10 wide and 20 tall becomes 20 wide and 10 tall, then is fitted to the rectangle.
  const m = appearanceMatrix([0, 0, 10, 20], [0, 1, -1, 0, 0, 0], [0, 0, 40, 20]);
  assert.deepEqual(m, [2, 0, 0, 2, 40, 0]);
  assert.deepEqual(appearanceMatrix([0, 0, 0, 0], [], [1, 2, 3, 4]), [1, 0, 0, 1, 1, 2], 'an empty box does not divide by zero');
});

const letter = (over: Partial<PageGeometry> = {}): PageGeometry => ({ box: [0, 0, 612, 792], rotate: 0, userUnit: 1, ...over });

test('placement from the top-left of the displayed page, in several units', () => {
  assert.deepEqual(placement(letter(), { x: 72, y: 72, width: 100, height: 20 }), [72, 700, 172, 720]);
  assert.deepEqual(placement(letter(), { x: 96, y: 96, width: 200, height: 40, unit: 'px' }), [72, 690, 222, 720]);
  assert.deepEqual(placement(letter(), { x: 1, y: 1, width: 1, height: 0.5, unit: 'in' }), [72, 684, 144, 720]);
  assert.deepEqual(placement(letter(), { x: 0, y: 0, width: 0.5, height: 0.5, unit: 'fraction' }), [0, 396, 306, 792]);
  assert.deepEqual(placement(letter(), { x: 25.4, y: 25.4, width: 25.4, height: 25.4, unit: 'mm' }), [72, 648, 144, 720]);
  assert.deepEqual(placement(letter(), { x: 10, y: 10, width: 50, height: 30, fromBottom: true }), [10, 10, 60, 40]);
});

test('placement respects crop boxes, user units and every rotation', () => {
  assert.deepEqual(placement(letter({ box: [50, 100, 350, 500] }), { x: 0, y: 0, width: 100, height: 50 }), [50, 450, 150, 500]);
  assert.deepEqual(placement(letter({ userUnit: 2 }), { x: 0, y: 0, width: 72, height: 72 }), [0, 756, 36, 792]);
  // Page 600 wide and 800 tall, shown turned 90 degrees clockwise: it displays 800 wide and 600 tall.
  const r90 = letter({ box: [0, 0, 600, 800], rotate: 90 });
  assert.deepEqual(placement(r90, { x: 0, y: 0, width: 100, height: 50 }), [0, 0, 50, 100], 'turning a page clockwise sends its bottom-left corner to the top-left');
  assert.deepEqual(placement(r90, { x: 700, y: 550, width: 100, height: 50 }), [550, 700, 600, 800], 'and its top-right corner to the bottom-right');
  const r180 = letter({ box: [0, 0, 600, 800], rotate: 180 });
  assert.deepEqual(placement(r180, { x: 0, y: 0, width: 100, height: 50 }), [500, 0, 600, 50]);
  const r270 = letter({ box: [0, 0, 600, 800], rotate: 270 });
  assert.deepEqual(placement(r270, { x: 0, y: 0, width: 100, height: 50 }), [550, 700, 600, 800], 'a quarter turn the other way sends its top-right corner to the top-left');
  assert.throws(() => placement(letter(), { x: 600, y: 0, width: 50, height: 10 }), /not on the page/);
  assert.throws(() => placement(letter(), { x: 0, y: 0, width: 0, height: 10 }), /above zero/);
  assert.throws(() => placement(letter(), { x: NaN, y: 0, width: 5, height: 10 }), /finite/);
});

test('placement and display are inverses on every rotation', () => {
  for (const rotate of [0, 90, 180, 270] as const) {
    const g = letter({ box: [10, 20, 610, 820], rotate });
    const spec = { x: 40, y: 70, width: 120, height: 30 };
    const rect = placement(g, spec);
    assert.deepEqual(displayed(g, rect), spec, `rotation ${rotate}`);
  }
});

test('page geometry is read from the page, with inherited boxes and rotation', () => {
  const src = formPdf();
  assert.deepEqual(pageGeometry(src, 0), { box: [0, 0, 612, 792], rotate: 0, userUnit: 1 });
  assert.deepEqual(pageGeometry(src, 1), { box: [0, 0, 600, 800], rotate: 90, userUnit: 1 });
  assert.throws(() => pageGeometry(src, 2), /there is no page 3/);
  const inherited = formPdf({ 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 400] /CropBox [10 10 200 300] >>', 3: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Annots [10 0 R] >>' });
  assert.deepEqual(pageGeometry(inherited, 0).box, [10, 10, 200, 300]);
  const odd = formPdf({ 4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate 45 /Contents 6 0 R /Annots [33 0 R 51 0 R] >>' });
  assert.throws(() => pageGeometry(odd, 1), /not a multiple of 90/);
});

test('fields are added where asked, on a document with no form, and can be filled afterwards', () => {
  const plain = pdf([{ h: 'Contract' }, { p: 'Sign below.' }], { title: 'Contract', size: 'Letter' });
  const geometry = pageGeometry(plain, 0);
  const out = addFields(plain, [
    { name: 'signer_name', type: 'text', page: 0, at: { x: 72, y: 500, width: 200, height: 22 }, required: true, tooltip: 'Your full name' },
    { name: 'agree', type: 'checkbox', page: 0, rect: [72, 200, 86, 214] },
    { name: 'signature', type: 'signature', page: 0, at: { x: 72, y: 600, width: 180, height: 50 } },
  ]);
  assert.equal(Buffer.compare(Buffer.from(out).subarray(0, plain.length), plain), 0);
  const form = readForm(out);
  assert.deepEqual(form.fields.map((f) => [f.name, f.type, f.required]), [['signer_name', 'text', true], ['agree', 'checkbox', false], ['signature', 'signature', false]]);
  assert.deepEqual(form.fields[0]!.widgets[0]!.rect, placement(geometry, { x: 72, y: 500, width: 200, height: 22 }));
  assert.deepEqual(form.fields[0]!.widgets[0]!.rect, [72, 270, 272, 292]);
  assert.equal(form.fields[0]!.widgets[0]!.page, 0);
  assert.equal(form.fields[1]!.widgets[0]!.onState, 'Yes');
  const t = latin(out);
  assert.match(t, /\/SigFlags 1/);
  assert.match(t, /\/Helv <</);
  assert.match(t, /\/TU \(Your full name\)/);
  const filled = fill(out, { signer_name: 'Ana Rivera', agree: true }).pdf;
  assert.equal(get(filled, 'signer_name').value, 'Ana Rivera');
  assert.equal(get(filled, 'agree').value, 'Yes');
  assert.equal(flatten(filled).flattened.length, 2);
});

test('adding fields to a form that exists keeps what it had', () => {
  const out = addFields(formPdf(), [{ name: 'extra', type: 'text', page: 1, at: { x: 10, y: 10, width: 100, height: 20 }, multiline: true, maxLen: 50 }]);
  const form = readForm(out);
  assert.equal(form.fields.length, 14);
  const extra = get(out, 'extra');
  assert.deepEqual([extra.multiline, extra.maxLen, extra.widgets[0]!.page], [true, 50, 1]);
  assert.deepEqual(extra.widgets[0]!.rect, placement(pageGeometry(formPdf(), 1), { x: 10, y: 10, width: 100, height: 20 }));
  assert.equal(get(out, 'name').widgets[0]!.page, 0);
  const d = readDoc(out);
  assert.equal(serialize(((d.get(1) as PdfDict).entries.get('AcroForm') as PdfDict).entries.get('DA')!), '(/Helv 0 Tf 0 g)');
});

test('bad new fields are refused together, before anything is written', () => {
  const src = formPdf();
  let err: FormError | undefined;
  try {
    addFields(src, [{ name: 'name', type: 'text', page: 0, rect: [0, 0, 5, 5] }, { name: 'a.b', type: 'text', page: 0, rect: [0, 0, 5, 5] }, { name: 'x', type: 'text', page: 0 }, { name: 'y', type: 'text', page: 0, rect: [0, 0, 5, 5], maxLen: 0 }, { name: 'z', type: 'checkbox', page: 0, rect: [0, 0, 5, 5], value: 'q' }, { name: 'name', type: 'text', page: 0, rect: [0, 0, 5, 5] }]);
  } catch (e) {
    err = e as FormError;
  }
  assert.deepEqual(err!.problems.map((p) => p.why), ['a field with this name already exists', 'a field name is not empty and has no dots', 'give a rect or a place (at)', 'maxLen is a whole number above zero', 'only text fields start with a value', 'a field with this name already exists']);
  assert.throws(() => addFields(src, [{ name: 'p', type: 'text', page: 7, rect: [0, 0, 5, 5] }]), /there is no page 8/);
  assert.throws(() => addFields(src, [{ name: 'p', type: 'text', page: 0, rect: [10, 10, 10, 20] }]), /no size/);
  assert.equal(addFields(src, []), src);
});

test('a document that already uses a cross-reference stream gets its update the same way', () => {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /Helv 5 0 R >> >> >> >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >>',
    `<< ${W} /FT /Tx /T (t) /Rect [10 10 150 30] /DA (/Helv 12 Tf 0 g) >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = Buffer.from('%PDF-1.5\n', 'latin1');
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1')]);
  });
  const xoff = out.length;
  const rows = [0, 0, 0, 0, 0, 0, ...offs.flatMap((o) => [1, (o >> 24) & 255, (o >> 16) & 255, (o >> 8) & 255, o & 255, 0, 0]), 1, 0, 0, (xoff >> 8) & 255, xoff & 255, 0, 0].slice(0);
  const table = [0, 0, 0, 0, 0, 255, 255, ...rows.slice(6)].slice(0, 7 + 7 * 5 + 7);
  out = Buffer.concat([out, Buffer.from(`6 0 obj\n<< /Type /XRef /Size 7 /W [1 4 2] /Root 1 0 R /Length ${table.length} >>\nstream\n`, 'latin1'), Buffer.from(table), Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
  assert.equal(readDoc(out).usesXrefStream, true);
  const filled = fill(out, { t: 'stream form' }).pdf;
  assert.equal(get(filled, 't').value, 'stream form');
  assert.match(latin(filled).slice(out.length), /\/Type \/XRef/);
  assert.ok(!latin(filled).slice(out.length).includes('\ntrailer\n'));
  assert.equal(get(fill(filled, { t: 'again' }).pdf, 't').value, 'again');
});

test('hostile structure: a field tree that loops, an encrypted file, and not-a-PDF are handled', () => {
  const loop = formPdf({ 50: '<< /T (person) /Kids [52 0 R 53 0 R 50 0 R] /FT /Tx >>' });
  assert.equal(readForm(loop).fields.length, 13);
  const kidsOfSelf = formPdf({ 52: `<< ${W} /Parent 50 0 R /Kids [52 0 R] /T (first) /Rect [320 600 400 620] >>` });
  assert.ok(readForm(kidsOfSelf).fields.length >= 11);
  const enc = Buffer.from(latin(formPdf()).replace(/trailer\n<< /, 'trailer\n<< /Encrypt 9 0 R '), 'latin1');
  assert.throws(() => readForm(enc), /encrypted/);
  assert.throws(() => readForm(Buffer.from('nothing like a pdf, sorry about that')), /not a PDF/);
  assert.equal(readForm(pdf([{ p: 'plain' }], { title: 't' })).fields.length, 0);
});

// ---------------------------------------------------------------- hostile input

/** A cross-reference-stream file: object bodies by number, and the rows of the stream (type, a, b) as [1, 4, 1] fields. */
function xrefStreamPdf(objs: Record<number, string>, rows: [number, number, number][], dictExtra: string, first = 0): Buffer {
  let out = Buffer.from('%PDF-1.5\n', 'latin1');
  const offs: Record<number, number> = {};
  for (const n of Object.keys(objs).map(Number)) {
    offs[n] = out.length;
    out = Buffer.concat([out, Buffer.from(`${n} 0 obj\n${objs[n]}\nendobj\n`, 'latin1')]);
  }
  const xnum = Math.max(...Object.keys(objs).map(Number)) + 1;
  const xoff = out.length;
  const data = Buffer.from(rows.flatMap(([t, a, b]) => [t, (a >> 24) & 255, (a >> 16) & 255, (a >> 8) & 255, a & 255, b]));
  void first;
  void offs;
  return Buffer.concat([out, Buffer.from(`${xnum} 0 obj\n<< /Type /XRef /W [1 4 1] ${dictExtra} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
}

test('a cross-reference table that stops making sense is refused, not read forever', () => {
  const garbage = (middle: string) => Buffer.from(`%PDF-1.4\nxref\n${middle}\nstartxref\n9\n%%EOF\n`, 'latin1');
  for (const middle of ['<< >>', '[ ]', '0 1\n0000000000 65535 f \n<< >>', '/Name', '(text)']) assert.throws(() => readDoc(garbage(middle)), FormsError, middle);
  assert.throws(() => readDoc(garbage('x 1')), /subsection is not valid/);
  assert.throws(() => readDoc(garbage('0 -1')), /subsection is not valid/);
  assert.throws(() => readDoc(garbage('0 10000001')), /subsection is not valid/);
  assert.throws(() => readDoc(garbage('0 1.5')), /subsection is not valid/);
});

test('a cross-reference stream may not describe more objects than the format allows, or use an index that is not whole numbers', () => {
  const huge = xrefStreamPdf({ 1: '<< /Type /Catalog >>' }, [], '/Size 4000000000 /W [0 0 0] /Root 1 0 R');
  assert.throws(() => readDoc(huge), /too many objects/);
  const sized = Buffer.from(latin(huge).replace('/W [0 0 0]', '/W [1 4 1]'), 'latin1');
  assert.throws(() => readDoc(sized), /too many objects/);
  const withIndex = (index: string) => xrefStreamPdf({ 1: '<< /Type /Catalog >>' }, [], `/Size 5 /W [1 4 1] /Index ${index} /Root 1 0 R`);
  assert.throws(() => readDoc(withIndex('[0 1.5]')), /bad index/);
  assert.throws(() => readDoc(withIndex('[-1 1]')), /bad index/);
  assert.throws(() => readDoc(withIndex('[(a) 1]')), /bad index/);
  assert.throws(() => readDoc(withIndex('5')), /bad index/);
  assert.throws(() => readDoc(withIndex('[0 3000000 0 8000000]')), /too many objects/);
});

test('objects in object streams that point round in a ring, or at themselves, are an error and not a stack overflow', () => {
  // objects 4 and 5 are "inside" each other; object 6 is "inside" itself
  const ring = xrefStreamPdf({ 1: '<< /Type /Catalog >>' }, [[1, 9, 0], [2, 6, 0], [2, 5, 0], [2, 6, 0]], '/Size 5 /Index [1 4] /Root 1 0 R');
  const d = readDoc(ring);
  for (const n of [2, 3, 4]) assert.throws(() => d.get(n), (e: unknown) => e instanceof FormsError && /object stream/.test((e as Error).message));
  const self = xrefStreamPdf({ 1: '<< /Type /Catalog >>' }, [[1, 9, 0], [2, 2, 0]], '/Size 3 /Index [1 2] /Root 1 0 R');
  assert.throws(() => readDoc(self).get(2), FormsError);
});

test('an object stream whose own length is stored inside it cannot be read, and says so', () => {
  const src = Buffer.from('%PDF-1.5\n', 'latin1');
  const body = '9 0 8 3 ';
  const holder = `<< /Type /ObjStm /N 2 /First 8 /Length 4 0 R >>\nstream\n${body}\nendstream`;
  const objs = [`1 0 obj\n<< /Type /Catalog >>\nendobj\n`, `2 0 obj\n${holder}\nendobj\n`];
  let out = src;
  const at: number[] = [];
  for (const o of objs) {
    at.push(out.length);
    out = Buffer.concat([out, Buffer.from(o, 'latin1')]);
  }
  const xoff = out.length;
  const rows: [number, number, number][] = [[1, at[0]!, 0], [1, at[1]!, 0], [0, 0, 0], [2, 2, 0], [1, xoff, 0]];
  const data = Buffer.from(rows.flatMap(([t, a, b]) => [t, (a >> 24) & 255, (a >> 16) & 255, (a >> 8) & 255, a & 255, b]));
  out = Buffer.concat([out, Buffer.from(`5 0 obj\n<< /Type /XRef /Size 6 /W [1 4 1] /Index [1 5] /Root 1 0 R /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
  const d = readDoc(out);
  assert.throws(() => d.get(4), (e: unknown) => e instanceof FormsError && /object stream 2 is missing/.test((e as Error).message));
});

test('a value that is a chain of arrays referring back to itself reads as no value, not a stack overflow', () => {
  const src = formPdf({ 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /V 90 0 R >>`, 90: '[90 0 R (x)]', 91: '[91 0 R]' });
  const f = get(src, 'ref');
  assert.ok(f.value === null || Array.isArray(f.value));
  assert.equal(readForm(formPdf({ 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /V 91 0 R /DV 91 0 R >>`, 91: '[91 0 R]' })).fields.length, 13);
});

test('a value nested through only a few references is still read', () => {
  const src = formPdf({ 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /V 90 0 R >>`, 90: '[91 0 R]', 91: '(deep)' });
  assert.deepEqual(get(src, 'ref').value, ['deep']);
});

test('flattening skips an appearance that has no bounding box, and says so', () => {
  const src = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Yes /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>`, 23: '<< /Type /XObject /Subtype /Form >>\nstream\n0 0 m\nendstream' });
  const r = flatten(src, ['agree']);
  assert.deepEqual(r.flattened, []);
  assert.deepEqual(r.skipped, [{ field: 'agree', why: 'the appearance is not a drawing' }]);
  const notArray = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Yes /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>`, 23: '<< /Type /XObject /Subtype /Form /BBox 7 >>\nstream\n\nendstream' });
  assert.deepEqual(flatten(notArray, ['agree']).skipped, [{ field: 'agree', why: 'the appearance is not a drawing' }]);
  const short = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Yes /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>`, 23: '<< /Type /XObject /Subtype /Form /BBox [0 0 14] >>\nstream\n\nendstream' });
  assert.deepEqual(flatten(short, ['agree']).skipped, [{ field: 'agree', why: 'the appearance is not a drawing' }]);
});

test('flattening in two goes keeps what the first drew: each drawing takes a name no one else holds', () => {
  const filled = fill(formPdf(), { name: 'Ada', second: 'Bea', zip: '12345' }).pdf;
  const first = flatten(filled, ['name']).pdf;
  const second = flatten(first, ['zip']).pdf;
  const page = readDoc(second).get(3) as PdfDict;
  const xo = (page.entries.get('Resources') as PdfDict).entries.get('XObject') as PdfDict;
  const one = readDoc(first).get(3) as PdfDict;
  const xo1 = (one.entries.get('Resources') as PdfDict).entries.get('XObject') as PdfDict;
  assert.deepEqual([...xo1.entries.keys()], ['FlatFm0']);
  assert.deepEqual([...xo.entries.keys()], ['FlatFm0', 'FlatFm1']);
  assert.deepEqual(serialize(xo.entries.get('FlatFm0')!), serialize(xo1.entries.get('FlatFm0')!));
  assert.notEqual(serialize(xo.entries.get('FlatFm1')!), serialize(xo.entries.get('FlatFm0')!));
  const contents = (page.entries.get('Contents') as { kind: 'ref'; num: number }[]);
  const last = latin(readDoc(second).bytes).split(`\n${contents[contents.length - 1]!.num} 0 obj`).at(-1)!;
  assert.match(last, /\/FlatFm1 Do/);
  assert.ok(!/FlatFm0 Do/.test(last));
});

test('a very large file (hundreds of thousands of objects) can still be filled and extended', () => {
  const big = formPdf({ 300000: '<< /Filler true >>' });
  const out = fill(big, { name: 'Ada' }).pdf;
  assert.equal(get(out, 'name').value, 'Ada');
  const d = readDoc(out);
  let top = 0;
  for (const n of d.entries.keys()) if (n > top) top = n;
  assert.ok(top >= 300002);
  const nums = latin(out).slice(big.length).match(/^(\d+) 0 obj/gm)!.map((m) => Number(m.split(' ')[0]));
  assert.ok(nums.every((n) => n === 10 || n > 300001 ), `new objects number past the old ones: ${nums.join(',')}`);
  assert.equal(readForm(addFields(big, [{ name: 'extra', type: 'text', page: 0, rect: [0, 0, 50, 20] }])).fields.length, 14);
});

test('a trailer with no usable Size still gets new objects numbered past every existing one', () => {
  const src = Buffer.from(latin(formPdf()).replace(/\/Size \d+ /, ''), 'latin1');
  const out = fill(src, { name: 'Ada' }).pdf;
  const added = [...latin(out).slice(src.length).matchAll(/^(\d+) 0 obj/gm)].map((m) => Number(m[1]));
  assert.ok(added.length > 1);
  assert.ok(added.every((n) => !Number.isNaN(n)));
  assert.equal(get(out, 'name').value, 'Ada');
  assert.equal(new Set(added).size, added.length);
  assert.ok(added.filter((n) => n !== 10).every((n) => n > 53));
  const nan = Buffer.from(latin(formPdf()).replace(/\/Size \d+ /, '/Size (x) '), 'latin1');
  assert.ok(Number.isFinite(Number(/^(\d+) 0 obj/m.exec(latin(fill(nan, { name: 'Ada' }).pdf).slice(nan.length))![1])));
});

test('only widget annotations are read as the widgets of a field: a kid that is a page is left alone', () => {
  const src = formPdf({ 25: '<< /FT /Btn /Ff 32768 /T (plan) /Kids [26 0 R 27 0 R 4 0 R 1 0 R] /V /Off >>' });
  const form = readForm(src);
  assert.deepEqual(form.fields.find((f) => f.name === 'plan')!.widgets.map((w) => w.object), [26, 27]);
  const out = fill(src, { plan: 'pro' }).pdf;
  const written = [...latin(out).slice(src.length).matchAll(/^(\d+) 0 obj/gm)].map((m) => Number(m[1]));
  assert.ok(!written.includes(4) && !written.includes(1), `rewritten: ${written.join(',')}`);
  assert.equal(get(out, 'plan').value, 'pro');
  // a field whose only kids are not widgets is its own widget
  const lone = formPdf({ 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /Kids [4 0 R] >>`, 4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>' });
  assert.deepEqual(get(lone, 'ref').widgets.map((w) => w.object), [13]);
  const noSubtype = formPdf({ 26: '<< /Parent 25 0 R /Rect [100 470 114 484] /AS /Off /AP << /N << /basic 23 0 R /Off 24 0 R >> >> >>' });
  assert.deepEqual(get(noSubtype, 'plan').widgets.map((w) => w.object), [27]);
});

// ---------------------------------------------------------------- scripts

const SCRIPT = '<< /S /JavaScript /JS (app.alert\\(1\\)) >>';

test('JavaScript in the fields and widgets that are filled does not come through', () => {
  const src = formPdf({
    10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 20 /DA (/Helv 12 Tf 0 g) /Ff 2 /P 3 0 R /F 4 /A ${SCRIPT} /AA << /K ${SCRIPT} /F 90 0 R /V << /S /ResetForm >> >> >>`,
    90: SCRIPT,
  });
  const d = readDoc(fill(src, { name: 'Ada' }).pdf);
  const f = d.get(10) as PdfDict;
  assert.equal(f.entries.has('A'), false);
  const aa = f.entries.get('AA') as PdfDict;
  assert.deepEqual([...aa.entries.keys()], ['V']);
  assert.ok(!/JavaScript/.test(serialize(f)));
});

test('an action whose chain leads to a script is a script, and a form with only scripts in /AA loses the entry', () => {
  const chained = `<< /S /GoTo /D [3 0 R /Fit] /Next ${SCRIPT} >>`;
  const src = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /A ${chained} /AA << /K ${SCRIPT} >> >>`, 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /A << /S /GoTo /D [3 0 R /Fit] /Next [<< /S /Named /N /NextPage >> ${SCRIPT}] >> >>` });
  const d = readDoc(fill(src, { name: 'Ada' }).pdf);
  const f = d.get(10) as PdfDict;
  assert.equal(f.entries.has('A'), false);
  assert.equal(f.entries.has('AA'), false);
  assert.equal((d.get(13) as PdfDict).entries.has('A'), false);
  const harmless = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /A << /S /GoTo /D [3 0 R /Fit] /Next << /S /Named /N /NextPage >> >> >>` });
  assert.match(serialize((readDoc(fill(harmless, { name: 'Ada' }).pdf).get(10) as PdfDict).entries.get('A')!), /GoTo/);
});

test('a script in a field that is not being filled, in its parent, or in the catalog is removed by a fill', () => {
  const src = formPdf({
    1: `<< /Type /Catalog /Pages 2 0 R /OpenAction ${SCRIPT} /AA << /WC ${SCRIPT} >> /Names << /JavaScript 91 0 R /Dests 92 0 R >> /AcroForm << /Fields [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 20 0 R 25 0 R 31 0 R 32 0 R 40 0 R 33 0 R 50 0 R] /DR << /Font << /Helv 5 0 R >> >> /DA (/Helv 0 Tf 0 g) >> >>`,
    91: '<< /Names [(boot) 90 0 R] >>',
    90: SCRIPT,
    92: '<< /Names [] >>',
    13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /Ff 1 /V (R-1) /A ${SCRIPT} >>`,
    25: `<< /FT /Btn /Ff 32768 /T (plan) /Kids [26 0 R 27 0 R] /V /Off /AA << /C ${SCRIPT} >> >>`,
    27: `<< ${W} /Parent 25 0 R /Rect [200 470 214 484] /AS /Off /AP << /N << /pro 23 0 R /Off 24 0 R >> >> /A ${SCRIPT} >>`,
    50: `<< /T (person) /Kids [52 0 R 53 0 R] /FT /Tx /A ${SCRIPT} >>`,
  });
  const out = fill(src, { name: 'Ada' }).pdf;
  const d = readDoc(out);
  for (const n of [13, 25, 27, 50]) assert.ok(!/JavaScript/.test(serialize(d.get(n))), `object ${n}`);
  const cat = d.get(1) as PdfDict;
  assert.equal(cat.entries.has('OpenAction'), false);
  assert.equal(cat.entries.has('AA'), false);
  assert.ok(cat.entries.has('AcroForm') && cat.entries.has('Pages'));
  const names = d.get(1) as PdfDict;
  void names;
  assert.deepEqual([...(d.get(91) as PdfDict).entries.keys()], ['Names']);
  assert.equal(get(out, 'ref').value, 'R-1');
  // the earlier revision is still there to be cut back to, and the update did not touch objects without scripts
  assert.deepEqual(latin(out).slice(0, src.length), latin(src));
});

test('a script under a direct /Names dictionary in the catalog is removed, and a catalog without scripts is not rewritten', () => {
  const src = formPdf({ 1: `<< /Type /Catalog /Pages 2 0 R /Names << /JavaScript << /Names [(a) ${SCRIPT}] >> >> /AcroForm << /Fields [10 0 R] /DR << /Font << /Helv 5 0 R >> >> >> >>` });
  const d = readDoc(fill(src, { name: 'Ada' }).pdf);
  const cat = d.get(1) as PdfDict;
  assert.deepEqual([...(cat.entries.get('Names') as PdfDict).entries.keys()], []);
  const clean = fill(formPdf(), { name: 'Ada' }).pdf;
  const written = [...latin(clean).slice(formPdf().length).matchAll(/^(\d+) 0 obj/gm)].map((m) => Number(m[1]));
  assert.ok(!written.includes(1), 'the catalog is left alone when it has no script');
});

test('flattening and adding fields also leave no script in what they rewrite', () => {
  const src = formPdf({ 2: `<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /A ${SCRIPT} >>`, 3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 20 0 R 26 0 R 27 0 R 31 0 R 32 0 R 40 0 R] /AA << /O ${SCRIPT} >> >>` });
  const filled = fill(src, { name: 'Ada' }).pdf;
  const flat = flatten(filled, ['name']).pdf;
  assert.ok(!/JavaScript/.test(serialize(readDoc(flat).get(3)).replace(/^$/, '')));
  const added = addFields(src, [{ name: 'extra', type: 'text', page: 0, rect: [0, 0, 50, 20] }]);
  assert.ok(!/JavaScript/.test(serialize(readDoc(added).get(3))));
  const noForm = formPdf({ 1: `<< /Type /Catalog /Pages 2 0 R /OpenAction ${SCRIPT} >>` });
  assert.ok(!/OpenAction/.test(serialize(readDoc(addFields(noForm, [{ name: 'extra', type: 'text', page: 0, rect: [0, 0, 50, 20] }])).get(1))));
});

// ---------------------------------------------------------------- values that must not escape

test('numbers that are not numbers a viewer can read never reach a drawing', () => {
  const huge = '9'.repeat(400);
  const src = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /DA (/Helv ${huge} Tf 0 g) >>` });
  const out = fill(src, { name: 'Ada' }).pdf;
  assert.ok(!/Infinity|NaN/.test(latin(out).slice(src.length)));
  assert.equal(get(out, 'name').value, 'Ada');
  // a number too big to write back is a clear error when a dictionary holding it has to be rewritten
  const colour = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MK << /BG [${huge} 0 0] >> >>` });
  assert.throws(() => fill(colour, { name: 'Ada' }), (e: unknown) => e instanceof FormsError && /finite/.test((e as Error).message));
});

test('a font size for a new field is a number, and a place needs a unit that exists', () => {
  const src = formPdf();
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => addFields(src, [{ name: 'e', type: 'text', page: 0, rect: [0, 0, 50, 20], fontSize: bad }]), /fontSize is a number/);
  const ok = addFields(src, [{ name: 'e', type: 'text', page: 0, rect: [0, 0, 50, 20], fontSize: 0 }, { name: 'f', type: 'text', page: 0, rect: [0, 30, 50, 50], fontSize: 9.5 }]);
  assert.match(latin(ok).slice(src.length), /\/Helv 9\.5 Tf 0 g/);
  const g = pageGeometry(src, 0);
  assert.throws(() => placement(g, { x: 1, y: 1, width: 1, height: 1, unit: 'furlong' as 'pt' }), /not a unit/);
  assert.throws(() => placement(g, { x: 1, y: 1, width: 1, height: 1, unit: 'toString' as 'pt' }), /not a unit/);
  assert.deepEqual(placement(g, { x: 0, y: 0, width: 0.5, height: 0.5, unit: 'fraction' }), [0, 396, 306, 792]);
});

test('text that tries to close its string and add drawing operators stays text in every appearance', () => {
  const attack = ') Tj ET 0 0 1000 1000 re f BT (';
  const multi = fill(formPdf(), { notes: `${attack}\n\\) ${attack}`, name: ') Tj 0 0 9 9 re f (', pin: attack }).pdf;
  const bodies = latin(multi).slice(formPdf().length);
  // every text line of every appearance is the fixed drawing operators around exactly one string: remove each whole string and nothing foreign is left
  const textLines = (b: string) => b.split('\n').filter((l) => l.startsWith('BT '));
  const bare = (l: string) => l.replace(/\((?:[^()\\]|\\.)*\)/g, '()');
  assert.ok(textLines(bodies).length >= 3);
  for (const l of textLines(bodies)) assert.match(bare(l), /^BT \/F0 [\d.]+ Tf 0 g -?[\d.]+ -?[\d.]+ Td \(\) Tj ET$/, l);
  const combOut = fill(formPdf(), { zip: ')(\\(\\' }).pdf;
  const comb = textLines(latin(combOut).slice(formPdf().length));
  assert.equal(comb.length, 5);
  for (const l of comb) assert.match(bare(l), /^BT \/F0 [\d.]+ Tf 0 g -?[\d.]+ -?[\d.]+ Td \(\) Tj ET$/, l);
  const choice = fill(formPdf({ 31: `<< ${W} /FT /Ch /Ff 262144 /T (country) /Rect [100 430 300 450] /Opt [[(us) (${'\\)'} 0 0 9 9 re f \\()]] /DA (/Helv 12 Tf 0 g) >>` }), { country: 'us' }).pdf;
  assert.match(latin(choice).slice(formPdf().length), /\\\) 0 0 9 9 re f \\\(/);
  const list = fill(formPdf({ 32: `<< ${W} /FT /Ch /Ff 2097152 /T (langs) /Rect [100 350 300 420] /Opt [(en) ((x)) (de)] /DA (/Helv 10 Tf 0 g) >>` }), { langs: ['(x)'] }).pdf;
  assert.match(latin(list).slice(formPdf().length), /\\\(x\\\)/);
});

test('a value is stored as a string that can be read back exactly, whatever it holds', () => {
  const nasty = ['a)b(c\\d', 'two\rlines', '(((', ')))', '\\', 'tab\there', 'café', '😀 emoji', 'a'.repeat(300), ' ', '/Name', '<<>>', '%comment'];
  for (const v of nasty) {
    const f = formPdf({ 12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /Ff 4096 /DA (/Helv 10 Tf 0 g) >>` });
    const out = fill(f, { notes: v }).pdf;
    assert.equal(get(out, 'notes').value, v);
    assert.equal(readForm(out).fields.length, 13);
  }
});

// ---------------------------------------------------------------- reading and writing objects


const lat = (s: string) => Buffer.from(s, 'latin1');
/** Reads one object from text through the file reader. */
const obj = (src: string): PdfObj => readDoc(build({ 1: '<< /Type /Catalog >>', 7: src })).get(7);
const str = (src: string) => [...((obj(src) as { bytes: Uint8Array }).bytes)];

test('objects are read as the format writes them: names, numbers, strings, arrays, dictionaries, references, comments', () => {
  assert.deepEqual(obj('/A#42C#2'), pname('ABC#2'));
  assert.deepEqual(obj('/Name#20With#23'), pname('Name With#'));
  assert.deepEqual(obj('/'), pname(''));
  assert.deepEqual(obj('[1 -2 3.5 .25 +7 -.5 4. true false null]'), [1, -2, 3.5, 0.25, 7, -0.5, 4, true, false, null]);
  assert.deepEqual(obj('[12 0 R 3 4 R 5 6]'), [pref(12, 0), pref(3, 4), 5, 6]);
  assert.deepEqual(obj('[5 0 X]'.replace(' X', ' 7')), [5, 0, 7]);
  assert.deepEqual(obj('[1 2 R3 4]'.replace('R3', '9')), [1, 2, 9, 4]);
  assert.deepEqual(obj('<< /A 1 /B [2] /C << /D (x) >> >>'), pdict({ A: 1, B: [2], C: pdict({ D: { kind: 'string', bytes: Uint8Array.from([120]) } }) }));
  assert.deepEqual(obj('<</A/B/C/D>>'), pdict({ A: pname('B'), C: pname('D') }));
  assert.deepEqual(obj('<< /A 1 /A 2 >>'), pdict({ A: 2 }), 'the last of a repeated key stands in this reader');
  assert.deepEqual(obj('% a comment\n [ 1 % another\r 2 ]'), [1, 2]);
  assert.deepEqual(obj('[1%x\n2]'), [1, 2]);
  assert.deepEqual(obj('[1 % comment to the end of the data'.replace('[1 ', '[1 ') + '\n]'), [1]);
  assert.deepEqual(obj('[\x00\t\n\x0c\r 1]'), [1]);
  assert.deepEqual(obj('[]'), []);
  assert.deepEqual(obj('<<>>'), pdict({}));
  assert.deepEqual(obj('[[[]]]'), [[[]]]);
});

test('object syntax errors name what went wrong', () => {
  const why = (src: string) => {
    try {
      obj(src);
    } catch (e) {
      return e instanceof FormsError ? e.message : `NOT A FormsError: ${String(e)}`;
    }
    return 'no error';
  };
  assert.equal(why('<< 1 2 >>'), 'a PDF dictionary key is not a name');
  assert.match(why('foo'), /^"foo" is not a PDF object$/);
  assert.equal(why('abcdefghijklmnopqrstuvwxyz'), '"abcdefghijklmnopqrst" is not a PDF object');
  assert.equal(why('<41 g>'), 'a hex string has other characters in it');
  assert.equal(why('(abc'), 'a string is not closed');
  assert.equal(why('(abc\\'), 'a string is not closed');
  assert.equal(why('[1 2'), '"endobj" is not a PDF object');
  assert.equal(why('<< /A 1'), '"endobj" is not a PDF object');
  assert.equal(why(')'), 'unexpected ")" in a PDF object');
  assert.equal(why('['.repeat(40)), 'PDF objects are nested too deeply');
  assert.equal(why(`${'['.repeat(34)}${']'.repeat(34)}`), 'PDF objects are nested too deeply');
  assert.equal(why(`${'['.repeat(33)}${']'.repeat(33)}`), 'no error');
  assert.equal(why(`${'<< /A '.repeat(33)}1 ${'>> '.repeat(33)}`), 'PDF objects are nested too deeply');
  assert.equal(why(`${'<< /A '.repeat(32)}1 ${'>> '.repeat(32)}`), 'no error');
});

test('strings are read with every escape, and hex strings with their spaces', () => {
  assert.deepEqual(str('(\\n\\r\\t\\b\\f\\(\\)\\\\)'), [10, 13, 9, 8, 12, 40, 41, 92]);
  assert.deepEqual(str('(\\101\\60\\7\\0000)'), [65, 48, 7, 0, 48]);
  assert.deepEqual(str('(\\12x)'), [10, 120]);
  assert.deepEqual(str('(\\8\\q)'), [56, 113]);
  assert.deepEqual(str('(\\777)'), [255]);
  assert.deepEqual(str('(\\1234)'), [83, 52]);
  assert.deepEqual(str('(\\18)'), [1, 56]);
  assert.deepEqual(str('(a\\\r\nb\\\rc\\\nd)'), [97, 98, 99, 100]);
  assert.deepEqual(str('(a(b(c)d)e)'), [97, 40, 98, 40, 99, 41, 100, 41, 101]);
  assert.deepEqual(str('()'), []);
  assert.deepEqual(str('<4 1\n4\t2 >'), [0x41, 0x42]);
  assert.deepEqual(str('<7>'), [0x70]);
  assert.deepEqual(str('<>'), []);
  assert.deepEqual(str('<aBcD>'), [0xab, 0xcd]);
});

test('objects are written so they read back, with every name and string escaped', () => {
  const s = (x: PdfObj) => serialize(x);
  assert.equal(s(null), 'null');
  assert.equal(s(true), 'true');
  assert.equal(s(false), 'false');
  assert.equal(s(7), '7');
  assert.equal(s(-7), '-7');
  assert.equal(s(1.5), '1.5');
  assert.equal(s(0.12345), '0.1235');
  assert.equal(s(2.00001), '2');
  assert.equal(s(-0.00004), '0');
  assert.throws(() => s(1e21), /too large/);
  assert.throws(() => s(-(2 ** 53)), /too large/);
  assert.equal(s(2 ** 53 - 1), '9007199254740991');
  assert.throws(() => s(Number.NaN), /must be finite/);
  assert.throws(() => s(Number.POSITIVE_INFINITY), /must be finite/);
  assert.throws(() => s([1, Number.NEGATIVE_INFINITY]), /must be finite/);
  assert.equal(s([]), '[]');
  assert.equal(s([1, [2, null], pname('x')]), '[1 [2 null] /x]');
  assert.equal(s(pref(12, 3)), '12 3 R');
  assert.equal(s(pname('Plain')), '/Plain');
  assert.equal(s(pname('A B')), '/A#20B');
  assert.equal(s(pname('#()<>[]{}/%')), '/#23#28#29#3c#3e#5b#5d#7b#7d#2f#25');
  assert.equal(s(pname('café')), '/caf#e9');
  assert.equal(s(pname('~!')), '/~!');
  assert.equal(s(pname('')), '/');
  assert.equal(s({ kind: 'string', bytes: Buffer.from('plain') }), '(plain)');
  assert.equal(s({ kind: 'string', bytes: Buffer.from('a(b)c\\d') }), '(a\\(b\\)c\\\\d)');
  assert.equal(s({ kind: 'string', bytes: Buffer.from([0x20, 0x7e]) }), '( ~)');
  assert.equal(s({ kind: 'string', bytes: Buffer.from([0x1f]) }), '<1F>');
  assert.equal(s({ kind: 'string', bytes: Buffer.from([0x7f]) }), '<7F>');
  assert.equal(s({ kind: 'string', bytes: Buffer.from([0x41, 0x0d]) }), '<410D>');
  assert.equal(s({ kind: 'string', bytes: Buffer.from([0x0a]) }), '<0A>');
  assert.equal(s({ kind: 'string', bytes: Buffer.alloc(0) }), '()');
  assert.equal(s(pdict({})), '<<>>');
  assert.equal(s(pdict({ A: 1, 'B C': [pname('d')] })), '<</A 1 /B#20C [/d]>>');
  for (const text of ['a)b(c\\d', '\r\n', 'é€', '/N#', '']) {
    assert.equal(textOf(obj(serialize(textString(text)))), text);
  }
  for (const n of ['A B', '#', 'x/y', '(z)', 'plain', 'é']) assert.deepEqual(obj(serialize(pname(n))), pname(n));
});

test('text strings: plain ASCII stays plain, anything else is UTF-16 with a byte-order mark, and both read back', () => {
  assert.deepEqual([...textString('abc').bytes], [97, 98, 99]);
  assert.deepEqual([...textString('').bytes], []);
  assert.deepEqual([...textString(' ~').bytes], [0x20, 0x7e]);
  assert.deepEqual([...textString('é').bytes], [0xfe, 0xff, 0x00, 0xe9]);
  assert.deepEqual([...textString('a\n').bytes], [0xfe, 0xff, 0x00, 0x61, 0x00, 0x0a]);
  assert.deepEqual([...textString('\x7f').bytes], [0xfe, 0xff, 0x00, 0x7f]);
  assert.deepEqual([...textString('\x1f').bytes], [0xfe, 0xff, 0x00, 0x1f]);
  assert.deepEqual([...textString('\u{1f600}').bytes], [0xfe, 0xff, 0xd8, 0x3d, 0xde, 0x00]);
  assert.equal(textOf(textString('\u{1f600} ok')), '\u{1f600} ok');
  assert.equal(textOf({ kind: 'string', bytes: Buffer.from([0xe9]) }), 'é');
  assert.equal(textOf({ kind: 'string', bytes: Buffer.from([0xfe, 0x41]) }), 'þA');
  assert.equal(textOf({ kind: 'string', bytes: Buffer.from([0xff, 0xfe, 0x41]) }), 'ÿþA');
  assert.equal(textOf({ kind: 'string', bytes: Buffer.from([0xfe, 0xff]) }), '');
  assert.equal(textOf(null), null);
  assert.equal(textOf(pname('x')), null);
  assert.equal(textOf(undefined), null);
  assert.equal(textOf(5), null);
});

// ---------------------------------------------------------------- cross-reference sections and streams

/** An xref-stream file with object bodies, optionally compressed, and rows described as [type, a, b]. */
function streamFile(parts: { objs: Record<number, string>; rows: (offsets: Record<number, number>, xoff: number) => number[][]; dict: string; deflate?: boolean; predictor?: boolean }): Buffer {
  let out = Buffer.from('%PDF-1.5\n', 'latin1');
  const offs: Record<number, number> = {};
  for (const n of Object.keys(parts.objs).map(Number)) {
    offs[n] = out.length;
    out = Buffer.concat([out, Buffer.from(`${n} 0 obj\n${parts.objs[n]}\nendobj\n`, 'latin1')]);
  }
  const xnum = Math.max(...Object.keys(parts.objs).map(Number)) + 1;
  const xoff = out.length;
  const rows = parts.rows(offs, xoff);
  const plain = Buffer.from(rows.flatMap(([t, a, b]) => [t!, (a! >> 24) & 255, (a! >> 16) & 255, (a! >> 8) & 255, a! & 255, b!]));
  let data = plain;
  let extra = '';
  if (parts.predictor) {
    const w = 6;
    const filtered: number[] = [];
    for (let r = 0; r < rows.length; r++) {
      filtered.push(2);
      for (let i = 0; i < w; i++) filtered.push((plain[r * w + i]! - (r ? plain[(r - 1) * w + i]! : 0)) & 255);
    }
    data = Buffer.from(filtered);
    extra = '/DecodeParms << /Predictor 12 /Columns 6 >>';
  }
  if (parts.deflate) {
    data = deflateSync(data);
    extra = `/Filter /FlateDecode ${extra}`;
  }
  return Buffer.concat([out, Buffer.from(`${xnum} 0 obj\n<< /Type /XRef /W [1 4 1] ${parts.dict} ${extra} /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
}

test('a cross-reference stream: compressed, predicted, with Index sections, free and compressed entries, and hybrid files', () => {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] /Count 0 >>', 5: '(five)' };
  const rows = (o: Record<number, number>, x: number) => [[0, 0, 255], [1, o[1]!, 0], [1, o[2]!, 0], [0, 0, 0], [0, 0, 0], [1, o[5]!, 0], [1, x, 0]];
  for (const [deflate, predictor] of [[false, false], [true, false], [true, true]] as const) {
    const d = readDoc(streamFile({ objs, rows, dict: '/Size 7 /Root 1 0 R', deflate, predictor }));
    assert.equal(d.usesXrefStream, true);
    assert.deepEqual([...d.entries.keys()].sort(), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(textOf(d.get(5)), 'five', `${deflate} ${predictor}`);
    assert.deepEqual(d.get(3), null);
    assert.deepEqual(d.entries.get(0), { type: 1, a: -1, b: 255 });
    assert.deepEqual(d.entries.get(3), { type: 1, a: -1, b: 0 });
  }
  // an Index: only the listed ranges are described
  const idx = readDoc(streamFile({ objs, rows: (o) => [[1, o[1]!, 0], [1, o[2]!, 0], [1, o[5]!, 0]], dict: '/Size 6 /Index [1 2 5 1] /Root 1 0 R' }));
  assert.deepEqual([...idx.entries.keys()], [1, 2, 5]);
  assert.equal(textOf(idx.get(5)), 'five');
  // the type column may be absent (width 0): every entry is then of type 1
  const noType = Buffer.from(latin(streamFile({ objs, rows: (o) => [[1, o[1]!, 0], [1, o[2]!, 0]], dict: '/Size 3 /Root 1 0 R' })).replace('/W [1 4 1]', '/W [0 4 1]'), 'latin1');
  void noType;
  const bad = (w: string) => Buffer.from(latin(streamFile({ objs, rows: (o) => [[1, o[1]!, 0]], dict: '/Size 2 /Root 1 0 R' })).replace('/W [1 4 1]', `/W ${w}`), 'latin1');
  for (const w of ['[1 4]', '[1 4 1 1]', '[1 9 1]', '[-1 4 1]', '[(a) 4 1]', '5']) assert.throws(() => readDoc(bad(w)), /bad field widths/, w);
  assert.throws(() => readDoc(streamFile({ objs, rows: () => [[1, 0, 0]], dict: '/Size 3 /Root 1 0 R' })), /cut short/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0 /Root 1 0 R' })).replace('/Type /XRef', '/Type /Other'), 'latin1')), /neither a table nor a stream/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0 /Root 1 0 R' })).replace('/Type /XRef', '/Foo /XRef'), 'latin1')), /neither a table nor a stream/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0 /Root 1 0 R' })).replace('\nstream\n', '\nstreem\n'), 'latin1')), /has no data/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0 /Root 1 0 R' })).replace('/Root 1 0 R', '/Root 1 0 R /Encrypt 3 0 R'), 'latin1')), /encrypted/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0' })), 'latin1')), /no document catalog/);
  assert.throws(() => readDoc(Buffer.from(latin(streamFile({ objs, rows: () => [], dict: '/Size 0 /Root 1 0 R' })).replace(/startxref\n\d+/, 'startxref\n0'), 'latin1')), FormsError);
});

test('streams that cannot be read say why: stacked filters, other filters, bad predictors, broken data, lengths that lie', () => {
  const file = (extra: string, data: Buffer, n = 1) => streamFile({ objs: { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] /Count 0 >>' }, rows: (o, x) => [[0, 0, 0], [1, o[1]!, 0], [1, o[2]!, 0], [1, x, 0]], dict: `/Size 4 /Root 1 0 R ${extra}` })
    ? Buffer.concat([streamFile({ objs: { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] /Count 0 >>' }, rows: (o, x) => [[0, 0, 0], [1, o[1]!, 0], [1, o[2]!, 0], [1, x, 0]], dict: `/Size 4 /Root 1 0 R` })]).subarray(0, 0)
    : data;
  void file;
  const mk = (filterText: string, rawRows: Buffer, lengthText?: string) => {
    let out = Buffer.from('%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n', 'latin1');
    const xoff = out.length;
    out = Buffer.concat([out, Buffer.from(`3 0 obj\n<< /Type /XRef /W [1 4 1] /Size 4 /Root 1 0 R ${filterText} /Length ${lengthText ?? rawRows.length} >>\nstream\n`, 'latin1'), rawRows, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
    return out;
  };
  const rows = Buffer.from([0, 0, 0, 0, 0, 255, 1, 0, 0, 0, 9, 0, 1, 0, 0, 0, 80, 0, 1, 0, 0, 0, 200, 0]);
  assert.throws(() => readDoc(mk('/Filter [/FlateDecode /FlateDecode]', deflateSync(deflateSync(rows)))), /stacked stream filters/);
  assert.throws(() => readDoc(mk('/Filter /LZWDecode', rows)), /only Flate-compressed streams are read/);
  assert.throws(() => readDoc(mk('/Filter [/ASCIIHexDecode]', rows)), /only Flate/);
  assert.throws(() => readDoc(mk('/Filter 5', rows)), /only Flate/);
  assert.throws(() => readDoc(mk('/Filter /FlateDecode', Buffer.from('this is not deflate data at all'))), /damaged or too large/);
  assert.throws(() => readDoc(mk('/Filter /FlateDecode /DecodeParms << /Predictor 2 >>', deflateSync(rows))), /predictor that is not supported/);
  assert.throws(() => readDoc(mk('/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 0 >>', deflateSync(rows))), /impossible parameters/);
  assert.throws(() => readDoc(mk('/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 6 >>', deflateSync(Buffer.from([9, 1, 2, 3, 4, 5, 6])))), /unknown predictor/);
  // an array of one filter, one parameter dictionary, and the short names
  const ok = mk('/Filter [/Fl] /DecodeParms [<< /Predictor 1 >>]', deflateSync(rows));
  assert.equal(readDoc(ok).entries.size, 4);
  // a wrong /Length is not trusted: the stream is read to its end
  assert.equal(readDoc(mk('', rows, '3')).entries.size, 4);
  assert.equal(readDoc(mk('', rows, '9999')).entries.size, 4);
  assert.equal(readDoc(mk('', rows, '-5')).entries.size, 4);
  assert.throws(() => readDoc(Buffer.from(latin(mk('', rows, '3')).replace('endstream', 'endstrea'), 'latin1')), /stream has no end/);
});

test('object streams: compressed objects are found by number, a header that lies is refused', () => {
  const inner = '<< /Type /Catalog /Pages 2 0 R >> << /Type /Pages /Kids [] /Count 0 >> (hello)';
  const head = `1 0 2 ${'<< /Type /Catalog /Pages 2 0 R >> '.length} 9 ${'<< /Type /Catalog /Pages 2 0 R >> << /Type /Pages /Kids [] /Count 0 >> '.length} `;
  const body = head + inner;
  const mk = (stmDict: string, data = body) => streamFile({
    objs: { 4: `<< /Type /ObjStm ${stmDict} /Length ${Buffer.byteLength(data)} >>\nstream\n${data}\nendstream` },
    rows: (o, x) => [[0, 0, 255], [2, 4, 0], [2, 4, 1], [0, 0, 0], [1, o[4]!, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [2, 4, 2], [1, x, 0]],
    dict: '/Size 11 /Root 1 0 R',
  });
  const d = readDoc(mk(`/N 3 /First ${head.length}`));
  assert.equal(textOf(d.get(9)), 'hello');
  assert.ok(isDictLike(d.get(1)));
  assert.equal(d.get(7), null);
  assert.equal(d.get(3), null);
  assert.deepEqual(readForm(mk(`/N 3 /First ${head.length}`)).fields, []);
  assert.throws(() => readDoc(mk(`/N 3 /First ${head.length} /Filter /LZWDecode`)).get(9), /only Flate/);
  assert.throws(() => readDoc(mk(`/N -1 /First ${head.length}`)).get(9), /header is not valid/);
  assert.throws(() => readDoc(mk(`/N 1000001 /First ${head.length}`)).get(9), /header is not valid/);
  assert.throws(() => readDoc(mk('/N 3 /First -4')).get(9), /header is not valid/);
  assert.throws(() => readDoc(mk('/N 3')).get(9), FormsError);
  assert.equal(textOf(readDoc(mk(`/N 3 /First ${head.length}`)).get(9)), 'hello', 'asked again, it comes from the cache');
  assert.throws(() => readDoc(Buffer.from(latin(mk(`/N 3 /First ${head.length}`)).replace('\nstream\n1 0 2', '\nstreem\n1 0 2'), 'latin1')).get(9), /has no data/);
  const missing = streamFile({ objs: { 1: '<< /Type /Catalog >>' }, rows: (o, x) => [[0, 0, 255], [1, o[1]!, 0], [2, 8, 0], [1, x, 0]], dict: '/Size 4 /Root 1 0 R' });
  assert.throws(() => readDoc(missing).get(2), /object stream 8 is missing/);
  const notDict = streamFile({ objs: { 1: '<< /Type /Catalog >>', 4: '(not a stream)' }, rows: (o, x) => [[0, 0, 255], [1, o[1]!, 0], [2, 4, 0], [0, 0, 0], [1, o[4]!, 0], [1, x, 0]], dict: '/Size 6 /Root 1 0 R' });
  assert.throws(() => readDoc(notDict).get(2), /object stream 4 is missing/);
});

function isDictLike(o: PdfObj): boolean {
  return typeof o === 'object' && o !== null && !Array.isArray(o) && o.kind === 'dict';
}

test('a classic cross-reference table: subsections, free entries, hybrid files, Prev chains, and entries that are not valid', () => {
  const objs = ['%PDF-1.4\n', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n', '3 0 obj\n(three)\nendobj\n', '4 0 obj\n(four)\nendobj\n'];
  let at = 0;
  const off: number[] = [];
  for (const o of objs) {
    off.push(at);
    at += o.length;
  }
  const e = (o: number, g: number, k: string) => `${String(o).padStart(10, '0')} ${String(g).padStart(5, '0')} ${k} \n`;
  const make = (table: string, trailer = '<< /Size 5 /Root 1 0 R >>') => lat(`${objs.join('')}xref\n${table}trailer\n${trailer}\nstartxref\n${at}\n%%EOF\n`);
  const whole = make(`0 5\n${e(0, 65535, 'f')}${e(off[1]!, 0, 'n')}${e(off[2]!, 0, 'n')}${e(off[3]!, 0, 'n')}${e(off[4]!, 2, 'n')}`);
  const d = readDoc(whole);
  assert.equal(d.usesXrefStream, false);
  assert.equal(textOf(d.get(3)), 'three');
  assert.deepEqual(d.entries.get(4), { type: 1, a: off[4], b: 2 });
  assert.deepEqual(d.entries.get(0), { type: 1, a: -1, b: 65535 });
  assert.equal(d.get(0), null);
  assert.deepEqual(d.lastXref, at);
  const split = readDoc(make(`0 2\n${e(0, 65535, 'f')}${e(off[1]!, 0, 'n')}2 3\n${e(off[2]!, 0, 'n')}${e(off[3]!, 0, 'n')}${e(0, 1, 'f')}`));
  assert.equal(textOf(split.get(3)), 'three');
  assert.equal(split.get(4), null, 'a free entry hides the object');
  assert.deepEqual(split.entries.get(4), { type: 1, a: -1, b: 1 });
  const dupe = readDoc(make(`0 1\n${e(0, 65535, 'f')}1 4\n${e(off[1]!, 0, 'n')}${e(off[2]!, 0, 'n')}${e(off[3]!, 0, 'n')}${e(off[4]!, 0, 'n')}3 1\n${e(off[4]!, 0, 'n')}`));
  assert.equal(textOf(dupe.get(3)), 'three', 'the first entry for a number stands');
  const bad = (table: string) => assert.throws(() => readDoc(make(table)), /cross-reference entry is not valid/, table);
  bad(`0 1\n0000000000 65535 x \n`);
  bad(`0 1\n000000000 65535 f \n`);
  bad(`0 1\n0000000000 6553 f \n`);
  bad(`0 1\n00000000000 65535 f \n`);
  bad(`0 1\n0000000000 655350 f \n`);
  bad(`0 1\n00000000a0 65535 f \n`);
  bad(`0 1\n0000000000 6553a f \n`);
  assert.throws(() => readDoc(make('x 1\n')), /subsection is not valid/);
  assert.throws(() => readDoc(make('0 y\n')), /subsection is not valid/);
  assert.throws(() => readDoc(make('1.5 1\n')), /subsection is not valid/);
  assert.throws(() => readDoc(make('0 -1\n')), /subsection is not valid/);
  assert.throws(() => readDoc(make('0 10000001\n')), /subsection is not valid/);
  assert.equal(readDoc(make('0 0\n1 0\n')).entries.size, 0);
  assert.throws(() => readDoc(make('0 0\n', '(x)')), /trailer is not a dictionary/);
  assert.throws(() => readDoc(make('0 0\n', '<< /Size 5 >>')), /no document catalog/);
  assert.throws(() => readDoc(make('0 0\n', '<< /Root (x) >>')), /no document catalog/);
  assert.throws(() => readDoc(make('0 0\n', '<< /Root 1 0 R /Encrypt << >> >>')), /encrypted/);
  // /Prev: the newer section's entry wins, and the older fills in what is not there
  const upd = '3 0 obj\n(THREE)\nendobj\n';
  const base = whole.toString('latin1');
  const newOff = base.length;
  const withPrev = lat(`${base}${upd}xref\n3 1\n${e(newOff, 0, 'n')}trailer\n<< /Size 5 /Root 1 0 R /Prev ${at} >>\nstartxref\n${newOff + upd.length}\n%%EOF\n`);
  const p = readDoc(withPrev);
  assert.equal(textOf(p.get(3)), 'THREE');
  assert.equal(textOf(p.get(4)), 'four');
  assert.equal(p.lastXref, newOff + upd.length);
  assert.throws(() => readDoc(lat(`${base}${upd}xref\n3 1\n${e(newOff, 0, 'n')}trailer\n<< /Size 5 /Root 1 0 R /Prev ${newOff + upd.length} >>\nstartxref\n${newOff + upd.length}\n%%EOF\n`)), /sections loop/);
  assert.throws(() => readDoc(lat(`${base}${upd}xref\n3 1\n${e(newOff, 0, 'n')}trailer\n<< /Size 5 /Root 1 0 R /Prev 99999999 >>\nstartxref\n${newOff + upd.length}\n%%EOF\n`)), /outside the file/);
  assert.throws(() => readDoc(lat(`${base}${upd}xref\n3 1\n${e(newOff, 0, 'n')}trailer\n<< /Size 5 /Root 1 0 R /Prev 3 >>\nstartxref\n${newOff + upd.length}\n%%EOF\n`)), /no object where the cross-reference says/);
  assert.throws(() => readDoc(lat('%PDF-1.4\nstartxref\nx\n%%EOF')), /no startxref/);
  assert.throws(() => readDoc(lat('%PDF-1.4 and some text without the keyword at all, so it is long enough')), /no startxref/);
  assert.throws(() => readDoc(lat('too short')), /not a PDF/);
  assert.throws(() => readDoc(lat(`${'x'.repeat(1030)}%PDF-1.4\nstartxref\n0\n%%EOF`)), /not a PDF/);
  assert.throws(() => readDoc(lat('%PDF-1.4\nstartxref\n999999999999\n%%EOF')), /outside the file|no object where/);
  assert.throws(() => readDoc(lat(`${base}${upd}xref\n0 0\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${'9'.repeat(13)}\n%%EOF\n`)), FormsError);
  // object lookups say when the table points at the wrong thing
  const wrong = lat(whole.toString('latin1').replace(e(off[3]!, 0, 'n'), e(off[4]!, 0, 'n')));
  assert.throws(() => readDoc(wrong).get(3), /object 3 is not where the cross-reference says/);
  // a hybrid file: the table's trailer names a stream that holds more entries
  const hy = streamFile({ objs: { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] /Count 0 >>', 6: '(six)' }, rows: (o, x) => [[0, 0, 255], [1, o[1]!, 0], [1, o[2]!, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [1, o[6]!, 0], [1, x, 0]], dict: '/Size 8 /Root 1 0 R' });
  const stmAt = latin(hy).lastIndexOf('7 0 obj');
  const pre = latin(hy).slice(0, latin(hy).indexOf('startxref'));
  const hybrid = lat(`${pre}xref\n0 0\ntrailer\n<< /Size 8 /Root 1 0 R /XRefStm ${stmAt} >>\nstartxref\n${pre.length}\n%%EOF\n`);
  const hd = readDoc(hybrid);
  assert.equal(textOf(hd.get(6)), 'six');
  assert.equal(hd.usesXrefStream, false);
});

// ---------------------------------------------------------------- the update that is appended

/** Every object of an update, found by its "n g obj" header in the bytes after the original. */
const appended = (out: Uint8Array, original: Uint8Array) => latin(out).slice(original.length);

test('an update is appended whole: new objects at the offsets the table gives, consecutive numbers in one subsection, the old trailer entries carried', () => {
  const src = formPdf();
  const out = fill(src, { name: 'Ada', zip: '12345' }).pdf;
  assert.deepEqual(Buffer.from(out).subarray(0, src.length), src);
  const tail = appended(out, src);
  assert.ok(tail.startsWith('10 0 obj\n'), 'the original ended with a line end, so none is added');
  const m = /xref\n([\s\S]*?)trailer\n(<<[\s\S]*?>>)\nstartxref\n(\d+)\n%%EOF\n$/.exec(tail)!;
  assert.ok(m);
  assert.equal(Number(m[3]), src.length + tail.indexOf('xref\n'));
  const subsections = [...m[1]!.matchAll(/^(\d+) (\d+)\n((?:\d{10} \d{5} n \n)+)/gm)];
  const nums = subsections.flatMap((s) => Array.from({ length: Number(s[2]) }, (_, i) => Number(s[1]) + i));
  assert.deepEqual(nums, [...nums].sort((a, b) => a - b));
  assert.ok(subsections.length >= 2, 'object 10 and 11 are consecutive, the new streams are far past them');
  assert.deepEqual(subsections[0]!.slice(1, 3), ['10', '2']);
  const lines = subsections.flatMap((s) => s[3]!.trim().split('\n'));
  lines.forEach((l, i) => {
    const at = Number(l.slice(0, 10));
    assert.equal(latin(out).slice(at, at + `${nums[i]} 0 obj`.length), `${nums[i]} 0 obj`, `object ${nums[i]}`);
    assert.equal(l.slice(11, 16), '00000');
  });
  assert.match(m[2]!, /^<<\/Size \d+ \/Prev \d+ \/Root 1 0 R>>$/);
  assert.equal(Number(/\/Prev (\d+)/.exec(m[2]!)![1]), readDoc(src).lastXref);
  assert.equal(Number(/\/Size (\d+)/.exec(m[2]!)![1]), Math.max(...nums) + 1);
  // a file that does not end in a line end gets one first
  const noEol = Buffer.from(latin(src).replace(/\n$/, ''), 'latin1');
  assert.equal(readDoc(noEol).entries.size, readDoc(src).entries.size);
  const o2 = fill(noEol, { name: 'Ada' }).pdf;
  assert.ok(appended(o2, noEol).startsWith('\n10 0 obj\n'));
  const crEnd = Buffer.from(latin(src).replace(/\n$/, '\r'), 'latin1');
  assert.ok(appended(fill(crEnd, { name: 'Ada' }).pdf, crEnd).startsWith('10 0 obj\n'), 'a carriage return is a line end too');
  assert.equal(get(o2, 'name').value, 'Ada');
});

test('Info and ID are carried into the update, and nothing else from the trailer', () => {
  const src = Buffer.from(latin(formPdf()).replace('/Root 1 0 R', '/Root 1 0 R /Info 5 0 R /ID [<AA> <BB>] /Other 7'), 'latin1');
  const tail = appended(fill(src, { name: 'Ada' }).pdf, src);
  const tr = /trailer\n(<<[^\n]*>>)/.exec(tail)![1]!;
  assert.match(tr, /\/Root 1 0 R/);
  assert.match(tr, /\/Info 5 0 R/);
  assert.match(tr, /\/ID \[<AA> <BB>\]/);
  assert.ok(!/Other/.test(tr));
  const plain = /trailer\n(<<[^\n]*>>)/.exec(appended(fill(formPdf(), { name: 'Ada' }).pdf, formPdf()))![1]!;
  assert.ok(!/Info|ID/.test(plain));
});

test('an update to a stream-style file: one row per object, index ranges for runs, the table itself last', () => {
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /Helv 5 0 R >> >> >> >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [4 0 R] >>',
    4: `<< ${W} /FT /Tx /T (t) /Rect [10 10 150 30] /DA (/Helv 12 Tf 0 g) >>`,
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  };
  const src = streamFile({ objs, rows: (o, x) => [[0, 0, 255], [1, o[1]!, 0], [1, o[2]!, 0], [1, o[3]!, 0], [1, o[4]!, 0], [1, o[5]!, 0], [1, x, 0]], dict: '/Size 7 /Root 1 0 R /ID [<AA> <BB>]' });
  const out = fill(src, { t: 'v' }).pdf;
  const tail = appended(out, src);
  const head = /^(\d+) 0 obj\n<<([^\n]*)>>\nstream\n/m;
  const xr = /(\d+) 0 obj\n<<\/Type \/XRef ([^\n]*)>>\nstream\n/.exec(tail)!;
  assert.ok(xr);
  const dictText = xr[2]!;
  assert.match(dictText, /\/Size 10 /, 'the field is 4, the drawing is 8 (7 was never used), the table is 9, and Size is one past that');
  assert.match(dictText, /\/W \[1 4 2\]/);
  assert.match(dictText, /\/Index \[4 1 8 2\]/);
  assert.match(dictText, /\/Prev \d+/);
  assert.match(dictText, /\/Root 1 0 R/);
  assert.match(dictText, /\/ID \[<AA> <BB>\]/);
  void head;
  const d = readDoc(out);
  assert.equal(d.usesXrefStream, true);
  assert.equal(textOf(((d.get(4) as { entries: Map<string, PdfObj> }).entries.get('V'))), 'v');
  for (const n of [4, 8, 9]) {
    const e = d.entries.get(n)!;
    assert.equal(latin(out).slice(e.a, e.a + `${n} 0 obj`.length), `${n} 0 obj`, `object ${n}`);
  }
  assert.equal(d.lastXref, latin(out).lastIndexOf('9 0 obj'));
  assert.equal(get(out, 't').value, 'v');
  const again = fill(out, { t: 'w' }).pdf;
  assert.equal(get(again, 't').value, 'w');
  assert.equal(readDoc(again).entries.get(4)!.b, 0);
});

test('an object keeps its generation number when it is rewritten, and the table says so', () => {
  const src = formPdf();
  const gen3 = Buffer.from(latin(src).replace(/(\d{10}) 00000 n \n(\d{10}) 00000 n \n/, '$1 00000 n \n$2 00000 n \n'), 'latin1');
  const off10 = latin(src).indexOf('\n10 0 obj') + 1;
  const bumped = Buffer.from(latin(src).replace(`${String(off10).padStart(10, '0')} 00000 n`, `${String(off10).padStart(10, '0')} 00007 n`).replace('\n10 0 obj\n', '\n10 7 obj\n'), 'latin1');
  void gen3;
  const out = fill(bumped, { name: 'Ada' }).pdf;
  const tail = appended(out, bumped);
  assert.ok(tail.startsWith('10 7 obj\n'));
  assert.match(tail, /\n\d{10} 00007 n \n/);
  assert.equal(get(out, 'name').value, 'Ada');
});

// ---------------------------------------------------------------- appearances

/** The text of the appearance stream that the widget of a field now shows. */
function appearance(out: Uint8Array, fieldName: string, which = 0): { dict: string; data: string } {
  const f = get(out, fieldName);
  const doc = readDoc(out);
  const w = doc.get(f.widgets[which]!.object) as { entries: Map<string, PdfObj> };
  const ap = doc.resolve(w.entries.get('AP')) as { entries: Map<string, PdfObj> };
  const nObj = ap.entries.get('N')!;
  const n = (nObj as { num: number }).num;
  const text = latin(out);
  const at = text.lastIndexOf(`\n${n} 0 obj\n`);
  const m = /^(<<[\s\S]*?>>)\nstream\n([\s\S]*?)\nendstream/.exec(text.slice(at + `\n${n} 0 obj\n`.length))!;
  return { dict: m[1]!, data: m[2]! };
}
const r4 = (n: number) => String(Math.round(n * 1e4) / 1e4);

test('a single-line text appearance: where the text sits for each alignment, and the frame from the field\'s own colours', () => {
  const left = appearance(fill(formPdf(), { name: 'Ada' }).pdf, 'name');
  assert.equal(left.data, ['/Tx BMC', 'q', '1 1 198 18 re W n', `BT /F0 12 Tf 0 g 2 ${r4((20 - 0.72 * 12) / 2)} Td (Ada) Tj ET`, 'Q', 'EMC'].join('\n'));
  assert.match(left.dict, /^<<\/Type \/XObject \/Subtype \/Form \/BBox \[0 0 200 20\] \/Resources <<\/Font <<\/F0 <<\/Type \/Font \/Subtype \/Type1 \/BaseFont \/Helvetica \/Encoding \/WinAnsiEncoding>>>>>> \/Length \d+>>$/);
  const tw = helvWidth('Ada', 12);
  const centre = appearance(fill(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 20 /DA (/Helv 12 Tf 0 g) /Q 1 >>` }), { name: 'Ada' }).pdf, 'name');
  assert.match(centre.data, new RegExp(`Td \\(Ada\\) Tj ET`));
  assert.ok(centre.data.includes(` ${r4((200 - tw) / 2)} ${r4((20 - 8.64) / 2)} Td `), centre.data);
  const right = appearance(fill(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 20 /DA (/Helv 12 Tf 0 g) /Q 2 >>` }), { name: 'Ada' }).pdf, 'name');
  assert.ok(right.data.includes(` ${r4(200 - 2 - tw)} ${r4((20 - 8.64) / 2)} Td `), right.data);
  const framed = appearance(fill(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /DA (/Helv 12 Tf 0 g) /MK << /BG [0.5] /BC [1 0 0] >> >>` }), { name: 'Ada' }).pdf, 'name');
  assert.ok(framed.data.startsWith('q 0.5 g 0 0 200 20 re f Q\nq 1 0 0 RG 1 w 0.5 0.5 199 19 re S Q\n/Tx BMC'), framed.data);
  const rgb = appearance(fill(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /DA (/Helv 12 Tf 0 g) /MK << /BG [1 0.5 0] /BC [0.25] >> >>` }), { name: 'Ada' }).pdf, 'name');
  assert.ok(rgb.data.startsWith('q 1 0.5 0 rg 0 0 200 20 re f Q\nq 0.25 G 1 w 0.5 0.5 199 19 re S Q\n'), rgb.data);
  for (const bad of ['[0.5 0.5]', '[]', '[0 0 0 0]', '[(a)]', '5']) {
    const o = appearance(fill(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /DA (/Helv 12 Tf 0 g) /MK << /BG ${bad} >> >>` }), { name: 'Ada' }).pdf, 'name');
    assert.ok(o.data.startsWith('/Tx BMC'), bad);
  }
  assert.ok(appearance(fill(formPdf(), { name: '' }).pdf, 'name').data === ['/Tx BMC', 'q', '1 1 198 18 re W n', 'Q', 'EMC'].join('\n'), 'an empty value draws nothing');
  const hole = appearance(fill(formPdf({ 13: `<< ${W} /FT /Tx /T (ref) /Rect [100 530 300 550] /MK << /BG [1 1 1] >> >>` }), { ref: 'x' }).pdf, 'ref');
  assert.ok(hole.data.includes('q 1 1 1 rg 0 0 200 20 re f Q'));
});

test('a text size of zero is chosen to fit: the largest of 12 or the height less 4, shrinking by halves until the text fits the width', () => {
  const field = (da: string, rect: string, extra = '') => formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [${rect}] ${da} ${extra} >>` });
  const size = (b: Uint8Array) => Number(/\/F0 ([\d.]+) Tf/.exec(appearance(b, 'name').data)![1]);
  assert.equal(size(fill(field('/DA (/Helv 0 Tf 0 g)', '100 700 300 720'), { name: 'Ada' }).pdf), 12);
  assert.equal(size(fill(field('/DA (/Helv 0 Tf 0 g)', '100 700 300 710'), { name: 'Ada' }).pdf), 6);
  assert.equal(size(fill(field('/DA (/Helv 0 Tf 0 g)', '100 700 300 706'), { name: 'Ada' }).pdf), 4);
  assert.equal(size(fill(field('', '100 700 300 720'), { name: 'Ada' }).pdf), 12, 'with no DA at all');
  assert.equal(size(fill(field('/DA (/Helv 9 Tf 0 g)', '100 700 300 720'), { name: 'Ada' }).pdf), 9);
  assert.equal(size(fill(field('/DA (/Helv 9.5 Tf 0 g)', '100 700 300 720'), { name: 'Ada' }).pdf), 9.5);
  assert.equal(size(fill(field('/DA (/Helv -3 Tf 0 g)', '100 700 300 720'), { name: 'Ada' }).pdf), 12, 'a negative size is no size');
  const long = 'Wide text that will not fit across a narrow box';
  const s = size(fill(field('/DA (/Helv 0 Tf 0 g)', '100 700 160 720'), { name: long }).pdf);
  assert.ok(s < 12 && s >= 4);
  assert.ok(helvWidth(long, s) <= 60 - 4 || s === 4);
  assert.ok(helvWidth(long, s + 0.5) > 60 - 4, 'and one step bigger would not fit');
  assert.equal(s % 0.5, 0);
  const big = size(fill(field('/DA (/Helv 30 Tf 0 g)', '100 700 160 720'), { name: long }).pdf);
  assert.equal(big, 30, 'a size that is set is never shrunk');
  const inherited = formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] >>` });
  assert.equal(size(fill(inherited, { name: 'Ada' }).pdf), 12, 'the form-level DA says 0, which is automatic');
  assert.equal(size(fill(Buffer.from(latin(formPdf()).replace(' /DA (/Helv 0 Tf 0 g) >> >>', ' /DA (/Helv 8 Tf 0 g) >> >>'), 'latin1'), { name: 'Ada' }).pdf), 12, 'the widget\'s own DA wins');
});

test('comb, multiline and password appearances: one cell per character, wrapped lines from the top, bullets', () => {
  const zip = appearance(fill(formPdf(), { zip: '123' }).pdf, 'zip').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.equal(zip.length, 3);
  const cell = 100 / 5;
  ['1', '2', '3'].forEach((ch, i) => assert.equal(zip[i], `BT /F0 12 Tf 0 g ${r4(cell * i + (cell - helvWidth(ch, 12)) / 2)} ${r4((20 - 0.72 * 12) / 2)} Td (${ch}) Tj ET`));
  const full = appearance(fill(formPdf(), { zip: '12345' }).pdf, 'zip').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.equal(full.length, 5);
  const notes = appearance(fill(formPdf(), { notes: 'one\ntwo\r\nthree\rfour\n\nsix' }).pdf, 'notes').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.equal(notes.length, 6);
  assert.equal(notes[0], `BT /F0 10 Tf 0 g 2 ${r4(80 - 2 - 10 * 1 * 1.15 + 10 * 0.15)} Td (one) Tj ET`);
  assert.equal(notes[1], `BT /F0 10 Tf 0 g 2 ${r4(80 - 2 - 10 * 2 * 1.15 + 10 * 0.15)} Td (two) Tj ET`);
  assert.equal(notes[3], `BT /F0 10 Tf 0 g 2 ${r4(80 - 2 - 10 * 4 * 1.15 + 10 * 0.15)} Td (four) Tj ET`);
  assert.equal(notes[4], `BT /F0 10 Tf 0 g 2 ${r4(80 - 2 - 10 * 5 * 1.15 + 10 * 0.15)} Td () Tj ET`);
  assert.equal(notes[5], `BT /F0 10 Tf 0 g 2 ${r4(80 - 2 - 10 * 6 * 1.15 + 10 * 0.15)} Td (six) Tj ET`);
  // lines past the bottom of the box are not drawn
  const many = appearance(fill(formPdf(), { notes: Array.from({ length: 40 }, (_, i) => `l${i}`).join('\n') }).pdf, 'notes').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.ok(many.length < 40 && many.length >= 6);
  const wide = appearance(fill(formPdf(), { notes: 'word '.repeat(60) }).pdf, 'notes').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.ok(wide.length > 1);
  for (const l of wide) assert.ok(helvWidth(/\((.*)\) Tj/.exec(l)![1]!, 10) <= 200 - 4 + 1e-6);
  const centred = appearance(fill(formPdf({ 12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /Ff 4096 /DA (/Helv 10 Tf 0 g) /Q 1 >>` }), { notes: 'abc' }).pdf, 'notes').data;
  assert.ok(centred.includes(` ${r4((200 - helvWidth('abc', 10)) / 2)} ${r4(80 - 2 - 11.5 + 1.5)} Td `), centred);
  const righted = appearance(fill(formPdf({ 12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /Ff 4096 /DA (/Helv 10 Tf 0 g) /Q 2 >>` }), { notes: 'abc' }).pdf, 'notes').data;
  assert.ok(righted.includes(` ${r4(200 - 2 - helvWidth('abc', 10))} `), righted);
  const pin = appearance(fill(formPdf(), { pin: 'secret' }).pdf, 'pin').data;
  assert.ok(pin.includes('(******) Tj'), pin);
  assert.ok(!pin.includes('secret'));
  assert.equal(get(fill(formPdf(), { pin: 'secret' }).pdf, 'pin').value, 'secret');
  assert.ok(appearance(fill(formPdf(), { pin: 'a\u{1f600}b' }).pdf, 'pin').data.includes('(***) Tj'), 'one bullet per character, not per code unit');
});

test('list and check box appearances', () => {
  const out = fill(formPdf(), { langs: ['fr'], country: 'ca' }).pdf;
  const list = appearance(out, 'langs').data.split('\n');
  assert.equal(list[0], '/Tx BMC');
  assert.equal(list[1], 'q');
  const hi = list.filter((l) => l.includes('re f Q') && l.includes('0.6 0.75 0.85 rg'));
  assert.equal(hi.length, 1);
  assert.equal(hi[0], `q 0.6 0.75 0.85 rg 1 ${r4(70 - 2 - 1 * 10 * 1.2 - 12)} 198 12 re f Q`);
  assert.deepEqual(list.filter((l) => l.startsWith('BT')), [0, 1, 2].map((i) => `BT /F0 10 Tf 0 g 3 ${r4(70 - 2 - i * 12 - 10)} Td (${['en', 'fr', 'de'][i]}) Tj ET`));
  const many = readForm(out);
  assert.deepEqual(many.fields.find((f) => f.name === 'langs')!.value, ['fr']);
  assert.equal(many.fields.find((f) => f.name === 'country')!.value, 'ca');
  const combo = appearance(out, 'country').data;
  assert.ok(combo.includes('(Canada) Tj'), 'the label is drawn, the export value is stored');
  const tiny = appearance(fill(formPdf({ 32: `<< ${W} /FT /Ch /Ff 2097152 /T (langs) /Rect [100 350 300 370] /Opt [(en) (fr) (de)] /DA (/Helv 10 Tf 0 g) >>` }), { langs: ['fr'] }).pdf, 'langs').data.split('\n').filter((l) => l.startsWith('BT'));
  assert.equal(tiny.length, 2, 'options below the bottom edge are not drawn');
  const box = fill(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 120 516] /V /Off /AS /Off >>` }), { agree: true }).pdf;
  const aps = readDoc(box).get(20) as { entries: Map<string, PdfObj> };
  const n = ((readDoc(box).resolve(aps.entries.get('AP')) as { entries: Map<string, PdfObj> }).entries.get('N') as { entries: Map<string, PdfObj> }).entries;
  assert.deepEqual([...n.keys()].sort(), ['Off', 'Yes']);
  const text = latin(box);
  const body = (num: number) => /stream\n([\s\S]*?)\nendstream/.exec(text.slice(text.lastIndexOf(`\n${num} 0 obj\n`)))![1]!;
  const off = body((n.get('Off') as { num: number }).num).split('\n');
  const on = body((n.get('Yes') as { num: number }).num).split('\n');
  assert.deepEqual(off, ['q 1 g 0 0 20 16 re f Q', 'q 0 G 1 w 0.5 0.5 19 15 re S Q']);
  assert.deepEqual(on.slice(0, 2), off);
  assert.equal(on[2], `q 0 G ${r4(Math.max(0.8, 16 * 0.12))} w 1 J 1 j ${r4(20 * 0.22)} ${r4(16 * 0.52)} m ${r4(20 * 0.42)} ${r4(16 * 0.26)} l ${r4(20 * 0.8)} ${r4(16 * 0.76)} l S Q`);
  assert.equal(on.length, 3);
  assert.equal(get(box, 'agree').value, 'Yes');
  const small = fill(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 105 505] /V /Off /AS /Off >>` }), { agree: true }).pdf;
  assert.match(latin(small), /q 0 G 0\.8 w 1 J 1 j /);
  const coloured = fill(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 120 516] /V /Off /AS /Off /MK << /BG [0 1 0] /BC [1] >> >>` }), { agree: false }).pdf;
  assert.match(latin(coloured), /q 0 1 0 rg 0 0 20 16 re f Q\nq 1 G 1 w 0\.5 0\.5 19 15 re S Q/);
  assert.equal(get(coloured, 'agree').value, null);
});

// ---------------------------------------------------------------- filling: what is accepted and what is said when it is not

const problems = (src: Uint8Array, values: Record<string, never>) => {
  try {
    fill(src, values as never);
  } catch (e) {
    return (e as FormError).problems.map((p) => `${p.field}: ${p.why}`);
  }
  return [];
};

test('fill says exactly what is wrong with each value, for every kind of field', () => {
  const src = formPdf();
  assert.deepEqual(problems(src, { nosuch: 'x' } as never), ['nosuch: there is no field with that name']);
  assert.deepEqual(problems(src, { ref: 'x' } as never), ['ref: the field is read-only']);
  assert.deepEqual(problems(src, { sig: 'x' } as never), ['sig: a signature field is signed, not filled']);
  assert.deepEqual(problems(src, { name: 5 } as never), ['name: a text field takes text']);
  assert.deepEqual(problems(src, { name: ['a'] } as never), ['name: a text field takes text']);
  assert.deepEqual(problems(src, { name: 'x'.repeat(21) } as never), ['name: the value has 21 characters; at most 20 fit']);
  assert.deepEqual(problems(src, { name: '\u{1f600}'.repeat(20) } as never), [], 'characters are counted, not code units');
  assert.deepEqual(problems(src, { name: '\u{1f600}'.repeat(21) } as never), ['name: the value has 21 characters; at most 20 fit']);
  assert.deepEqual(problems(src, { name: 'x'.repeat(20) } as never), []);
  assert.deepEqual(problems(src, { name: 'a\nb' } as never), ['name: a single-line field cannot hold a line break']);
  assert.deepEqual(problems(src, { name: 'a\rb' } as never), ['name: a single-line field cannot hold a line break']);
  assert.deepEqual(problems(src, { notes: 'a\nb\r\nc' } as never), []);
  assert.deepEqual(problems(src, { agree: 'maybe' } as never), ['agree: a check box is true, false or "Yes"']);
  assert.deepEqual(problems(src, { agree: 'Yes' } as never), []);
  assert.deepEqual(problems(src, { agree: 'Off' } as never), []);
  assert.deepEqual(problems(src, { agree: ['x'] } as never), ['agree: a check box is true, false or "Yes"']);
  assert.deepEqual(problems(src, { plan: 'gold' } as never), ['plan: choose one of: basic, pro']);
  assert.deepEqual(problems(src, { plan: true } as never), ['plan: choose one of: basic, pro']);
  assert.deepEqual(problems(src, { plan: 'basic' } as never), []);
  assert.deepEqual(problems(src, { plan: 'Off' } as never), []);
  assert.deepEqual(problems(formPdf({ 26: `<< ${W} /Parent 25 0 R /Rect [100 470 114 484] /AS /Off >>`, 27: `<< ${W} /Parent 25 0 R /Rect [100 470 114 484] /AS /Off >>` }), { plan: 'x' } as never), ['plan: choose one of: (no buttons have appearance states)']);
  assert.deepEqual(problems(src, { country: 'xx' } as never), ['country: not among the options: xx']);
  assert.deepEqual(problems(src, { country: ['us', 'ca'] } as never), ['country: only one option can be chosen']);
  assert.deepEqual(problems(src, { country: 5 } as never), ['country: a choice field takes an option or a list of options']);
  assert.deepEqual(problems(src, { country: ['xx'] } as never), ['country: not among the options: xx']);
  assert.deepEqual(problems(src, { langs: ['en', 'xx', 'yy'] } as never), ['langs: not among the options: xx, yy']);
  assert.deepEqual(problems(src, { langs: ['en', 'fr'] } as never), []);
  assert.deepEqual(problems(src, { langs: 'en' } as never), []);
  assert.deepEqual(problems(src, { langs: null } as never), []);
  assert.deepEqual(problems(src, { country: '' } as never), []);
  assert.deepEqual(problems(src, { name: null } as never), []);
  const editable = formPdf({ 31: `<< ${W} /FT /Ch /Ff 393216 /T (country) /Rect [100 430 300 450] /Opt [[(us) (United States)] [(ca) (Canada)]] /DA (/Helv 12 Tf 0 g) >>` });
  assert.deepEqual(problems(editable, { country: 'Narnia' } as never), [], 'an editable combo takes any text');
  assert.equal(get(fill(editable, { country: 'Narnia' }).pdf, 'country').value, 'Narnia');
  assert.throws(() => fill(src, { name: 'x'.repeat(30), nosuch: 1 } as never), (e: unknown) => e instanceof FormError && e.problems.length === 2 && /^2 problems with the values: name: .*; nosuch: /.test((e as Error).message));
  assert.throws(() => fill(src, { nosuch: 1 } as never), (e: unknown) => /^1 problem with the values: nosuch: there is no field with that name$/.test((e as Error).message));
  assert.equal(fill(src, {}).pdf, src);
  assert.deepEqual(fill(src, {}).filled, []);
  assert.deepEqual(fill(src, { name: 'a', zip: '1' }).filled, ['name', 'zip']);
  assert.throws(() => fill(src, { pushbutton: 'x' } as never), /there is no field/);
  const withButton = formPdf({ 14: `<< ${W} /FT /Btn /Ff 65536 /T (pin) /Rect [320 700 400 720] >>` });
  assert.deepEqual(problems(withButton, { pin: 'x' } as never), ['pin: a push button has no value']);
});

test('what fill stores for each kind of value', () => {
  const src = formPdf();
  const v = (values: Record<string, never>, field: string) => get(fill(src, values as never).pdf, field).value;
  assert.equal(v({ name: 'Ada' } as never, 'name'), 'Ada');
  assert.equal(v({ name: '' } as never, 'name'), null);
  assert.equal(v({ name: null } as never, 'name'), null);
  assert.equal(v({ agree: true } as never, 'agree'), 'Yes');
  assert.equal(v({ agree: 'Yes' } as never, 'agree'), 'Yes');
  assert.equal(v({ agree: false } as never, 'agree'), null);
  assert.equal(v({ agree: null } as never, 'agree'), null);
  assert.equal(v({ agree: '' } as never, 'agree'), null);
  assert.equal(v({ plan: 'pro' } as never, 'plan'), 'pro');
  assert.equal(v({ plan: null } as never, 'plan'), null);
  assert.equal(v({ plan: '' } as never, 'plan'), null);
  assert.equal(v({ country: 'ca' } as never, 'country'), 'ca');
  assert.equal(v({ country: ['ca'] } as never, 'country'), 'ca');
  assert.equal(v({ country: null } as never, 'country'), null);
  assert.deepEqual(v({ langs: ['de', 'en'] } as never, 'langs'), ['de', 'en']);
  assert.deepEqual(v({ langs: 'fr' } as never, 'langs'), ['fr']);
  assert.equal(v({ langs: [] } as never, 'langs'), null);
  const out = fill(src, { langs: ['de', 'en'] }).pdf;
  const widget = readDoc(out).get(32) as { entries: Map<string, PdfObj> };
  assert.deepEqual(widget.entries.get('I'), [0, 2], 'the indexes of the chosen options, in order');
  const single = fill(src, { country: 'ca' }).pdf;
  assert.equal((readDoc(single).get(31) as { entries: Map<string, PdfObj> }).entries.has('I'), false, 'a combo box has no index list');
  const cleared = fill(fill(src, { name: 'Ada' }).pdf, { name: '' }).pdf;
  assert.equal((readDoc(cleared).get(10) as { entries: Map<string, PdfObj> }).entries.has('V'), false, 'an empty value removes /V');
  const radio = readDoc(fill(src, { plan: 'pro' }).pdf);
  assert.deepEqual([26, 27].map((n) => ((radio.get(n) as { entries: Map<string, PdfObj> }).entries.get('AS') as { value: string }).value), ['Off', 'pro']);
  assert.equal(((radio.get(25) as { entries: Map<string, PdfObj> }).entries.get('V') as { value: string }).value, 'pro');
  const off = readDoc(fill(fill(src, { plan: 'pro' }).pdf, { plan: null }).pdf);
  assert.equal(((off.get(25) as { entries: Map<string, PdfObj> }).entries.get('V') as { value: string }).value, 'Off');
  assert.deepEqual([26, 27].map((n) => ((off.get(n) as { entries: Map<string, PdfObj> }).entries.get('AS') as { value: string }).value), ['Off', 'Off']);
  const box = readDoc(fill(src, { agree: true }).pdf);
  const w20 = box.get(20) as { entries: Map<string, PdfObj> };
  assert.deepEqual([(w20.entries.get('V') as { value: string }).value, (w20.entries.get('AS') as { value: string }).value], ['Yes', 'Yes']);
  assert.equal(w20.entries.get('AP') !== undefined, true);
  assert.equal(latin(fill(src, { agree: true }).pdf).slice(src.length).includes('/Yes 23 0 R'), true, 'drawings the box already had are kept');
});

test('lock marks what was filled read-only, keeping the other flags, and a nested field takes the flag from its parents', () => {
  const src = formPdf();
  const out = fill(src, { name: 'Ada', second: 'Bea' }, { lock: true }).pdf;
  assert.equal(get(out, 'name').readOnly, true);
  assert.equal(get(out, 'name').required, true, 'the other flags stay');
  assert.equal(get(out, 'second').readOnly, true);
  assert.equal(get(out, 'zip').readOnly, false);
  assert.equal(get(fill(src, { name: 'Ada' }).pdf, 'name').readOnly, false);
  assert.throws(() => fill(out, { name: 'again' }), /read-only/);
  const parent = formPdf({ 50: '<< /T (person) /Kids [52 0 R 53 0 R] /FT /Tx /Ff 2 >>' });
  const locked = fill(parent, { 'person.first': 'A' }, { lock: true }).pdf;
  assert.equal(get(locked, 'person.first').readOnly, true);
  assert.equal(get(locked, 'person.first').required, true, 'the inherited required flag is kept');
  assert.equal(get(locked, 'person.last').readOnly, false);
});

test('fields in a hierarchy are named by their parents, with flags and values taken from them, and the walk is bounded', () => {
  const src = formPdf({
    50: '<< /T (person) /Kids [52 0 R 53 0 R 54 0 R] /FT /Tx /Ff 4096 /DA (/Helv 9 Tf 0 g) /Q 2 /V (all) /MaxLen 7 >>',
    54: `<< ${W} /Parent 50 0 R /Rect [320 540 400 560] >>`,
  });
  const f = readForm(src).fields.filter((x) => x.name.startsWith('person'));
  assert.deepEqual(f.map((x) => x.name), ['person.first', 'person.last']);
  assert.deepEqual(f.map((x) => [x.multiline, x.maxLen, x.value]), [[true, 7, 'all'], [true, 7, 'all']]);
  assert.deepEqual(f[0]!.widgets.map((w) => w.object), [52], 'widgets without a name belong to the parent that has none');
  const unnamed = formPdf({ 50: '<< /Kids [52 0 R 53 0 R] /FT /Tx >>' });
  assert.deepEqual(readForm(unnamed).fields.filter((x) => x.name.includes('first') || x.name.includes('last')).map((x) => x.name), ['first', 'last'], 'a parent with no name adds nothing');
  const deepObjs: Record<number, string> = { 50: '<< /T (a) /Kids [60 0 R] /FT /Tx >>' };
  for (let i = 0; i < 20; i++) deepObjs[60 + i] = `<< /T (n${i}) /Kids [${61 + i} 0 R] >>`;
  deepObjs[80] = `<< ${W} /T (leaf) /FT /Tx /Rect [0 0 10 10] >>`;
  const deep = readForm(formPdf(deepObjs)).fields.map((x) => x.name);
  assert.ok(!deep.some((n) => n.endsWith('leaf')), 'a field tree more than sixteen levels deep is cut');
  const shallowObjs: Record<number, string> = { 50: '<< /T (a) /Kids [60 0 R] /FT /Tx >>' };
  for (let i = 0; i < 13; i++) shallowObjs[60 + i] = `<< /T (n${i}) /Kids [${61 + i} 0 R] >>`;
  shallowObjs[73] = `<< ${W} /T (leaf) /FT /Tx /Rect [0 0 10 10] >>`;
  assert.ok(readForm(formPdf(shallowObjs)).fields.some((x) => x.name.endsWith('.leaf')), 'fourteen levels is fine');
  assert.deepEqual(readForm(formPdf({ 33: `<< ${W} /FT /Tx /T (second) /Rect [100 100 300 120] /Parent 34 0 R >>`, 34: '<< /T (wrong) >>' })).fields.find((x) => x.name.includes('second'))!.name, 'second', 'the walk goes by what the form lists, not by /Parent');
  const dup = formPdf({ 12: `<< ${W} /FT /Tx /T (name) /Rect [100 560 300 640] >>` });
  assert.equal(readForm(dup).fields.filter((x) => x.name === 'name').length, 2);
});

test('required fields: those empty after the values are applied, and what counts as empty', () => {
  const form = readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /Ff 2 >>`, 11: `<< ${W} /FT /Tx /T (zip) /Rect [100 660 200 680] /Ff 2 >>`, 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /Ff 2 /V /Off /AS /Off /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>`, 31: `<< ${W} /FT /Ch /Ff 131074 /T (country) /Rect [100 430 300 450] /Opt [(us)] >>`, 32: `<< ${W} /FT /Ch /Ff 2097154 /T (langs) /Rect [100 350 300 420] /Opt [(en)] >>`, 40: `<< ${W} /FT /Sig /Ff 2 /T (sig) /Rect [100 300 300 340] >>`, 14: `<< ${W} /FT /Btn /Ff 65538 /T (pin) /Rect [320 700 400 720] >>` }));
  assert.deepEqual(missingRequired(form), ['name', 'zip', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { name: 'x' }), ['zip', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { name: '' }), ['name', 'zip', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { name: null, zip: 'z' }), ['name', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { agree: false }), ['name', 'zip', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { agree: true, name: 'a', zip: 'b', country: 'us', langs: ['en'] }), []);
  assert.deepEqual(missingRequired(form, { langs: [] }), ['name', 'zip', 'agree', 'country', 'langs']);
  assert.deepEqual(missingRequired(form, { langs: ['en'] }), ['name', 'zip', 'agree', 'country']);
  assert.deepEqual(missingRequired(readForm(formPdf()), {}), ['name']);
  assert.deepEqual(missingRequired(readForm(fill(formPdf(), { name: 'Ada' }).pdf)), []);
  assert.deepEqual(missingRequired(readForm(formPdf()), { toString: 'x' } as never), ['name'], 'a field called like an inherited property is not confused with one');
});

test('a form is read with its flags, options and values as the file says', () => {
  const form = readForm(formPdf({ 12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /Ff 4096 /V (hello) /DV (default) >>`, 31: `<< ${W} /FT /Ch /Ff 393216 /T (country) /Rect [100 430 300 450] /Opt [[(us) (United States)] [(ca)] (mx) 5] /V (us) >>` }));
  const notes = form.fields.find((f) => f.name === 'notes')!;
  assert.deepEqual([notes.value, notes.defaultValue, notes.multiline, notes.password, notes.comb, notes.editable, notes.multiSelect], ['hello', 'default', true, false, false, false, false]);
  const country = form.fields.find((f) => f.name === 'country')!;
  assert.deepEqual(country.options, [{ value: 'us', label: 'United States' }, { value: 'ca', label: 'ca' }, { value: 'mx', label: 'mx' }, { value: '', label: '' }]);
  assert.equal(country.editable, true);
  assert.equal(country.type, 'combo');
  const flags = (ff: number, type: string) => readForm(formPdf({ 10: `<< ${W} /FT /${type} /T (name) /Rect [100 700 300 720] /Ff ${ff} >>` })).fields[0]!;
  assert.deepEqual([flags(1, 'Tx').readOnly, flags(2, 'Tx').required, flags(8192, 'Tx').password, flags(4096, 'Btn').multiline], [true, true, true, false]);
  assert.equal(flags(2 ** 24, 'Tx').comb, false, 'comb needs a maximum length');
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /Ff ${2 ** 24} /MaxLen 3 >>` })).fields[0]!.comb, true);
  assert.equal(flags(0, 'Btn').type, 'checkbox');
  assert.equal(flags(32768, 'Btn').type, 'radio');
  assert.equal(flags(65536, 'Btn').type, 'pushbutton');
  assert.equal(flags(65536 + 32768, 'Btn').type, 'pushbutton');
  assert.equal(flags(0, 'Ch').type, 'list');
  assert.equal(flags(131072, 'Ch').type, 'combo');
  assert.equal(flags(2 ** 21, 'Ch').multiSelect, true);
  assert.equal(flags(2 ** 21, 'Tx').multiSelect, false);
  assert.equal(flags(0, 'Sig').type, 'signature');
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Zz /T (name) /Rect [100 700 300 720] >>` })).fields.some((f) => f.name === 'name'), false, 'a field of an unknown type is left out');
  assert.equal(readForm(formPdf({ 10: `<< ${W} /T (name) /Rect [100 700 300 720] >>` })).fields.some((f) => f.name === 'name'), false);
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen 0 >>` })).fields[0]!.maxLen, null);
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /MaxLen -3 >>` })).fields[0]!.maxLen, null);
  assert.deepEqual(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [300 720 100 700] >>` })).fields[0]!.widgets[0]!.rect, [100, 700, 300, 720], 'a rectangle written corner to corner either way');
  assert.deepEqual(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [1 2 3] >>` })).fields[0]!.widgets[0]!.rect, [0, 0, 0, 0]);
  assert.deepEqual(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [1 2 (x) 4] >>` })).fields[0]!.widgets[0]!.rect, [0, 2, 1, 4], 'something that is not a number in a rectangle counts as zero');
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /V /Off >>` })).fields[0]!.value, 'Off', 'only buttons treat Off as empty');
  assert.equal(readForm(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Off /AP << /N << /Yes 23 0 R /Off 24 0 R >> >> >>` })).fields.find((f) => f.name === 'agree')!.value, null);
  assert.equal(readForm(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /On /AP << /N << /On 23 0 R /Off 24 0 R >> >> >>` })).fields.find((f) => f.name === 'agree')!.widgets[0]!.onState, 'On');
  assert.equal(readForm(formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /AP << /N << /Off 24 0 R >> >> >>` })).fields.find((f) => f.name === 'agree')!.widgets[0]!.onState, null);
  assert.equal(readForm(formPdf({ 10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /AP << /N << /Yes 23 0 R >> >> >>` })).fields[0]!.widgets[0]!.onState, null, 'only buttons have an on state');
  assert.equal(readForm(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] /NeedAppearances true >> >>' })).needAppearances, true);
  assert.equal(readForm(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] /NeedAppearances 1 >> >>' })).needAppearances, false);
  assert.equal(readForm(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm 77 0 R >>' })).fields.length, 0);
  assert.equal(readForm(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields (x) >> >>' })).fields.length, 0);
  assert.equal(readForm(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R 99 0 R (x) 5] >> >>' })).fields.length, 1);
  assert.throws(() => readForm(formPdf({ 1: '(not a catalog)' })), /catalog is not a dictionary/);
});

// ---------------------------------------------------------------- flattening, in detail

const pageContents = (b: Uint8Array, pageObj: number): string[] => {
  const d = readDoc(b);
  const c = (d.get(pageObj) as { entries: Map<string, PdfObj> }).entries.get('Contents');
  const refs = Array.isArray(c) ? c : [c];
  const text = latin(b);
  return refs.map((r) => {
    const n = (r as { num: number }).num;
    const at = text.lastIndexOf(`\n${n} 0 obj\n`);
    return /stream\n([\s\S]*?)\nendstream/.exec(text.slice(at))![1]!;
  });
};

test('flattening draws each widget\'s drawing in its rectangle, inside q and Q, after what the page already had', () => {
  const filled = fill(formPdf(), { name: 'Ada', zip: '123' }).pdf;
  const r = flatten(filled, ['name', 'zip']);
  assert.deepEqual(r.flattened, ['name', 'zip']);
  const parts = pageContents(r.pdf, 3);
  assert.equal(parts.length, 4);
  assert.equal(parts[0], 'q');
  assert.equal(parts[1], 'BT /F1 12 Tf 50 750 Td (Application form) Tj ET');
  assert.equal(parts[2], 'Q');
  assert.equal(parts[3], 'q 1 0 0 1 100 700 cm /FlatFm0 Do Q\nq 1 0 0 1 100 660 cm /FlatFm1 Do Q');
  const page = readDoc(r.pdf).get(3) as { entries: Map<string, PdfObj> };
  const res = page.entries.get('Resources') as { entries: Map<string, PdfObj> };
  assert.deepEqual([...res.entries.keys()].sort(), ['Font', 'XObject']);
  assert.deepEqual([...(res.entries.get('XObject') as { entries: Map<string, PdfObj> }).entries.keys()], ['FlatFm0', 'FlatFm1']);
  const annots = page.entries.get('Annots') as { num: number }[];
  assert.deepEqual(annots.map((a) => a.num), [12, 13, 14, 20, 26, 27, 31, 32, 40]);
  const form = readForm(r.pdf);
  assert.equal(form.fields.some((f) => f.name === 'name' || f.name === 'zip'), false);
  assert.equal(form.fields.length, 11);
  assert.deepEqual(r.skipped, []);
  // a drawing with a matrix and a box not at the origin lands in the rectangle
  const odd = fill(formPdf(), { name: 'Ada' }).pdf;
  assert.match(latin(flatten(odd, ['name']).pdf), /q 1 0 0 1 100 700 cm \/FlatFm0 Do Q/);
  assert.throws(() => flatten(filled, ['nosuch']), (e: unknown) => e instanceof FormError && (e as FormError).problems[0]!.why === 'there is no field with that name');
});

test('flattening treats widgets by their flags and states: hidden ones go, buttons showing Off go, others without drawings stay', () => {
  const src = formPdf({
    10: `<< ${W} /FT /Tx /T (name) /Rect [100 700 300 720] /F 2 >>`,
    11: `<< ${W} /FT /Tx /T (zip) /Rect [100 660 200 680] /F 32 >>`,
    12: `<< ${W} /FT /Tx /T (notes) /Rect [100 560 300 640] /F 4 >>`,
    14: `<< ${W} /FT /Tx /T (pin) /Rect [320 700 400 720] /F 3 >>`,
  });
  const r = flatten(src);
  assert.ok(r.flattened.includes('name') && r.flattened.includes('zip') && r.flattened.includes('pin'), 'hidden and no-view widgets are removed with their fields');
  assert.deepEqual(r.skipped.filter((s) => s.field === 'notes'), [{ field: 'notes', why: 'the widget has no appearance to draw' }]);
  assert.ok(!r.flattened.includes('notes'));
  assert.ok(readForm(r.pdf).fields.some((f) => f.name === 'notes'), 'a field that could not be flattened stays a field');
  assert.ok(r.flattened.includes('agree'), 'a check box that is off has nothing to draw and is removed');
  assert.ok(r.flattened.includes('plan'), 'a radio group with every button off is removed');
  assert.deepEqual(r.skipped.find((s) => s.field === 'sig'), { field: 'sig', why: 'a signature field is not flattened' });
  assert.ok(readForm(r.pdf).fields.some((f) => f.name === 'sig'));
  const none = flatten(formPdf(), ['sig']);
  assert.deepEqual([none.flattened, none.pdf === undefined], [[], false]);
  const unlisted = formPdf({ 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 6 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [11 0 R] >>' });
  const lonely = flatten(fill(unlisted, { name: 'Ada' }).pdf, ['name']);
  assert.deepEqual(lonely.skipped, [{ field: 'name', why: 'no page lists this widget' }]);
  assert.deepEqual(lonely.flattened, []);
  const notDrawing = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Yes /AP << /N << /Yes 99 0 R /Off 24 0 R >> >> >>` });
  assert.deepEqual(flatten(notDrawing, ['agree']).skipped, [{ field: 'agree', why: 'the appearance is not a drawing' }]);
  const direct = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Yes /AP << /N 23 0 R >> >>` });
  assert.deepEqual(flatten(direct, ['agree']).flattened, ['agree'], 'a single drawing for the widget, with no states');
  const missingState = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] /V /Yes /AS /Maybe /AP << /N << /Yes 23 0 R >> >> >>` });
  assert.deepEqual(flatten(missingState, ['agree']).skipped, [{ field: 'agree', why: 'the widget has no appearance to draw' }]);
  const noApNoAs = formPdf({ 20: `<< ${W} /FT /Btn /T (agree) /Rect [100 500 114 514] >>` });
  assert.deepEqual(flatten(noApNoAs, ['agree']).skipped, [{ field: 'agree', why: 'the widget has no appearance to draw' }]);
});

test('flattening a group: the parent goes when every field under it has gone, and keeps only the rest when some stay', () => {
  const filled = fill(formPdf(), { 'person.first': 'A', 'person.last': 'B' }).pdf;
  const one = flatten(filled, ['person.first']);
  assert.deepEqual(one.flattened, ['person.first']);
  const parent = readDoc(one.pdf).get(50) as { entries: Map<string, PdfObj> };
  assert.deepEqual((parent.entries.get('Kids') as { num: number }[]).map((k) => k.num), [53], 'only the flattened kid is dropped from its parent');
  const both = flatten(filled, ['person.first', 'person.last']);
  const acro = ((readDoc(both.pdf).get(1) as { entries: Map<string, PdfObj> }).entries.get('AcroForm') as { entries: Map<string, PdfObj> }).entries.get('Fields') as { num: number }[];
  assert.ok(!acro.some((r) => r.num === 50), 'a parent whose fields are all gone is dropped from the form too');
  const nested = formPdf({
    50: '<< /T (person) /Kids [55 0 R 53 0 R] /FT /Tx >>',
    55: '<< /T (inner) /Parent 50 0 R /Kids [52 0 R] >>',
    52: `<< ${W} /Parent 55 0 R /T (first) /Rect [320 600 400 620] /DA (/Helv 12 Tf 0 g) >>`,
  });
  const nf = fill(nested, { 'person.inner.first': 'x', 'person.last': 'y' }).pdf;
  const removed = flatten(nf, ['person.inner.first']);
  const outer = readDoc(removed.pdf);
  assert.deepEqual((outer.get(50) as { entries: Map<string, PdfObj> }).entries.get('Kids'), [{ kind: 'ref', num: 53, gen: 0 }]);
  assert.deepEqual(readForm(removed.pdf).fields.map((f) => f.name).filter((n) => n.startsWith('person')), ['person.last']);
  // with every field flattened, the form is removed from the catalog
  const all = flatten(fill(formPdf(), { name: 'a' }).pdf);
  assert.ok(all.flattened.length > 0);
  const kept = readForm(all.pdf).fields.map((f) => f.name);
  assert.ok(kept.includes('sig') && !kept.includes('name'));
  // an AcroForm stored in the catalog itself is rewritten there, one stored as its own object is rewritten in place
  const inline = flatten(fill(formPdf(), { name: 'Ada' }).pdf, ['name']);
  assert.ok(isDictLike(readDoc(inline.pdf).get(1)));
  const indirect = formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm 90 0 R >>', 90: '<< /Fields [10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 20 0 R 25 0 R 31 0 R 32 0 R 40 0 R 33 0 R 50 0 R] /DR << /Font << /Helv 5 0 R >> >> /DA (/Helv 0 Tf 0 g) >>' });
  const ind = flatten(fill(indirect, { name: 'Ada' }).pdf, ['name']);
  const fields = (readDoc(ind.pdf).get(90) as { entries: Map<string, PdfObj> }).entries.get('Fields') as { num: number }[];
  assert.ok(!fields.some((r) => r.num === 10) && fields.some((r) => r.num === 11));
  assert.equal(((readDoc(ind.pdf).get(1) as { entries: Map<string, PdfObj> }).entries.get('AcroForm') as { num: number }).num, 90);
});

test('flattening leaves a document with no fields untouched, and one with no AcroForm', () => {
  const plain = pdf([{ p: 'plain' }], { title: 't' });
  const r = flatten(plain);
  assert.equal(r.pdf, plain);
  assert.deepEqual([r.flattened, r.skipped], [[], []]);
  const emptyForm = formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [] >> >>' });
  const e = flatten(emptyForm);
  assert.deepEqual([e.flattened, e.skipped, e.pdf === emptyForm], [[], [], true]);
});

// ---------------------------------------------------------------- geometry

const geo = (over: Partial<PageGeometry> = {}): PageGeometry => ({ box: [0, 0, 600, 800], rotate: 0, userUnit: 1, ...over });

test('page geometry: crop inside media, a crop that shows nothing, inherited values, user units, rotations', () => {
  const page = (attrs: string) => pageGeometry(formPdf({ 3: `<< /Type /Page /Parent 2 0 R ${attrs} >>`, 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>' }), 0);
  assert.deepEqual(page('').box, [0, 0, 612, 792]);
  assert.deepEqual(page('/MediaBox [10 20 110 220]').box, [10, 20, 110, 220]);
  assert.deepEqual(page('/MediaBox [110 220 10 20]').box, [10, 20, 110, 220]);
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [10 10 50 60]').box, [10, 10, 50, 60]);
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [-50 -50 500 500]').box, [0, 0, 100, 200], 'the crop box cannot show more than the media box');
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [150 0 300 100]').box, [0, 0, 100, 200], 'a crop box outside the media box shows nothing, so the media box is used');
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [10 10 10 90]').box, [0, 0, 100, 200], 'a crop box of no width');
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [10 10 90 10]').box, [0, 0, 100, 200], 'or no height');
  assert.deepEqual(page('/MediaBox [0 0 100 200] /CropBox [0 0 50]').box, [0, 0, 100, 200], 'a crop box that is not four numbers is none');
  assert.deepEqual(page('/MediaBox [0 0 100]').box, [0, 0, 612, 792]);
  const inheritedBoxes = pageGeometry(formPdf({ 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 400] /CropBox [10 10 200 300] /Rotate 90 /UserUnit 2 >>', 3: '<< /Type /Page /Parent 2 0 R >>' }), 0);
  assert.deepEqual([inheritedBoxes.box, inheritedBoxes.rotate, inheritedBoxes.userUnit], [[10, 10, 200, 300], 90, 2]);
  for (const [r, want] of [[0, 0], [90, 90], [180, 180], [270, 270], [360, 0], [450, 90], [-90, 270], [-270, 90], [-360, 0]] as const) assert.equal(page(`/Rotate ${r}`).rotate, want, String(r));
  assert.throws(() => page('/Rotate 45'), /rotation of 45 degrees is not a multiple of 90/);
  assert.throws(() => page('/Rotate 100'), /multiple of 90/);
  assert.equal(page('').userUnit, 1);
  assert.equal(page('/UserUnit 0').userUnit, 1);
  assert.equal(page('/UserUnit -2').userUnit, 1);
  assert.equal(page('/UserUnit 0.5').userUnit, 0.5);
  assert.throws(() => pageGeometry(formPdf(), 2), /the document has 2 page\(s\); there is no page 3/);
  assert.throws(() => pageGeometry(formPdf(), -1), /there is no page 0/);
  assert.throws(() => pageGeometry(formPdf(), 0.5), /there is no page/);
  assert.deepEqual(pageGeometry(formPdf(), 1).rotate, 90);
  assert.deepEqual(pageGeometry(formPdf(), 1).box, [0, 0, 600, 800]);
});

test('placement: units, from the top or the bottom, exactly on the edge, just outside it, and refused nonsense', () => {
  const g = geo();
  assert.deepEqual(placement(g, { x: 10, y: 20, width: 100, height: 50 }), [10, 730, 110, 780]);
  assert.deepEqual(placement(g, { x: 10, y: 20, width: 100, height: 50, fromBottom: true }), [10, 20, 110, 70]);
  assert.deepEqual(placement(g, { x: 96, y: 96, width: 96, height: 96, unit: 'px' }), [72, 656, 144, 728]);
  assert.deepEqual(placement(g, { x: 25.4, y: 25.4, width: 25.4, height: 25.4, unit: 'mm' }), [72, 656, 144, 728]);
  assert.deepEqual(placement(g, { x: 1, y: 1, width: 1, height: 1, unit: 'in' }), [72, 656, 144, 728]);
  assert.deepEqual(placement(g, { x: 0.5, y: 0.25, width: 0.1, height: 0.1, unit: 'fraction' }), [300, 520, 360, 600]);
  assert.deepEqual(placement(geo({ userUnit: 2 }), { x: 10, y: 10, width: 10, height: 10 }), [5, 790, 10, 795]);
  assert.deepEqual(placement(geo({ userUnit: 2 }), { x: 10, y: 0, width: 20, height: 40 }), [5, 780, 15, 800]);
  assert.deepEqual(placement(geo({ userUnit: 2 }), { x: 0.5, y: 0.5, width: 0.5, height: 0.5, unit: 'fraction' }), [300, 0, 600, 400], 'fractions are of the page whatever the user unit');
  assert.deepEqual(placement(g, { x: 0, y: 0, width: 600, height: 800 }), [0, 0, 600, 800], 'the whole page');
  assert.deepEqual(placement(g, { x: 0, y: 0, width: 600.0000005, height: 800 }), [0, 0, 600, 800], 'a hair over the edge is rounding');
  assert.throws(() => placement(g, { x: -0.001, y: 0, width: 10, height: 10 }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: -0.001, width: 10, height: 10, fromBottom: true }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: 600.01, height: 10 }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: 10, height: 800.01 }), /not on the page/);
  assert.throws(() => placement(g, { x: 595, y: 0, width: 10, height: 10 }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: 795, width: 10, height: 10 }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: 795, width: 10, height: 10, fromBottom: true }), /not on the page/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: 0, height: 10 }), /width and height above zero/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: 10, height: 0 }), /width and height above zero/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: -1, height: 10 }), /width and height above zero/);
  assert.throws(() => placement(g, { x: Number.NaN, y: 0, width: 1, height: 1 }), /finite numbers/);
  assert.throws(() => placement(g, { x: 0, y: Number.POSITIVE_INFINITY, width: 1, height: 1 }), /finite numbers/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: Number.NaN, height: 1 }), /finite numbers/);
  assert.throws(() => placement(g, { x: 0, y: 0, width: 1, height: Number.NaN }), /finite numbers/);
  assert.deepEqual(placement(geo({ box: [10, 20, 110, 220] }), { x: 0, y: 0, width: 10, height: 10 }), [10, 210, 20, 220]);
});

test('placement and display agree on a page that is rotated, cropped and scaled, in every direction', () => {
  const box: [number, number, number, number] = [20, 30, 320, 530];
  for (const rotate of [0, 90, 180, 270] as const) {
    const g = geo({ box, rotate, userUnit: 1 });
    const rotated = rotate === 90 || rotate === 270;
    const dw = rotated ? 500 : 300;
    const dh = rotated ? 300 : 500;
    for (const spec of [{ x: 10, y: 20, width: 30, height: 40 }, { x: dw - 50, y: dh - 70, width: 50, height: 70 }, { x: 0, y: 0, width: dw, height: dh }]) {
      const rect = placement(g, spec);
      assert.ok(rect[0] >= 20 && rect[2] <= 320 && rect[1] >= 30 && rect[3] <= 530, `${rotate}: ${rect}`);
      assert.deepEqual(displayed(g, rect), spec, `rotation ${rotate} ${JSON.stringify(spec)}`);
    }
  }
  // each rotation puts the displayed top-left corner at a different corner of the page
  assert.deepEqual(placement(geo({ box: [0, 0, 100, 200], rotate: 90 }), { x: 0, y: 0, width: 10, height: 10 }), [0, 0, 10, 10]);
  assert.deepEqual(placement(geo({ box: [0, 0, 100, 200], rotate: 180 }), { x: 0, y: 0, width: 10, height: 10 }), [90, 0, 100, 10]);
  assert.deepEqual(placement(geo({ box: [0, 0, 100, 200], rotate: 270 }), { x: 0, y: 0, width: 10, height: 10 }), [90, 190, 100, 200]);
  assert.deepEqual(placement(geo({ box: [0, 0, 100, 200], rotate: 0 }), { x: 0, y: 0, width: 10, height: 10 }), [0, 190, 10, 200]);
  assert.deepEqual(displayed(geo({ box: [0, 0, 100, 200], userUnit: 2 }), [0, 190, 10, 200]), { x: 0, y: 0, width: 20, height: 20 });
  assert.deepEqual(displayed(geo({ box: [0, 0, 100, 200] }), [50, 100, 10, 20]), { x: 10, y: 100, width: 40, height: 80 }, 'a rectangle given corner to corner either way');
});

test('adding fields: every kind, with the flags, drawings and entries it should have, and the form made if it was missing', () => {
  const src = pdf([{ p: 'blank' }], { title: 't' });
  const out = addFields(src, [
    { name: 't1', type: 'text', page: 0, rect: [50, 600, 250, 620], required: true, readOnly: true, multiline: true, maxLen: 30, fontSize: 9, tooltip: 'Tip', value: 'start' },
    { name: 'c1', type: 'checkbox', page: 0, rect: [50, 560, 66, 576] },
    { name: 's1', type: 'signature', page: 0, rect: [50, 500, 250, 540] },
    { name: 't2', type: 'text', page: 0, at: { x: 50, y: 100, width: 100, height: 20 } },
  ]);
  const form = readForm(out);
  assert.deepEqual(form.fields.map((f) => [f.name, f.type]), [['t1', 'text'], ['c1', 'checkbox'], ['s1', 'signature'], ['t2', 'text']]);
  const t1 = form.fields[0]!;
  assert.deepEqual([t1.required, t1.readOnly, t1.multiline, t1.maxLen, t1.value], [true, true, true, 30, 'start']);
  assert.deepEqual(form.fields[0]!.widgets[0]!.rect, [50, 600, 250, 620]);
  assert.deepEqual(form.fields[3]!.widgets[0]!.rect, placement(pageGeometry(src, 0), { x: 50, y: 100, width: 100, height: 20 }));
  const doc = readDoc(out);
  const w1 = doc.get(t1.object) as { entries: Map<string, PdfObj> };
  assert.equal(serialize(w1.entries.get('DA')!), '(/Helv 9 Tf 0 g)');
  assert.equal(textOf(w1.entries.get('TU')), 'Tip');
  assert.equal(w1.entries.get('F'), 4);
  assert.equal(w1.entries.get('Ff'), 2 | 1 | 4096);
  assert.equal(w1.entries.get('MaxLen'), 30);
  assert.equal(serialize(w1.entries.get('MK')!), '<</BG [0.93 0.95 1] /BC [0.3 0.4 0.7]>>');
  assert.equal(serialize(w1.entries.get('P')!).endsWith(' 0 R'), true);
  const t2 = doc.get(form.fields[3]!.object) as { entries: Map<string, PdfObj> };
  assert.equal(t2.entries.has('Ff'), false, 'no flags, no entry');
  assert.equal(t2.entries.has('TU'), false);
  assert.equal(t2.entries.has('MaxLen'), false);
  assert.equal(t2.entries.has('V'), false);
  assert.equal(serialize(t2.entries.get('DA')!), '(/Helv 0 Tf 0 g)');
  const c1 = doc.get(form.fields[1]!.object) as { entries: Map<string, PdfObj> };
  assert.deepEqual([serialize(c1.entries.get('FT')!), serialize(c1.entries.get('V')!), serialize(c1.entries.get('AS')!)], ['/Btn', '/Off', '/Off']);
  assert.deepEqual([...((doc.resolve(c1.entries.get('AP')) as { entries: Map<string, PdfObj> }).entries.get('N') as { entries: Map<string, PdfObj> }).entries.keys()], ['Off', 'Yes']);
  assert.equal(form.fields[1]!.widgets[0]!.onState, 'Yes');
  const s1 = doc.get(form.fields[2]!.object) as { entries: Map<string, PdfObj> };
  assert.equal(serialize(s1.entries.get('FT')!), '/Sig');
  const acro = (doc.get(1) as { entries: Map<string, PdfObj> }).entries.get('AcroForm') as { entries: Map<string, PdfObj> };
  assert.equal(acro.entries.get('SigFlags'), 1);
  assert.deepEqual([...((acro.entries.get('DR') as { entries: Map<string, PdfObj> }).entries.get('Font') as { entries: Map<string, PdfObj> }).entries.keys()], ['Helv']);
  const noSig = readDoc(addFields(src, [{ name: 'a', type: 'text', page: 0, rect: [0, 0, 20, 20] }]));
  assert.equal(((noSig.get(1) as { entries: Map<string, PdfObj> }).entries.get('AcroForm') as { entries: Map<string, PdfObj> }).entries.has('SigFlags'), false);
  const page = doc.get(readForm(out).fields[0]!.widgets[0]!.page === 0 ? pageRefs(doc)[0]!.num : 0) as { entries: Map<string, PdfObj> };
  assert.equal((page.entries.get('Annots') as unknown[]).length, 4);
  // a value is drawn into the field's appearance, a multi-line one wrapped, a signature box only framed
  assert.match(appearance(out, 't1').data, /\(start\) Tj/);
  assert.match(appearance(out, 't1').data, /^q 0\.93 0\.95 1 rg 0 0 200 20 re f Q\nq 0\.3 0\.4 0\.7 RG 1 w 0\.5 0\.5 199 19 re S Q\n\/Tx BMC/);
  assert.equal(appearance(out, 's1').data, 'q 0.93 0.95 1 rg 0 0 200 40 re f Q\nq 0.3 0.4 0.7 RG 1 w 0.5 0.5 199 39 re S Q');
  // adding to a page that has annotations keeps them, and a second addition accumulates
  const more = addFields(out, [{ name: 't3', type: 'text', page: 0, rect: [0, 0, 20, 20] }]);
  assert.equal(readForm(more).fields.length, 5);
  assert.throws(() => addFields(more, [{ name: 't3', type: 'text', page: 0, rect: [0, 0, 20, 20] }]), /already exists/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: -1, rect: [0, 0, 20, 20] }]), /there is no page 0/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0.5, rect: [0, 0, 20, 20] }]), FormError);
  assert.throws(() => addFields(src, [{ name: '', type: 'text', page: 0, rect: [0, 0, 20, 20] }]), /not empty and has no dots/);
  assert.throws(() => addFields(src, [{ name: 'a\0b', type: 'text', page: 0, rect: [0, 0, 20, 20] }]), /not empty and has no dots/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0, rect: [0, 0, 20, 20], maxLen: 1.5 }]), /whole number above zero/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0, rect: [0, 0, 20, 20], maxLen: -2 }]), /whole number above zero/);
  assert.doesNotThrow(() => addFields(src, [{ name: 'x', type: 'text', page: 0, rect: [0, 0, 20, 20], maxLen: 1 }]));
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0, rect: [30, 0, 20, 20] }]), /no size/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0, rect: [0, 30, 20, 20] }]), /no size/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'signature', page: 0, rect: [0, 0, 20, 20], value: 'v' }]), /only text fields start with a value/);
  assert.throws(() => addFields(src, [{ name: 'x', type: 'text', page: 0, at: { x: 0, y: 0, width: 10, height: 10, unit: 'cubits' as 'pt' } }]), /not a unit/);
  const fontKept = addFields(formPdf({ 1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] /DR << /Font << /Helv 5 0 R /Other 5 0 R >> /Encoding 5 0 R >> /SigFlags 2 >> >>' }), [{ name: 'q', type: 'signature', page: 0, rect: [0, 0, 20, 20] }]);
  const fa = (readDoc(fontKept).get(1) as { entries: Map<string, PdfObj> }).entries.get('AcroForm') as { entries: Map<string, PdfObj> };
  assert.equal(fa.entries.get('SigFlags'), 3, 'the flags already set are kept');
  const fd = fa.entries.get('DR') as { entries: Map<string, PdfObj> };
  assert.deepEqual([...(fd.entries.get('Font') as { entries: Map<string, PdfObj> }).entries.keys()], ['Helv', 'Other'], 'a Helv font the form already has is not replaced');
  assert.ok(fd.entries.has('Encoding'), 'the rest of the resources stay');
});

// ---------------------------------------------------------------- more of the file structure

/** A file whose object 7 is the last thing in it, so that nothing follows to end the text early. */
function tailObject(src: string): Buffer {
  const head = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
  const table = (at: number) => `xref\n0 2\n${entry(0, 65535, 'f')}${entry(head.length, 0, 'n')}7 1\n${entry(at, 0, 'n')}trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${head.length}\n%%EOF\n`;
  const at = head.length + table(0).length;
  return lat(`${head}${table(at)}7 0 obj\n${src}`);
}
const entry = (o: number, g: number, k: string) => `${String(o).padStart(10, '0')} ${String(g).padStart(5, '0')} ${k} \n`;

test('an object that runs to the very end of the file is read, or refused for the right reason', () => {
  const at = (src: string) => readDoc(tailObject(src)).get(7);
  assert.deepEqual(at('/Abc'), pname('Abc'));
  assert.equal(at('42'), 42);
  assert.equal(at('true'), true);
  assert.deepEqual(at('[1 2]'), [1, 2]);
  const why = (src: string) => {
    try {
      at(src);
    } catch (e) {
      return (e as Error).message;
    }
    return 'no error';
  };
  assert.equal(why('<41'), 'a hex string is not closed');
  assert.equal(why('(abc'), 'a string is not closed');
  assert.equal(why('(abc\\'), 'a string is not closed');
  assert.equal(why('[1 2'), 'the PDF ends in the middle of an object');
  assert.equal(why('<< /A 1'), 'the PDF ends in the middle of an object');
  assert.equal(why('<< /A'), 'the PDF ends in the middle of an object');
  assert.equal(why(''), 'the PDF ends in the middle of an object');
  assert.equal(why('   '), 'the PDF ends in the middle of an object');
  assert.equal(why('% only a comment'), 'the PDF ends in the middle of an object');
});

test('page tree walking: depth is bounded, and things that are not dictionaries are skipped', () => {
  const chain = (n: number): Record<number, string> => {
    const o: Record<number, string> = { 1: '<< /Type /Catalog /Pages 60 0 R >>' };
    for (let i = 0; i < n; i++) o[60 + i] = `<< /Type /Pages /Kids [${61 + i} 0 R] >>`;
    o[60 + n] = '<< /Type /Page >>';
    return o;
  };
  const refs = (o: Record<number, string>) => pageRefs(readDoc(build(o)));
  assert.equal(refs(chain(32)).length, 1, 'thirty-two levels down is still read');
  assert.equal(refs(chain(33)).length, 0, 'one more is not');
  assert.equal(refs(chain(60)).length, 0);
  const odd = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 99 0 R 3 0 R (x) 7 0 R] /Count 1 >>', 3: '<< /Type /Page >>', 4: '(not a dictionary)', 5: '12', 7: '<< /Type /Pages /Kids (x) >>' };
  assert.deepEqual(refs(odd).map((r) => r.num), [3, 7], 'a node whose Kids is not a list is taken as a page; a repeat is skipped once');
  assert.equal(pageRefs(readDoc(build({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '(x)' }))).length, 0);
  assert.equal(pageRefs(readDoc(build({ 1: '<< /Type /Catalog >>' }))).length, 0);
  assert.equal(pageRefs(readDoc(build({ 1: '<< /Type /Catalog /Pages << /Type /Pages /Kids [] >> >>' }))).length, 0, 'a page tree written in place is not a reference, and is not followed');
  assert.throws(() => pageRefs(readDoc(build({ 1: '(x)' }))), /catalog is not a dictionary/);
  const loop = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 2 0 R] >>', 3: '<< /Type /Page >>' };
  assert.deepEqual(refs(loop).map((r) => r.num), [3]);
});

test('object streams: line ends after the keyword, a header of zero objects, a stream that holds a word that ends streams', () => {
  const objs = (stmDict: string, data: string, eol: string) => streamFile({
    objs: { 4: `<< /Type /ObjStm ${stmDict} /Length ${Buffer.byteLength(data)} >>\nstream${eol}${data}\nendstream` },
    rows: (o, x) => [[0, 0, 255], [0, 0, 0], [0, 0, 0], [0, 0, 0], [1, o[4]!, 0], [2, 4, 0], [1, x, 0]],
    dict: '/Size 7 /Root 1 0 R',
  });
  const body = '5 0 (kept)';
  for (const eol of ['\n', '\r\n']) assert.equal(textOf(readDoc(objs(`/N 1 /First 4`, body, eol)).get(5)), 'kept', JSON.stringify(eol));
  assert.equal(textOf(readDoc(objs(`/N 1 /First 4`, body, '\r')).get(5)), 'kept', 'a lone CR is skipped too');
  assert.equal(readDoc(objs('/N 0 /First 0', '', '\n')).get(5), null, 'an object stream with nothing in it is allowed');
  const tricky = '5 0 (has endstream inside)';
  assert.equal(textOf(readDoc(objs('/N 1 /First 4', tricky, '\n')).get(5)), 'has endstream inside', 'the length is believed when it is right');
  const wrong = streamFile({
    objs: { 4: `<< /Type /ObjStm /N 1 /First 4 /Length 9999 >>\nstream\n5 0 (kept)\nendstream` },
    rows: (o, x) => [[0, 0, 255], [0, 0, 0], [0, 0, 0], [0, 0, 0], [1, o[4]!, 0], [2, 4, 0], [1, x, 0]],
    dict: '/Size 7 /Root 1 0 R',
  });
  assert.equal(textOf(readDoc(wrong).get(5)), 'kept', 'and not when it is wrong');
  const indirect = streamFile({
    objs: { 4: `<< /Type /ObjStm /N 1 /First 4 /Length 8 0 R >>\nstream\n5 0 (kept)\nendstream`, 8: '10' },
    rows: (o, x) => [[0, 0, 255], [0, 0, 0], [0, 0, 0], [0, 0, 0], [1, o[4]!, 0], [2, 4, 0], [0, 0, 0], [0, 0, 0], [1, o[8]!, 0], [1, x, 0]],
    dict: '/Size 10 /Root 1 0 R',
  });
  assert.equal(textOf(readDoc(indirect).get(5)), 'kept', 'a length that is itself a reference is followed');
});

test('PNG predictors in a compressed cross-reference stream: every row filter, several rows', () => {
  const objs = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] /Count 0 >>', 3: '(three)', 4: '(four)', 5: '(five)', 6: '(six)' };
  for (const types of [[0, 0, 0, 0, 0, 0, 0, 0], [1, 1, 1, 1, 1, 1, 1, 1], [2, 2, 2, 2, 2, 2, 2, 2], [3, 3, 3, 3, 3, 3, 3, 3], [4, 4, 4, 4, 4, 4, 4, 4], [0, 1, 2, 3, 4, 0, 4, 3]]) {
    const rowsOf = (o: Record<number, number>, x: number) => [[0, 0, 255], [1, o[1]!, 0], [1, o[2]!, 0], [1, o[3]!, 0], [1, o[4]!, 0], [1, o[5]!, 0], [1, o[6]!, 0], [1, x, 0]];
    let out = Buffer.from('%PDF-1.5\n', 'latin1');
    const offs: Record<number, number> = {};
    for (const n of Object.keys(objs).map(Number)) {
      offs[n] = out.length;
      out = Buffer.concat([out, Buffer.from(`${n} 0 obj\n${(objs as Record<number, string>)[n]}\nendobj\n`, 'latin1')]);
    }
    const xoff = out.length;
    const rows = rowsOf(offs, xoff);
    const plain = rows.map((r) => Buffer.from([r[0]!, (r[1]! >> 24) & 255, (r[1]! >> 16) & 255, (r[1]! >> 8) & 255, r[1]! & 255, r[2]!]));
    const filtered: number[] = [];
    const bpp = 1;
    plain.forEach((row, r) => {
      const t = types[r]!;
      filtered.push(t);
      for (let i = 0; i < row.length; i++) {
        const a = i >= bpp ? row[i - bpp]! : 0;
        const b = r > 0 ? plain[r - 1]![i]! : 0;
        const c = r > 0 && i >= bpp ? plain[r - 1]![i - bpp]! : 0;
        let pred = 0;
        if (t === 1) pred = a;
        else if (t === 2) pred = b;
        else if (t === 3) pred = (a + b) >> 1;
        else if (t === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        filtered.push((row[i]! - pred) & 255);
      }
    });
    const data = deflateSync(Buffer.from(filtered));
    const file = Buffer.concat([out, Buffer.from(`7 0 obj\n<< /Type /XRef /W [1 4 1] /Size 8 /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns 6 >> /Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from(`\nendstream\nendobj\nstartxref\n${xoff}\n%%EOF\n`, 'latin1')]);
    const d = readDoc(file);
    for (const n of [3, 4, 5, 6]) assert.equal(textOf(d.get(n)), ['three', 'four', 'five', 'six'][n - 3], `${types.join('')} object ${n}`);
    assert.deepEqual(d.entries.get(2), { type: 1, a: offs[2], b: 0 });
  }
});

test('a widget\'s own default appearance string is used when its field has none', () => {
  const src = formPdf({
    50: '<< /T (person) /Kids [52 0 R 53 0 R] /FT /Tx >>',
    52: `<< ${W} /Parent 50 0 R /Rect [320 600 400 620] /DA (/Helv 9 Tf 0 g) >>`,
    53: `<< ${W} /Parent 50 0 R /Rect [320 570 400 590] >>`,
  });
  const form = readForm(src);
  assert.equal(form.fields.filter((f) => f.name.startsWith('person')).length, 1);
  const out = fill(src, { person: 'x' }).pdf;
  assert.match(appearance(out, 'person', 0).data, /\/F0 9 Tf/);
  assert.match(appearance(out, 'person', 1).data, /\/F0 12 Tf/, 'the form-wide DA says 0 (automatic), so the size is chosen to fit');
  assert.equal(get(out, 'person').value, 'x');
  const emptyKids = formPdf({ 50: '<< /T (person) /Kids [] /FT /Tx /Rect [0 0 50 20] >>' });
  assert.deepEqual(readForm(emptyKids).fields.find((f) => f.name === 'person')!.widgets.map((w) => w.object), [50]);
});
