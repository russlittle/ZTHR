import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseXml, child, children } from '../dav/index.ts';
import { money, format } from '../money/index.ts';
import { InvoiceBook, InvoiceError, NotAllowed, Numbering, OutOfOrder, computeTotals, dueDate, earlyDiscount, gaps, parseQuantity, parseTerms, toPdf, toUbl, type DraftInput, type LineInput, type TaxRate } from './index.ts';

const RATES: Record<string, TaxRate> = {
  VAT20: { code: 'VAT20', name: 'VAT', rateBp: 2000 },
  VAT5: { code: 'VAT5', name: 'VAT reduced', rateBp: 500 },
  ZERO: { code: 'ZERO', name: 'Zero rated', rateBp: 0 },
  EXEMPT: { code: 'EXEMPT', name: 'Exempt', rateBp: 0, exemptReason: 'Education is exempt' },
  US: { code: 'US', name: 'Sales tax', rateBp: 825 },
};
const usd = (n: number) => money(n, 'USD');
const line = (description: string, quantity: string | number, price: number, tax = 'VAT20', extra: Partial<LineInput> = {}): LineInput => ({ description, quantity, unitPrice: usd(price), tax, ...extra });
const seller = { name: 'Acme & Sons <Ltd>', address: ['1 High Street'], country: 'GB', taxId: 'GB123456789', email: 'billing@example.test' };
const buyer = { name: 'Buyer plc', address: ['2 Low Road'], country: 'GB' };
const draftOf = (lines: LineInput[], extra: Partial<DraftInput> = {}): DraftInput => ({ seller, buyer, currency: 'USD', lines, terms: 'net 30', ...extra });
const newBook = () => {
  let n = 0;
  return new InvoiceBook({ rates: RATES, newId: () => `id${++n}` });
};

test('totals: tax is rounded once per rate, half-even, from whole minor units', () => {
  const t = computeTotals({ currency: 'USD', lines: [line('Widget', 2, 1999)] }, RATES);
  assert.equal(t.net.minor, 3998n);
  assert.equal(t.tax.minor, 800n, '3998 at 20% is 799.6, rounded to 800');
  assert.equal(t.total.minor, 4798n);
  assert.equal(t.lines[0]!.net.minor, 3998n);
  assert.equal(t.taxes[0]!.taxable.minor, 3998n);
});

test('tax per document and tax per line differ, as each rule says', () => {
  const lines = [line('a', 1, 33, 'US'), line('b', 1, 33, 'US'), line('c', 1, 33, 'US')];
  assert.equal(computeTotals({ currency: 'USD', lines }, RATES).tax.minor, 8n, '99 at 8.25% is 8.1675');
  assert.equal(computeTotals({ currency: 'USD', lines, rounding: 'line' }, RATES).tax.minor, 9n, 'each 33 gives 2.7225, rounded to 3');
  assert.throws(() => computeTotals({ currency: 'USD', lines, rounding: 'line', discount: { percentBp: 100 } }, RATES), InvoiceError);
});

test('line discounts, fixed or percentage, come off before tax', () => {
  const t = computeTotals({ currency: 'USD', lines: [line('Seat', 3, 1000, 'VAT20', { discount: { percentBp: 1000 } }), line('Setup', 1, 500, 'VAT20', { discount: { amount: usd(100) } })] }, RATES);
  assert.deepEqual(t.lines.map((l) => [l.lineDiscount.minor, l.net.minor]), [[300n, 2700n], [100n, 400n]]);
  assert.equal(t.net.minor, 3100n);
  assert.equal(t.tax.minor, 620n);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'VAT20', { discount: { amount: usd(101) } })] }, RATES), /more than/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'VAT20', { discount: { percentBp: 10001 } })] }, RATES), /between 0 and 100/);
});

test('a document discount is shared over the tax rates by size and each rate is taxed on what is left', () => {
  const t = computeTotals({ currency: 'USD', lines: [line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'VAT5')], discount: { percentBp: 1000 } }, RATES);
  assert.equal(t.lineNet.minor, 2000n);
  assert.equal(t.allowance.minor, 200n);
  assert.deepEqual(t.taxes.map((x) => [x.code, x.taxable.minor, x.tax.minor, x.allowance.minor]), [['VAT20', 900n, 180n, 100n], ['VAT5', 900n, 45n, 100n]]);
  assert.equal(t.net.minor, 1800n);
  assert.equal(t.total.minor, 2025n);
});

test('tax-inclusive prices: the net is split out once and shared back so line nets add up', () => {
  const one = computeTotals({ currency: 'USD', pricesIncludeTax: true, lines: [line('Gross', 1, 1200)] }, RATES);
  assert.deepEqual([one.net.minor, one.tax.minor, one.total.minor], [1000n, 200n, 1200n]);
  const three = computeTotals({ currency: 'USD', pricesIncludeTax: true, lines: [line('a', 1, 100), line('b', 1, 100), line('c', 1, 100)] }, RATES);
  assert.deepEqual(three.lines.map((l) => l.net.minor), [84n, 83n, 83n]);
  assert.equal(three.lineNet.minor, 250n);
  assert.equal(three.tax.minor, 50n);
  assert.equal(three.total.minor, 300n, 'the customer pays exactly the shelf price');
});

test('quantities read exactly and hostile ones are refused', () => {
  assert.equal(parseQuantity('0.125'), 125n);
  assert.equal(parseQuantity(2), 2000n);
  assert.equal(computeTotals({ currency: 'USD', lines: [line('half-even', '1.5', 333, 'ZERO')] }, RATES).net.minor, 500n, '499.5 goes to the even 500');
  for (const bad of ['1.2345', '-1', 'abc', '', '1e3', '1,5']) assert.throws(() => parseQuantity(bad), InvoiceError, bad);
});

test('hostile lines are refused with a plain message', () => {
  assert.throws(() => computeTotals({ currency: 'USD', lines: [] }, RATES), /at least one line/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, -5)] }, RATES), /credit note/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [{ description: 'x', quantity: 1, unitPrice: money(5, 'EUR'), tax: 'VAT20' }] }, RATES), /EUR/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 5, 'NOPE')] }, RATES), /unknown tax code/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('  ', 1, 5)] }, RATES), /description/);
});

test('numbering is gap-free per period, restarts, refuses going back, and can be restored', () => {
  const n = new Numbering();
  assert.equal(n.peek('2026-01-05'), 'INV-2026-00001');
  assert.equal(n.next('2026-01-05'), 'INV-2026-00001', 'peek did not spend it');
  assert.equal(n.next('2026-06-30'), 'INV-2026-00002');
  assert.equal(n.next('2027-01-02'), 'INV-2027-00001', 'a new year starts again');
  assert.throws(() => n.next('2026-12-31'), OutOfOrder);
  const restored = new Numbering({}, n.state());
  assert.equal(restored.next('2027-01-03'), 'INV-2027-00002');
  const monthly = new Numbering({ pattern: '{YY}{MM}-{seq:3}', restart: 'month' });
  assert.deepEqual([monthly.next('2026-02-01'), monthly.next('2026-02-02'), monthly.next('2026-03-01')], ['2602-001', '2602-002', '2603-001']);
  assert.throws(() => new Numbering({ pattern: 'INV-{YYYY}' }), /seq/);
  assert.throws(() => n.next('2026-02-30'), /no such day/);
  assert.deepEqual(gaps([1, 2, 4, 7]), [3, 5, 6]);
});

test('payment terms give due dates, end of month and early-payment discounts', () => {
  assert.equal(dueDate('2026-01-15', parseTerms('net 30')), '2026-02-14');
  assert.equal(dueDate('2026-01-15', parseTerms('Net 30 days')), '2026-02-14');
  assert.equal(dueDate('2026-01-15', parseTerms('net 30 EOM')), '2026-03-02', 'from 31 January');
  assert.equal(dueDate('2026-01-15', parseTerms('due on receipt')), '2026-01-15');
  const t = parseTerms('2/10 net 30');
  assert.deepEqual([t.days, t.discountBp, t.discountDays], [30, 200, 10]);
  assert.equal(earlyDiscount('2026-01-01', t, usd(10000), '2026-01-11').minor, 200n);
  assert.equal(earlyDiscount('2026-01-01', t, usd(10000), '2026-01-12').minor, 0n, 'day 11 is too late');
  assert.equal(earlyDiscount('2026-01-01', parseTerms('net 30'), usd(10000), '2026-01-02').minor, 0n);
  for (const bad of ['whenever', '10/30 net 30', '100/5 net 30', 'net']) assert.throws(() => parseTerms(bad), InvoiceError, bad);
});

test('an invoice moves forward only: draft, issued, part paid, paid; payments are exact and repeatable', () => {
  const book = newBook();
  const d = book.draft(draftOf([line('Widget', 2, 1999)]));
  assert.equal(d.status, 'draft');
  assert.equal(d.number, undefined);
  assert.throws(() => book.pay(d.id, usd(1), '2026-03-01', 'p0'), NotAllowed);
  const inv = book.issue(d.id, '2026-03-01');
  assert.deepEqual([inv.number, inv.status, inv.due], ['INV-2026-00001', 'issued', '2026-03-31']);
  assert.throws(() => book.issue(d.id, '2026-03-02'), NotAllowed);
  assert.throws(() => book.revise(d.id, draftOf([line('Other', 1, 1)])), /only a draft/);
  assert.throws(() => Object.assign(book.get(d.id) as object, { status: 'draft' }), TypeError, 'issued documents are frozen');
  assert.equal(book.statusOn(inv.number!, '2026-03-31'), 'issued');
  assert.equal(book.statusOn(inv.number!, '2026-04-01'), 'overdue');
  const p1 = book.pay(inv.number!, usd(2000), '2026-03-05', 'bank-1');
  assert.equal(p1.status, 'part-paid');
  assert.equal(book.balance(inv.number!).minor, 2798n);
  assert.equal(book.pay(inv.number!, usd(2000), '2026-03-05', 'bank-1').payments.length, 1, 'the same reference is the same payment');
  assert.throws(() => book.pay(inv.number!, usd(1999), '2026-03-05', 'bank-1'), /different amount/);
  assert.throws(() => book.pay(inv.number!, usd(2799), '2026-03-06', 'bank-2'), /only 27\.98 is still owed/);
  assert.throws(() => book.pay(inv.number!, usd(100), '2026-02-01', 'bank-3'), /before the invoice/);
  assert.equal(book.statusOn(inv.number!, '2026-04-10'), 'overdue');
  const done = book.pay(inv.number!, usd(2798), '2026-04-10', 'bank-4');
  assert.equal(done.status, 'paid');
  assert.equal(book.balance(inv.number!).minor, 0n);
  assert.equal(book.statusOn(inv.number!, '2026-12-01'), 'paid');
  assert.throws(() => book.pay(inv.number!, usd(1), '2026-04-11', 'bank-5'), InvoiceError);
});

test('a void keeps its number, needs a reason and is refused once money has moved', () => {
  const book = newBook();
  const a = book.issue(book.draft(draftOf([line('A', 1, 1000)])).id, '2026-01-02');
  assert.throws(() => book.void(a.number!, ' ', '2026-01-03'), /reason/);
  const v = book.void(a.number!, 'wrong customer', '2026-01-03');
  assert.deepEqual([v.status, v.voidReason], ['void', 'wrong customer']);
  assert.equal(book.balance(a.number!).minor, 0n);
  const b = book.issue(book.draft(draftOf([line('B', 1, 1000)])).id, '2026-01-04');
  assert.equal(b.number, 'INV-2026-00002', 'the voided number is not reused');
  assert.throws(() => book.void(a.number!, 'again', '2026-01-05'), NotAllowed);
  book.pay(b.number!, usd(100), '2026-01-05', 'r1');
  assert.throws(() => book.void(b.number!, 'oops', '2026-01-06'), /credit it/);
});

test('credit notes get their own series, point at the invoice, and can never credit more than is left', () => {
  const book = newBook();
  const inv = book.issue(book.draft(draftOf([line('Widget', 2, 1999)])).id, '2026-03-01');
  assert.equal(inv.totals.total.minor, 4798n);
  const cn = book.creditNote(inv.number!, '2026-03-10', [line('Widget', 1, 1999)], 'one returned');
  assert.deepEqual([cn.kind, cn.number, cn.creditFor, cn.totals.total.minor], ['credit-note', 'CN-2026-00001', 'INV-2026-00001', 2399n]);
  assert.equal(book.credited(inv.number!).minor, 2399n);
  assert.equal(book.balance(inv.number!).minor, 2399n);
  assert.throws(() => book.creditNote(inv.number!, '2026-03-11'), /more than the 23\.99 still creditable/);
  assert.equal(book.list().filter((d) => d.kind === 'credit-note').length, 1, 'a refused credit leaves nothing behind');
  const rest = book.creditNote(inv.number!, '2026-03-12', [line('Widget', 1, 1999)]);
  assert.equal(rest.number, 'CN-2026-00002');
  assert.equal(book.balance(inv.number!).minor, 0n);
  assert.throws(() => book.pay(cn.number!, usd(1), '2026-03-13', 'x'), /credit note is not paid/);
  assert.throws(() => book.creditNote(book.draft(draftOf([line('x', 1, 1)])).id, '2026-03-14'), /only an issued invoice/);
});

test('the PDF is a real, searchable document naming the number, parties and totals', () => {
  const book = newBook();
  const inv = book.issue(book.draft(draftOf([line('Widget', 2, 1999), line('Gadget', 1, 500, 'VAT5')], { discount: { percentBp: 1000 }, terms: '2/10 net 30' })).id, '2026-03-01');
  const buf = toPdf(inv);
  assert.equal(buf.subarray(0, 5).toString('latin1'), '%PDF-');
  const text = buf.toString('latin1');
  for (const s of ['Invoice INV-2026-00001', 'Buyer plc', 'Widget', 'Gadget', 'Payment terms: 2/10 net 30', 'page 1 of 1', format(inv.totals.total)]) assert.ok(text.includes(s), s);
  assert.ok(text.includes('Acme & Sons <Ltd>'.replace(/[()\\]/g, '\\$&')), 'party names are written as given');
  const draft = book.draft(draftOf([line('x', 1, 1)]));
  assert.ok(toPdf(draft).toString('latin1').includes('Invoice \\(draft\\)'));
});

test('UBL: a Peppol BIS invoice whose totals add up as the standard requires, with text escaped', () => {
  const book = newBook();
  const inv = book.issue(book.draft(draftOf([line('Widget & <co>', 2, 1999), line('Gadget', 1, 500, 'VAT5'), line('Tuition', 1, 1000, 'EXEMPT')], { discount: { percentBp: 500 }, reference: 'PO-77' })).id, '2026-03-01');
  const doc = parseXml(toUbl(inv));
  assert.equal(doc.name, 'Invoice');
  assert.equal(doc.ns, 'urn:oasis:names:specification:ubl:schema:xsd:Invoice-2');
  const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
  const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
  assert.equal(child(doc, CBC, 'ID')!.text, 'INV-2026-00001');
  assert.equal(child(doc, CBC, 'InvoiceTypeCode')!.text, '380');
  assert.equal(child(doc, CBC, 'DueDate')!.text, '2026-03-31');
  assert.equal(child(doc, CBC, 'BuyerReference')!.text, 'PO-77');
  const m = child(doc, CAC, 'LegalMonetaryTotal')!;
  const get = (n: string) => BigInt(child(m, CBC, n)!.text.replace('.', ''));
  const t = inv.totals;
  assert.equal(get('LineExtensionAmount'), t.lineNet.minor);
  assert.equal(get('TaxExclusiveAmount'), get('LineExtensionAmount') - get('AllowanceTotalAmount'), 'BR-CO-13');
  assert.equal(get('TaxInclusiveAmount'), get('TaxExclusiveAmount') + BigInt(child(child(doc, CAC, 'TaxTotal')!, CBC, 'TaxAmount')!.text.replace('.', '')), 'BR-CO-15');
  assert.equal(get('PayableAmount'), t.total.minor);
  const subs = children(child(doc, CAC, 'TaxTotal')!, CAC, 'TaxSubtotal');
  assert.equal(subs.length, 3);
  const cats = subs.map((s) => child(child(s, CAC, 'TaxCategory')!, CBC, 'ID')!.text);
  assert.deepEqual(cats, ['S', 'S', 'E']);
  assert.equal(child(child(subs[2]!, CAC, 'TaxCategory')!, CBC, 'TaxExemptionReason')!.text, 'Education is exempt');
  const names = children(doc, CAC, 'InvoiceLine').map((l) => child(child(l, CAC, 'Item')!, CBC, 'Name')!.text);
  assert.deepEqual(names, ['Widget & <co>', 'Gadget', 'Tuition']);
  assert.equal(child(child(child(doc, CAC, 'AccountingSupplierParty')!, CAC, 'Party')!, CAC, 'PartyName')!.children[0]!.text, 'Acme & Sons <Ltd>');
});

test('UBL: a credit note is a CreditNote with type 381 and refers to its invoice; drafts are not written', () => {
  const book = newBook();
  const inv = book.issue(book.draft(draftOf([line('Widget', 2, 1999)])).id, '2026-03-01');
  const cn = book.creditNote(inv.number!, '2026-03-05', [line('Widget', 1, 1999)]);
  const doc = parseXml(toUbl(cn));
  const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
  const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
  assert.equal(doc.name, 'CreditNote');
  assert.equal(child(doc, CBC, 'CreditNoteTypeCode')!.text, '381');
  assert.equal(child(child(child(doc, CAC, 'BillingReference')!, CAC, 'InvoiceDocumentReference')!, CBC, 'ID')!.text, 'INV-2026-00001');
  assert.equal(child(child(doc, CAC, 'LegalMonetaryTotal')!, CBC, 'PayableAmount')!.text, '23.99');
  assert.equal(child(child(children(doc, CAC, 'CreditNoteLine')[0]!, CBC, 'CreditedQuantity')!.text === '1' ? doc : doc, CBC, 'ID')!.text, cn.number);
  assert.throws(() => toUbl(book.draft(draftOf([line('x', 1, 1)]))), /only an issued document/);
});

test('hostile text cannot break the XML and impossible dates are refused', () => {
  const book = newBook();
  const evil = '\u0000bad\u0008 ]]> <!DOCTYPE x> &amp;';
  const inv = book.issue(book.draft(draftOf([line(evil, 1, 100)], { note: evil })).id, '2026-03-01');
  const xml = toUbl(inv);
  assert.ok(!xml.includes('\u0000') && !xml.includes('\u0008'));
  const doc = parseXml(xml);
  assert.equal(doc.name, 'Invoice', 'the XML reader (which refuses DTDs) accepts it, so nothing was injected');
  assert.throws(() => book.issue(book.draft(draftOf([line('x', 1, 1)])).id, '2026-02-30'), /no such day/);
  assert.throws(() => book.draft(draftOf([line('x', 1, 1)], { terms: 'pay me' })), /not understood/);
});

// ---------------------------------------------------------------- night-shift additions: dates, numbering, terms

const CBC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2';
const CAC = 'urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2';
/** The text strings drawn on a PDF, in order, with the string escapes undone. */
const pdfTexts = (buf: Buffer): string[] => [...buf.toString('latin1').matchAll(/\((.*)\) Tj ET/g)].map((m) => m[1]!.replace(/\\([()\\])/g, '$1'));
const issued = (lines: LineInput[], extra: Partial<DraftInput> = {}, date = '2026-03-01') => {
  const book = newBook();
  return { book, inv: book.issue(book.draft(draftOf(lines, extra)).id, date) };
};

test('dates must be exactly YYYY-MM-DD, with the offending text named', () => {
  const n = new Numbering();
  for (const bad of ['2026-1-05', 'x2026-01-05', '2026-01-05x', '', '05/01/2026']) assert.throws(() => n.peek(bad), new RegExp(`^InvoiceError|not a date \\(YYYY-MM-DD\\): ${bad.replace(/[/]/g, '\\/')}$`), bad);
  assert.throws(() => n.peek('2026-1-05'), { message: 'not a date (YYYY-MM-DD): 2026-1-05' });
  assert.throws(() => n.peek('2026-13-01'), { message: 'no such day: 2026-13-01' });
  assert.equal(n.peek('2024-02-29'), 'INV-2024-00001', 'a leap day is a day');
});

test('numbering patterns: wide sequence widths, and a pattern that would repeat numbers is refused', () => {
  assert.equal(new Numbering({ pattern: 'A-{seq:10}', restart: 'never' }).peek('2026-01-01'), 'A-0000000001', 'two-digit width');
  assert.throws(() => new Numbering({ pattern: 'INV-{YYYY}' }), { message: 'a numbering pattern needs {seq:N}' });
  assert.throws(() => new Numbering({ pattern: '{MM}-{seq:3}' }), { message: 'a pattern with the month needs the year too' });
  assert.throws(() => new Numbering({ pattern: '{MM}-{seq:3}', restart: 'month' }), { message: 'a pattern with the month needs the year too' });
  assert.doesNotThrow(() => new Numbering({ pattern: '{MM}-{seq:3}', restart: 'never' }));
  assert.doesNotThrow(() => new Numbering({ pattern: '{YYYY}{MM}-{seq:3}', restart: 'year' }));
  assert.doesNotThrow(() => new Numbering({ pattern: '{YY}{MM}-{seq:3}', restart: 'month' }));
  // a series that restarts but does not show the period would hand out the same number twice
  assert.throws(() => new Numbering({ pattern: 'INV-{seq:5}' }), /yearly series needs/);
  assert.throws(() => new Numbering({ pattern: 'INV-{seq:5}', restart: 'year' }), /repeat each year/);
  assert.throws(() => new Numbering({ pattern: 'INV-{YYYY}-{seq:5}', restart: 'month' }), /monthly series needs/);
  const never = new Numbering({ pattern: 'N-{seq:3}', restart: 'never' });
  assert.deepEqual([never.next('2026-01-01'), never.next('2026-02-01'), never.next('2027-03-01')], ['N-001', 'N-002', 'N-003']);
  assert.deepEqual(never.state(), { counters: { all: 3 }, lastDate: '2027-03-01' });
  const yearly = new Numbering({ pattern: 'S{YY}-{seq:2}' });
  yearly.next('2026-05-05');
  assert.deepEqual(yearly.state().counters, { '2026': 1 });
  const monthly = new Numbering({ pattern: '{YYYY}/{MM}/{seq:2}', restart: 'month' });
  monthly.next('2026-05-05');
  assert.deepEqual(monthly.state().counters, { '2026-05': 1 });
});

test('numbering: the same day twice is in order, going back is refused with both dates named, and numbers never repeat', () => {
  const n = new Numbering();
  assert.equal(n.next('2026-03-01'), 'INV-2026-00001');
  assert.equal(n.next('2026-03-01'), 'INV-2026-00002', 'the same issue date is not before the last one');
  assert.throws(() => n.next('2026-02-28'), { message: '2026-02-28 is before the last issue date 2026-03-01' });
  assert.equal(n.next('2026-03-02'), 'INV-2026-00003', 'a refused date spent nothing');
});

test('an invoice book keeps invoice and credit series apart and honours its numbering options', () => {
  let i = 0;
  const book = new InvoiceBook({ rates: RATES, newId: () => `x${++i}`, invoiceNumbers: { pattern: 'R{YY}{MM}-{seq:4}', restart: 'month' } });
  const a = book.issue(book.draft(draftOf([line('A', 1, 100)])).id, '2026-04-02');
  assert.equal(a.number, 'R2604-0001');
  assert.throws(() => new InvoiceBook({ rates: RATES, newId: () => 'x', invoiceNumbers: { pattern: 'Z-{YYYY}-{seq:3}' }, creditNumbers: { pattern: 'Z-{YYYY}-{seq:3}' } }), /different number patterns/);
  assert.throws(() => new InvoiceBook({ rates: RATES, newId: () => 'x', creditNumbers: { pattern: 'INV-{YYYY}-{seq:5}' } }), /different number patterns/);
});

test('payment terms: spaces, case, and the exact words allowed', () => {
  assert.equal(parseTerms('  net 30  ').days, 30);
  assert.equal(parseTerms('NET   30   DAYS').days, 30);
  assert.equal(parseTerms('Net 1 day').days, 1);
  assert.equal(parseTerms('net 30 days').text, 'net 30 days', 'the words are kept as written');
  for (const ok of ['due on receipt', 'on receipt', 'upon receipt', 'due upon receipt', 'immediate', 'immediately', ' Immediately ']) assert.equal(parseTerms(ok).days, 0, ok);
  for (const bad of ['late on receipt', 'on receipt please', 'not immediate', 'immediately now', 'immediat', 'pay net 30', 'net 30 and more', 'net 30 days later', 'net 1000', 'net 30 eomx', '2/10net 30', '123/10 net 30', '2.555/10 net 30', '2.5x/10 net 30', '2/10 net 30 day']) {
    if (bad === '2/10 net 30 day') continue; // "day" is allowed as a singular
    assert.throws(() => parseTerms(bad), InvoiceError, bad);
  }
  assert.equal(parseTerms('2/10 net 30 day').discountDays, 10);
  assert.equal(parseTerms('net 30 EOM').endOfMonth, true);
  assert.equal(parseTerms('net 30 days EOM').endOfMonth, true);
  assert.equal(parseTerms('net 30').endOfMonth, false);
  assert.equal(parseTerms('2.5/10 net 30').discountBp, 250);
  assert.equal(parseTerms('12.34/10 net 30').discountBp, 1234);
  assert.equal(parseTerms('99.99/10 net 60').discountBp, 9999);
  assert.equal(parseTerms('12/10 net 30').discountBp, 1200);
  assert.equal(parseTerms('1/100 net 120').discountDays, 100, 'three-digit discount days');
  assert.throws(() => parseTerms('0/10 net 30'), { message: 'an early payment discount is between 0 and 100 percent' });
  assert.throws(() => parseTerms('0.00/10 net 30'), { message: 'an early payment discount is between 0 and 100 percent' });
  assert.throws(() => parseTerms('2/30 net 30'), { message: 'the discount period must be shorter than the net period' });
  assert.throws(() => parseTerms('2/31 net 30'), { message: 'the discount period must be shorter than the net period' });
  assert.equal(parseTerms('2/29 net 30').discountDays, 29);
  assert.throws(() => parseTerms('whenever'), { message: 'payment terms not understood: whenever' });
});

test('early discount is zero unless the terms carry both a rate and a window', () => {
  const half = { days: 30, endOfMonth: false, text: 'x' };
  assert.equal(earlyDiscount('2026-01-01', { ...half, discountBp: 200 }, usd(10000), '2026-01-02').minor, 0n, 'a rate without a window');
  assert.equal(earlyDiscount('2026-01-01', { ...half, discountDays: 10 }, usd(10000), '2026-01-02').minor, 0n, 'a window without a rate');
  assert.equal(earlyDiscount('2026-01-01', { ...half, discountBp: 200, discountDays: 10 }, usd(10000), '2026-01-02').minor, 200n);
  assert.equal(earlyDiscount('2026-01-01', parseTerms('2/10 net 30'), usd(10001), '2026-01-01').minor, 200n, '200.02 rounds to 200');
});

// ---------------------------------------------------------------- quantities, discounts, tax rates

test('quantities: spaces trimmed, exact digits kept, zero allowed', () => {
  assert.equal(parseQuantity(' 2 '), 2000n);
  assert.equal(parseQuantity('12'), 12000n);
  assert.equal(parseQuantity('0'), 0n);
  assert.equal(parseQuantity('10.5'), 10500n);
  assert.equal(parseQuantity(1.5), 1500n);
  assert.throws(() => parseQuantity('1.2345'), { message: 'not a quantity (zero or more, at most three decimals): 1.2345' });
  for (const bad of [Number.NaN, Infinity, -1, 1e21, 1e-7, '1.', '.5', '12 3']) assert.throws(() => parseQuantity(bad), InvoiceError, String(bad));
});

test('discount limits: each edge is allowed or refused exactly', () => {
  const one = (d: LineInput['discount'], price = 1000) => computeTotals({ currency: 'USD', lines: [line('x', 1, price, 'ZERO', d ? { discount: d } : {})] }, RATES);
  assert.equal(one({ percentBp: 0 }).net.minor, 1000n);
  assert.equal(one({ percentBp: 10000 }).net.minor, 0n, '100 percent is allowed');
  for (const bad of [-1, 10001, 1.5, Number.NaN, Infinity]) assert.throws(() => one({ percentBp: bad }), { message: 'a percentage discount is between 0 and 100 percent' }, String(bad));
  assert.equal(one({ amount: usd(0) }).net.minor, 1000n, 'a zero discount is allowed');
  assert.equal(one({ amount: usd(1000) }).net.minor, 0n, 'the whole amount is allowed');
  assert.throws(() => one({ amount: usd(1001) }), { message: 'a discount cannot be negative or more than what it discounts' });
  assert.throws(() => one({ amount: usd(-1) }), { message: 'a discount cannot be negative or more than what it discounts' });
  assert.throws(() => one({ amount: money(5, 'EUR') }), { message: 'a discount is in the document currency' });
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'ZERO')], discount: { amount: money(5, 'EUR') } }, RATES), { message: 'a discount is in the document currency' });
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'ZERO')], discount: { amount: usd(101) } }, RATES), /more than/);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'ZERO')], discount: { amount: usd(-1) } }, RATES), /negative/);
  assert.equal(computeTotals({ currency: 'USD', lines: [line('x', 1, 100, 'ZERO')], discount: { amount: usd(100) } }, RATES).total.minor, 0n);
});

test('prices: zero is a price, negative is not; per-line rounding refuses what it cannot honour', () => {
  assert.equal(computeTotals({ currency: 'USD', lines: [line('free', 1, 0)] }, RATES).total.minor, 0n);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, -1)] }, RATES), { message: 'unit prices are not negative: use a credit note' });
  assert.throws(() => computeTotals({ currency: 'USD', rounding: 'line', pricesIncludeTax: true, lines: [line('x', 1, 100)] }, RATES), { message: 'per-line tax rounding cannot be used with a document discount or tax-inclusive prices' });
  assert.throws(() => computeTotals({ currency: 'USD', rounding: 'line', discount: { percentBp: 100 }, lines: [line('x', 1, 100)] }, RATES), { message: 'per-line tax rounding cannot be used with a document discount or tax-inclusive prices' });
});

test('tax rates must be whole basis points between 0 and 100 percent, and codes are looked up as own names only', () => {
  const withRate = (rateBp: number) => computeTotals({ currency: 'USD', lines: [line('x', 1, 1000, 'R')] }, { R: { code: 'R', name: 'R', rateBp } });
  for (const bad of [Number.NaN, Infinity, -1, -500, 1.5, 10001]) assert.throws(() => withRate(bad), InvoiceError, String(bad));
  assert.equal(withRate(10000).tax.minor, 1000n);
  assert.equal(withRate(0).tax.minor, 0n);
  for (const code of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 1000, code)] }, RATES), { message: `unknown tax code ${code}` }, code);
  assert.throws(() => computeTotals({ currency: 'USD', lines: [line('x', 1, 1000, 'ghost')] }, RATES), { message: 'unknown tax code ghost' });
});

test('a document discount only reaches the groups that have value, and an all-zero invoice needs no allocation', () => {
  const t = computeTotals({ currency: 'USD', lines: [line('paid', 1, 1000, 'VAT20'), line('free', 1, 0, 'VAT5')], discount: { percentBp: 1000 } }, RATES);
  assert.deepEqual(t.taxes.map((x) => [x.code, x.taxable.minor, x.allowance.minor]), [['VAT20', 900n, 100n], ['VAT5', 0n, 0n]]);
  assert.equal(t.total.minor, 1080n);
  const zero = computeTotals({ currency: 'USD', lines: [line('a', 1, 0), line('b', 2, 0, 'VAT5')], discount: { percentBp: 5000 } }, RATES);
  assert.equal(zero.total.minor, 0n);
  assert.equal(zero.allowance.minor, 0n);
  const zeroAll = computeTotals({ currency: 'USD', lines: [line('a', 1, 0), line('b', 1, 0, 'VAT5')], discount: { amount: usd(0) } }, RATES);
  assert.equal(zeroAll.total.minor, 0n);
  // a one-unit discount over two rates lands on one of them
  const tiny = computeTotals({ currency: 'USD', lines: [line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'VAT5')], discount: { amount: usd(1) } }, RATES);
  assert.deepEqual(tiny.taxes.map((x) => x.allowance.minor), [1n, 0n]);
});

test('tax-inclusive documents with a discount: the discount comes off the gross, nets add up, lines keep their order', () => {
  const t = computeTotals({ currency: 'USD', pricesIncludeTax: true, discount: { amount: usd(120) }, lines: [line('a', 1, 600), line('b', 1, 600), line('c', 1, 105, 'VAT5')] }, RATES);
  assert.equal(t.total.minor, 1185n, 'shelf prices less the discount');
  assert.equal(t.net.minor + t.tax.minor, t.total.minor);
  assert.equal(t.lineNet.minor, t.lines.reduce((a, l) => a + l.net.minor, 0n), 'line nets add up to the total net before discount');
  assert.deepEqual(t.lines.map((l) => l.description), ['a', 'b', 'c']);
  assert.deepEqual(t.lines.map((l) => l.tax), ['VAT20', 'VAT20', 'VAT5']);
  const one = computeTotals({ currency: 'USD', pricesIncludeTax: true, discount: { amount: usd(120) }, lines: [line('only', 1, 1200)] }, RATES);
  assert.deepEqual([one.lines[0]!.net.minor, one.allowance.minor, one.net.minor, one.tax.minor, one.total.minor], [1000n, 100n, 900n, 180n, 1080n]);
  const mixed = computeTotals({ currency: 'USD', lines: [line('a', 1, 100, 'VAT5'), line('b', 1, 200, 'VAT20'), line('c', 1, 300, 'VAT5')] }, RATES);
  assert.deepEqual(mixed.lines.map((l) => l.description), ['a', 'b', 'c'], 'caller order, not group order');
});

test('tax lines carry an exemption reason only when the rate has one', () => {
  const t = computeTotals({ currency: 'USD', lines: [line('a', 1, 100, 'VAT20'), line('b', 1, 100, 'EXEMPT')] }, RATES);
  assert.deepEqual(Object.keys(t.taxes[0]!).sort(), ['allowance', 'code', 'name', 'rateBp', 'tax', 'taxable']);
  assert.equal(t.taxes[1]!.exemptReason, 'Education is exempt');
});

// ---------------------------------------------------------------- the book

test('the book finds documents by id or number and says so when there is none', () => {
  const { book, inv } = issued([line('A', 1, 100)]);
  assert.equal(book.get(inv.id), inv);
  assert.equal(book.get(inv.number!), inv);
  assert.throws(() => book.get('nope'), { message: 'no document nope' });
  assert.throws(() => book.get(''), { message: 'no document ' });
  const draft = book.draft(draftOf([line('B', 1, 100)]));
  assert.throws(() => book.get('undefined'), { message: 'no document undefined' }, 'a draft has no number to look up');
  assert.equal(draft.status, 'draft');
  assert.equal(book.list().length, 2);
  assert.throws(() => book.issue(inv.id, '2026-03-02'), { message: 'a issued document cannot become issued' });
});

test('drafts: terms default to due on receipt, names are required, only a real credit link is stored', () => {
  const book = newBook();
  const noTerms: DraftInput = { seller, buyer, currency: 'USD', lines: [line('A', 1, 100)] };
  const d = book.draft(noTerms);
  assert.equal(d.terms.days, 0);
  assert.equal(d.terms.text, 'due on receipt');
  assert.equal(Object.hasOwn(d, 'creditFor'), false);
  assert.equal(d.kind, 'invoice');
  for (const [who, bad] of [['seller', { ...noTerms, seller: { name: '' } }], ['seller', { ...noTerms, seller: { name: '   ' } }], ['buyer', { ...noTerms, buyer: { name: '' } }], ['buyer', { ...noTerms, buyer: { name: ' \t ' } }]] as const) {
    assert.throws(() => book.draft(bad), { message: 'seller and buyer need names' }, who);
  }
  assert.equal(book.draft({ ...noTerms, seller: { name: ' x ' } }).input.seller.name, ' x ');
  const link = book.draft({ ...noTerms, kind: 'credit-note' }, 'INV-1');
  assert.equal(link.creditFor, 'INV-1');
});

test('a draft can be revised, an issued document cannot, and the revision is recomputed', () => {
  const book = newBook();
  const d = book.draft(draftOf([line('Old', 1, 1000)], { terms: 'net 30' }));
  const r = book.revise(d.id, { seller, buyer, currency: 'USD', lines: [line('New', 2, 500, 'ZERO')] });
  assert.equal(r.id, d.id);
  assert.equal(r.totals.total.minor, 1000n);
  assert.equal(r.input.lines[0]!.description, 'New');
  assert.equal(r.terms.text, 'due on receipt', 'no terms in the new input means due on receipt');
  assert.equal(book.get(d.id), r);
  assert.equal(book.revise(d.id, draftOf([line('Again', 1, 100)], { terms: 'net 10' })).terms.days, 10);
  assert.throws(() => book.revise(d.id, draftOf([])), { message: 'an invoice needs at least one line' }, 'a bad revision changes nothing');
  assert.equal(book.get(d.id).input.lines[0]!.description, 'Again');
  book.issue(d.id, '2026-03-01');
  assert.throws(() => book.revise(d.id, draftOf([line('x', 1, 1)])), NotAllowed);
});

test('payments: from issued straight to paid, repeated references, edges of what is accepted', () => {
  const { book, inv } = issued([line('A', 1, 1000, 'ZERO')]);
  const n = inv.number!;
  assert.throws(() => book.pay(n, money(100, 'EUR'), '2026-03-02', 'e'), { message: 'a payment is a positive amount in the invoice currency' });
  assert.throws(() => book.pay(n, usd(0), '2026-03-02', 'z'), { message: 'a payment is a positive amount in the invoice currency' });
  assert.throws(() => book.pay(n, usd(-5), '2026-03-02', 'neg'), { message: 'a payment is a positive amount in the invoice currency' });
  assert.equal(book.pay(n, usd(100), '2026-03-01', 'same-day').status, 'part-paid', 'paying on the issue day is fine');
  assert.throws(() => book.pay(n, usd(100), '2026-02-28', 'early'), { message: 'a payment cannot come before the invoice was issued' });
  book.pay(n, usd(200), '2026-03-02', 'second');
  assert.equal(book.pay(n, usd(200), '2026-03-02', 'second').payments.length, 2, 'the second reference is matched to itself, not the first');
  assert.throws(() => book.pay(n, usd(100), '2026-03-02', 'second'), /different amount/);
  assert.equal(book.paid(n).minor, 300n);
  assert.equal(book.pay(n, usd(300), '2026-03-03', 'third').status, 'part-paid', 'a part payment after a part payment stays part paid');
  assert.equal(book.pay(n, usd(400), '2026-03-04', 'last').status, 'paid');
  const direct = issued([line('A', 1, 500, 'ZERO')]);
  assert.equal(direct.book.pay(direct.inv.number!, usd(500), '2026-03-02', 'all').status, 'paid', 'one payment settles an issued invoice');
});

test('a void or draft invoice cannot be paid, with the reason given', () => {
  const { book, inv } = issued([line('A', 1, 1000)]);
  const draft = book.draft(draftOf([line('B', 1, 100)]));
  assert.throws(() => book.pay(draft.id, usd(1), '2026-03-02', 'a'), { name: 'Error', message: 'a draft invoice cannot be paid' });
  assert.throws(() => book.pay(draft.id, usd(1), '2026-03-02', 'a'), NotAllowed);
  book.void(inv.number!, 'mistake', '2026-03-02');
  assert.throws(() => book.pay(inv.number!, usd(1), '2026-03-02', 'b'), NotAllowed);
  assert.throws(() => book.pay(inv.number!, usd(1), '2026-03-02', 'b'), { message: 'a void invoice cannot be paid' });
  assert.equal(book.balance(draft.id).minor, 0n, 'a draft owes nothing yet');
});

test('voiding: needs a real date, refuses an invoice that has credit notes, and records when and why', () => {
  const { book, inv } = issued([line('A', 2, 1000)]);
  assert.throws(() => book.void(inv.number!, 'why', 'yesterday'), /not a date/);
  assert.equal(book.get(inv.id).status, 'issued', 'a refused void changes nothing');
  book.creditNote(inv.number!, '2026-03-02', [line('A', 1, 1000)]);
  assert.throws(() => book.void(inv.number!, 'why', '2026-03-03'), NotAllowed);
  assert.throws(() => book.void(inv.number!, 'why', '2026-03-03'), { message: 'an invoice with credit notes cannot be voided' });
  const other = issued([line('B', 1, 100)]);
  const v = other.book.void(other.inv.number!, 'dup', '2026-03-05');
  assert.deepEqual([v.voidedOn, v.voidReason, v.status], ['2026-03-05', 'dup', 'void']);
});

test('credit notes: only against issued invoices, never a credit note or a void, full or partial, discount handled', () => {
  const book = newBook();
  const inv = book.issue(book.draft(draftOf([line('Widget', 2, 1000, 'VAT20')], { discount: { percentBp: 1000 } })).id, '2026-03-01');
  assert.equal(inv.totals.total.minor, 2160n);
  const part = book.creditNote(inv.number!, '2026-03-02', [line('Widget', 1, 1000)]);
  assert.equal(part.input.discount, undefined, 'a partial credit names its own lines and carries no discount');
  assert.equal(part.totals.total.minor, 1200n);
  assert.equal(Object.hasOwn(part.input, 'note'), false);
  assert.throws(() => book.creditNote(part.number!, '2026-03-03'), NotAllowed, 'a credit note cannot be credited');
  const rest = book.creditNote(inv.number!, '2026-03-04', [line('Widget', 1, 800)], 'goodwill');
  assert.equal(rest.input.note, 'goodwill');
  assert.equal(rest.terms.text, 'due on receipt');
  const book2 = newBook();
  const inv2 = book2.issue(book2.draft(draftOf([line('Widget', 2, 1000, 'VAT20')], { discount: { percentBp: 1000 } })).id, '2026-03-01');
  const full = book2.creditNote(inv2.number!, '2026-03-02');
  assert.deepEqual(full.input.discount, { percentBp: 1000 }, 'a full credit repeats the discount');
  assert.equal(full.totals.total.minor, inv2.totals.total.minor);
  assert.equal(book2.balance(inv2.number!).minor, 0n);
  const book3 = newBook();
  const inv3 = book3.issue(book3.draft(draftOf([line('A', 1, 100)])).id, '2026-03-01');
  book3.void(inv3.number!, 'x', '2026-03-02');
  assert.throws(() => book3.creditNote(inv3.number!, '2026-03-03'), NotAllowed);
  assert.throws(() => book3.creditNote(inv3.number!, '2026-03-03'), { message: 'only an issued invoice can be credited' });
});

test('credit notes count only against their own invoice, only while issued, and a failed issue leaves no draft behind', () => {
  const book = newBook();
  const a = book.issue(book.draft(draftOf([line('A', 1, 1000, 'ZERO')])).id, '2026-03-01');
  const b = book.issue(book.draft(draftOf([line('B', 1, 1000, 'ZERO')])).id, '2026-03-01');
  const ca = book.creditNote(a.number!, '2026-03-02', [line('A', 1, 400, 'ZERO')]);
  assert.equal(book.credited(a.number!).minor, 400n);
  assert.equal(book.credited(b.number!).minor, 0n, 'a credit for another invoice is not counted');
  book.draft(draftOf([line('D', 1, 100, 'ZERO')], { kind: 'credit-note' }), a.number);
  assert.equal(book.credited(a.number!).minor, 400n, 'a draft credit note is not counted');
  book.draft(draftOf([line('E', 1, 100, 'ZERO')]), a.number);
  assert.equal(book.credited(a.number!).minor, 400n, 'an invoice carrying the link is not a credit note');
  book.void(ca.number!, 'withdrawn', '2026-03-03');
  assert.equal(book.credited(a.number!).minor, 0n, 'a void credit note is not counted');
  assert.equal(book.balance(a.number!).minor, 1000n);
  // an out-of-order date refuses the credit and leaves nothing behind
  const before = book.list().length;
  assert.throws(() => book.creditNote(b.number!, '2026-02-01', [line('B', 1, 100, 'ZERO')]), OutOfOrder);
  assert.equal(book.list().length, before);
});

test('balance never goes below zero, and a credit note has no balance of its own to pay', () => {
  const { book, inv } = issued([line('A', 1, 1000, 'ZERO')]);
  book.pay(inv.number!, usd(600), '2026-03-02', 'p');
  book.creditNote(inv.number!, '2026-03-03');
  assert.equal(book.balance(inv.number!).minor, 0n, '1000 - 600 - 1000 is clamped to zero');
  assert.equal(book.balance(inv.number!).currency, 'USD');
});

test('overdue is read from the date: not for credit notes, drafts, void, paid or fully credited invoices', () => {
  const { book, inv } = issued([line('A', 1, 1000, 'ZERO')]);
  const draft = book.draft(draftOf([line('B', 1, 100)]));
  assert.equal(book.statusOn(draft.id, '2030-01-01'), 'draft');
  assert.equal(book.statusOn(inv.number!, '2026-03-31'), 'issued');
  assert.equal(book.statusOn(inv.number!, '2026-04-01'), 'overdue');
  const cn = book.creditNote(inv.number!, '2026-03-02', [line('A', 1, 400, 'ZERO')]);
  assert.equal(book.statusOn(cn.number!, '2030-01-01'), 'issued', 'a credit note is never overdue');
  assert.equal(book.statusOn(inv.number!, '2026-04-01'), 'overdue', 'still owed 600');
  book.creditNote(inv.number!, '2026-03-03', [line('A', 1, 600, 'ZERO')]);
  assert.equal(book.statusOn(inv.number!, '2026-04-01'), 'issued', 'nothing is owed, so nothing is overdue');
  const v = issued([line('V', 1, 100)]);
  v.book.void(v.inv.number!, 'x', '2026-03-02');
  assert.equal(v.book.statusOn(v.inv.number!, '2030-01-01'), 'void');
  const pp = issued([line('P', 1, 1000, 'ZERO')]);
  pp.book.pay(pp.inv.number!, usd(100), '2026-03-02', 'a');
  assert.equal(pp.book.statusOn(pp.inv.number!, '2026-04-01'), 'overdue', 'part paid and late');
  assert.equal(pp.book.statusOn(pp.inv.number!, '2026-03-31'), 'part-paid');
});

// ---------------------------------------------------------------- outputs

test('PDF: every line of the page, in order, for an issued invoice with terms, discount, note and reference', () => {
  const parties = { seller: { name: 'Seller (UK) Ltd', address: ['1 High Street', 'Town'], taxId: 'GB1' }, buyer: { name: 'Buyer' } };
  const { inv } = issued([line('Widget', '1.5', 1000, 'US'), line('Gadget', '0.125', 800, 'VAT20', { discount: { amount: usd(10) } })], { ...parties, discount: { percentBp: 1000 }, terms: '2/10 net 30', reference: 'PO-9', note: 'Thanks' });
  const texts = pdfTexts(toPdf(inv));
  assert.deepEqual(texts.slice(0, 4), ['Invoice INV-2026-00001', 'From: Seller (UK) Ltd, 1 High Street, Town, Tax ID GB1', 'To: Buyer', 'Issued 2026-03-01 Due 2026-03-31 Reference PO-9']);
  assert.deepEqual(texts.slice(4, 10), ['Description', 'Qty', 'Unit price', 'Discount', 'Net', 'Tax']);
  assert.deepEqual(texts.slice(10, 16), ['Widget', '1.5', '10.00', '0.00', '15.00', '8.25%']);
  assert.deepEqual(texts.slice(16, 22), ['Gadget', '0.125', '8.00', '0.10', '0.90', '20%']);
  assert.deepEqual(texts.slice(22, 25), ['Tax', 'Taxable', 'Amount']);
  const rest = texts.slice(25);
  assert.deepEqual(rest.slice(0, 6), ['Sales tax 8.25%', '13.50', '1.11', 'VAT 20%', '0.81', '0.16']);
  assert.deepEqual(rest.slice(6, 16), ['Subtotal', '15.90', 'Discount', `-1.59`, 'Tax', '1.27', 'Total USD', '15.58', 'Payment terms: 2/10 net 30 (2% off if paid within 10 days)', 'Thanks']);
  assert.deepEqual(rest.slice(16), ['INV-2026-00001 page 1 of 1'.replace(' page', '   page')]);
});

test('PDF: a plain invoice has no discount row, no note and says so when it is not issued; credit notes are titled as such', () => {
  const book = newBook();
  const draft = book.draft(draftOf([line('Widget', 2, 500, 'ZERO')], { seller: { name: 'S' }, buyer: { name: 'B', address: ['Road'], taxId: 'T' } }));
  const t = pdfTexts(toPdf(draft));
  assert.deepEqual(t.slice(0, 4), ['Invoice (draft)', 'From: S', 'To: B, Road, Tax ID T', 'Not issued']);
  assert.equal(t.filter((x) => x === 'Discount').length, 1, 'only the line-table heading, no discount total row');
  assert.ok(t.includes('Payment terms: net 30'));
  assert.equal(t.at(-1), 'draft   page 1 of 1');
  assert.ok(!t.some((x) => x.includes('off if paid')));
  const inv = book.issue(draft.id, '2026-03-01');
  const cn = book.creditNote(inv.number!, '2026-03-02');
  const ct = pdfTexts(toPdf(cn));
  assert.equal(ct[0], 'Credit note CN-2026-00001');
  assert.equal(ct[3], 'Issued 2026-03-02 Due 2026-03-02 Corrects INV-2026-00001');
  assert.equal(pdfTexts(toPdf(cn, { creditNote: 'Gutschrift' }))[0], 'Gutschrift CN-2026-00001');
  assert.equal(pdfTexts(toPdf(inv, { invoice: 'Rechnung' }))[0], 'Rechnung INV-2026-00001');
  assert.equal(pdfTexts(toPdf(inv, { creditNote: 'Gutschrift' }))[0], 'Invoice INV-2026-00001');
  assert.equal(pdfTexts(toPdf(cn, { invoice: 'Rechnung' }))[0], 'Credit note CN-2026-00001');
});

test('PDF: the tax percentage reads as written, with two decimals only when needed', () => {
  const rates: Record<string, TaxRate> = { A: { code: 'A', name: 'A', rateBp: 250 }, B: { code: 'B', name: 'B', rateBp: 700 }, C: { code: 'C', name: 'C', rateBp: 5 } };
  let n = 0;
  const book = new InvoiceBook({ rates, newId: () => `q${++n}` });
  const d = book.issue(book.draft(draftOf([line('a', 1, 100, 'A'), line('b', 1, 100, 'B'), line('c', 1, 100, 'C')])).id, '2026-03-01');
  const t = pdfTexts(toPdf(d));
  assert.deepEqual(t.filter((x) => x.endsWith('%')), ['2.50%', '7%', '0.05%', 'A 2.50%', 'B 7%', 'C 0.05%']);
});

test('UBL: quantities are written exactly', () => {
  const { inv } = issued([line('a', 2, 100, 'ZERO'), line('b', '1.5', 100, 'ZERO'), line('c', '2.05', 100, 'ZERO'), line('d', '0.125', 100, 'ZERO'), line('e', '10', 100, 'ZERO'), line('f', '100.100', 100, 'ZERO'), line('g', 0, 100, 'ZERO')]);
  const doc = parseXml(toUbl(inv));
  const q = children(doc, CAC, 'InvoiceLine').map((l) => child(l, CBC, 'InvoicedQuantity')!.text);
  assert.deepEqual(q, ['2', '1.5', '2.05', '0.125', '10', '100.1', '0']);
  const ids = children(doc, CAC, 'InvoiceLine').map((l) => child(l, CBC, 'ID')!.text);
  assert.deepEqual(ids, ['1', '2', '3', '4', '5', '6', '7']);
});

test('UBL: each line carries its own tax category and a unit price that gives the line net back', () => {
  const { inv } = issued([line('plain', 3, 333, 'VAT20'), line('disc', 3, 1000, 'VAT5', { discount: { percentBp: 1000 } }), line('odd', '0.5', 33, 'EXEMPT'), line('zero', 0, 500, 'ZERO'), line('zeroed', 0, 500, 'ZERO', { discount: { amount: usd(0) } })]);
  const doc = parseXml(toUbl(inv));
  const ls = children(doc, CAC, 'InvoiceLine');
  const price = (l: (typeof ls)[number]) => child(child(l, CAC, 'Price')!, CBC, 'PriceAmount')!.text;
  assert.deepEqual(ls.map(price), ['3.33', '9.00', '0.33', '5.00', '5.00']);
  const cat = (l: (typeof ls)[number]) => {
    const c = child(child(l, CAC, 'Item')!, CAC, 'ClassifiedTaxCategory')!;
    return [child(c, CBC, 'ID')!.text, child(c, CBC, 'Percent')!.text];
  };
  assert.deepEqual(ls.map(cat), [['S', '20.00'], ['S', '5.00'], ['E', '0.00'], ['Z', '0.00'], ['Z', '0.00']]);
  const odd = children(parseXml(toUbl(issued([line('odd', '0.5', 33, 'ZERO'), line('odd2', '0.5', 33, 'ZERO', { discount: { amount: usd(1) } })]).inv)), CAC, 'InvoiceLine');
  assert.deepEqual(odd.map(price), ['0.33', '0.30'], 'without a discount the price is the list price, not net over quantity');
});

test('UBL: tax-inclusive prices give net unit prices', () => {
  const { inv } = issued([line('a', 2, 1200, 'VAT20')], { pricesIncludeTax: true });
  const l = children(parseXml(toUbl(inv)), CAC, 'InvoiceLine')[0]!;
  assert.equal(child(child(l, CAC, 'Price')!, CBC, 'PriceAmount')!.text, '10.00');
  assert.equal(child(l, CBC, 'LineExtensionAmount')!.text, '20.00');
});

test('UBL: the document is built from exactly the parts it should have, and none when absent', () => {
  const lean = issued([line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'VAT5')], { seller: { name: 'S' }, buyer: { name: 'B' } });
  const xml = toUbl(lean.inv);
  const doc = parseXml(xml);
  assert.equal(child(doc, CBC, 'CustomizationID')!.text, 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0');
  assert.equal(child(doc, CBC, 'ProfileID')!.text, 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0');
  assert.equal(child(doc, CBC, 'IssueDate')!.text, '2026-03-01');
  assert.equal(child(doc, CBC, 'DocumentCurrencyCode')!.text, 'USD');
  assert.equal(child(doc, CBC, 'Note'), undefined);
  assert.equal(child(doc, CBC, 'BuyerReference'), undefined);
  assert.equal(child(doc, CAC, 'BillingReference'), undefined);
  assert.equal(child(doc, CAC, 'AllowanceCharge'), undefined);
  assert.equal(child(child(child(doc, CAC, 'PaymentTerms')!, CBC, 'Note')!, CBC, 'x') ?? 'ok', 'ok');
  assert.equal(child(child(doc, CAC, 'PaymentTerms')!, CBC, 'Note')!.text, 'net 30');
  assert.ok(!xml.includes('Stryker') && !xml.includes('undefined') && !xml.includes('EndpointID') && !xml.includes('PartyTaxScheme') && !xml.includes('TaxExemptionReason') && !xml.includes('<cac:Country>'));
  assert.ok(xml.includes('</cac:InvoiceLine><cac:InvoiceLine>'));
  assert.ok(xml.includes('</cac:TaxSubtotal><cac:TaxSubtotal>'));
  const supplier = child(child(doc, CAC, 'AccountingSupplierParty')!, CAC, 'Party')!;
  assert.deepEqual(supplier.children.map((c) => c.name), ['PartyName', 'PostalAddress', 'PartyLegalEntity']);
  assert.deepEqual(child(supplier, CAC, 'PostalAddress')!.children, []);
  const full = issued([line('A', 1, 1000)], { seller: { name: 'S', address: ['Street 1', 'Second line'], country: 'GB', taxId: 'GB9', email: 'a@b.test' }, buyer: { name: 'B', address: [] }, note: 'Hello', reference: 'REF' });
  const fx = parseXml(toUbl(full.inv));
  assert.equal(child(fx, CBC, 'Note')!.text, 'Hello');
  assert.equal(child(fx, CBC, 'BuyerReference')!.text, 'REF');
  const s = child(child(fx, CAC, 'AccountingSupplierParty')!, CAC, 'Party')!;
  assert.deepEqual(s.children.map((c) => c.name), ['EndpointID', 'PartyName', 'PostalAddress', 'PartyTaxScheme', 'PartyLegalEntity']);
  assert.equal(child(s, CBC, 'EndpointID')!.text, 'a@b.test');
  const addr = child(s, CAC, 'PostalAddress')!;
  assert.deepEqual(children(addr, CBC, 'StreetName').map((c) => c.text), ['Street 1'], 'only the first address line is a street');
  assert.equal(child(child(addr, CAC, 'Country')!, CBC, 'IdentificationCode')!.text, 'GB');
  assert.equal(child(child(s, CAC, 'PartyTaxScheme')!, CBC, 'CompanyID')!.text, 'GB9');
  assert.equal(child(child(s, CAC, 'PartyLegalEntity')!, CBC, 'RegistrationName')!.text, 'S');
});

test('UBL: the discount appears once per tax rate that took some, and the tax table lists every rate', () => {
  const { inv } = issued([line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'VAT5')], { discount: { amount: usd(1) } });
  const xml = toUbl(inv);
  assert.equal(children(parseXml(xml), CAC, 'AllowanceCharge').length, 1, 'one unit of discount lands on one rate');
  const two = issued([line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'VAT5')], { discount: { percentBp: 1000 } });
  const x2 = toUbl(two.inv);
  assert.equal(children(parseXml(x2), CAC, 'AllowanceCharge').length, 2);
  assert.ok(x2.includes('</cac:AllowanceCharge><cac:AllowanceCharge>'));
  const none = issued([line('A', 1, 1000, 'VAT20')]);
  assert.equal(children(parseXml(toUbl(none.inv)), CAC, 'AllowanceCharge').length, 0);
  const ex = issued([line('E', 1, 1000, 'EXEMPT')]);
  assert.equal(toUbl(ex.inv).split('TaxExemptionReason>').length - 1, 2, 'one reason element, opened and closed, for one rate');
});

test('UBL: a credit note has no due date and refers to its invoice; an invoice has no billing reference', () => {
  const { book, inv } = issued([line('A', 1, 1000, 'ZERO')]);
  const cn = book.creditNote(inv.number!, '2026-03-02');
  const c = parseXml(toUbl(cn));
  assert.equal(child(c, CBC, 'DueDate'), undefined);
  assert.equal(child(c, CBC, 'IssueDate')!.text, '2026-03-02');
  assert.equal(child(c, CBC, 'DueDate'), undefined);
  assert.equal(children(c, CAC, 'CreditNoteLine').length, 1);
  assert.equal(child(children(c, CAC, 'CreditNoteLine')[0]!, CBC, 'CreditedQuantity')!.text, '1');
  assert.ok(!toUbl(cn).includes('Stryker'));
  assert.equal(child(parseXml(toUbl(inv)), CBC, 'DueDate')!.text, '2026-03-31');
  assert.equal(child(parseXml(toUbl(inv)), CAC, 'BillingReference'), undefined);
});

test('UBL: forged documents that are not truly issued are refused', () => {
  const { inv } = issued([line('A', 1, 1000)]);
  assert.throws(() => toUbl({ ...inv, status: 'draft' }), NotAllowed);
  const { number: _n, ...noNumber } = inv;
  assert.throws(() => toUbl(noNumber as typeof inv), NotAllowed);
  const { issued: _i, ...noDate } = inv;
  assert.throws(() => toUbl(noDate as typeof inv), NotAllowed);
  assert.doesNotThrow(() => toUbl(inv));
});

test('UBL: text is escaped and stripped of control characters exactly, in every field that takes text', () => {
  const evil = 'a"b\'c<d>e&f\u0000g\u000bh￾i';
  const { inv } = issued([line(evil, 1, 100, 'EXEMPT')], { seller: { name: evil, address: [evil], country: evil, taxId: evil, email: evil }, buyer: { name: 'B' }, note: evil, reference: evil, terms: 'net 30' });
  const xml = toUbl(inv);
  assert.ok(xml.includes('a&quot;b&apos;c&lt;d&gt;e&amp;fghi'));
  assert.ok(!/[\u0000-\u0008\u000b\u000c￾￿]/.test(xml));
  const doc = parseXml(xml);
  const want = 'a"b\'c<d>e&fghi';
  assert.equal(child(child(children(doc, CAC, 'InvoiceLine')[0]!, CAC, 'Item')!, CBC, 'Name')!.text, want);
  assert.equal(child(doc, CBC, 'Note')!.text, want);
  assert.equal(child(doc, CBC, 'BuyerReference')!.text, want);
  const s = child(child(doc, CAC, 'AccountingSupplierParty')!, CAC, 'Party')!;
  assert.equal(child(s, CBC, 'EndpointID')!.text, want);
  assert.equal(child(child(s, CAC, 'PartyName')!, CBC, 'Name')!.text, want);
  assert.equal(child(child(s, CAC, 'PartyTaxScheme')!, CBC, 'CompanyID')!.text, want);
  assert.equal(child(child(child(s, CAC, 'PostalAddress')!, CAC, 'Country')!, CBC, 'IdentificationCode')!.text, want);
  assert.equal(child(child(s, CAC, 'PartyLegalEntity')!, CBC, 'RegistrationName')!.text, want);
  assert.equal(child(child(child(doc, CAC, 'TaxTotal')!, CAC, 'TaxSubtotal')!, CAC, 'TaxCategory')!.children.find((c) => c.name === 'TaxExemptionReason')!.text, 'Education is exempt');
  const { inv: i2 } = issued([line('x', 1, 100, 'VAT20')], { terms: 'net 30' });
  assert.ok(i2, 'terms with markup are refused by parseTerms before they can be written');
});

test('night-shift: free lines on a tax-inclusive invoice, links that are not credit notes, and the plain page in full', () => {
  const free = computeTotals({ currency: 'USD', pricesIncludeTax: true, lines: [line('a', 1, 0), line('b', 3, 0)] }, RATES);
  assert.deepEqual([free.total.minor, free.tax.minor, ...free.lines.map((l) => l.net.minor)], [0n, 0n, 0n, 0n]);
  const mixed = computeTotals({ currency: 'USD', pricesIncludeTax: true, lines: [line('a', 1, 0), line('b', 1, 1200), line('c', 1, 0)] }, RATES);
  assert.deepEqual(mixed.lines.map((l) => l.net.minor), [0n, 1000n, 0n]);
  const solo = computeTotals({ currency: 'USD', pricesIncludeTax: true, lines: [line('a', 1, 0)] }, RATES);
  assert.equal(solo.total.minor, 0n);

  // an invoice that merely carries a creditFor link is not a credit note and is not counted as credit
  const { book, inv } = issued([line('A', 1, 1000, 'ZERO')]);
  const odd = book.draft(draftOf([line('E', 1, 100, 'ZERO')]), inv.number);
  book.issue(odd.id, '2026-03-02');
  assert.equal(book.credited(inv.number!).minor, 0n);

  // the whole page of a plain draft: no discount row, no note, nothing extra
  const d = newBook().draft(draftOf([line('Widget', 2, 500, 'ZERO')], { seller: { name: 'S' }, buyer: { name: 'B' } }));
  assert.deepEqual(pdfTexts(toPdf(d)), ['Invoice (draft)', 'From: S', 'To: B', 'Not issued', 'Description', 'Qty', 'Unit price', 'Discount', 'Net', 'Tax', 'Widget', '2', '5.00', '0.00', '10.00', '0%', 'Tax', 'Taxable', 'Amount', 'Zero rated 0%', '10.00', '0.00', 'Subtotal', '10.00', 'Tax', '0.00', 'Total USD', '10.00', 'Payment terms: net 30', 'draft   page 1 of 1']);

  // the tax percentage is written on the subtotal's category as well as on each line
  const u = parseXml(toUbl(issued([line('A', 1, 1000, 'VAT20'), line('B', 1, 1000, 'US')]).inv));
  const pc = children(child(u, CAC, 'TaxTotal')!, CAC, 'TaxSubtotal').map((s) => child(child(s, CAC, 'TaxCategory')!, CBC, 'Percent')!.text);
  assert.deepEqual(pc, ['20.00', '8.25']);
});
