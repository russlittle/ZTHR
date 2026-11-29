import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { pdf } from '../pdf/index.ts';
import { Encrypted, Name, PdfDocument, PdfError, PdfString, Ref, UnsupportedFilter, decodeStream, execute, itemsToText, mergePlan, parseObjectText, parseRanges, parseToUnicode, rotatePlan, splitPlan } from './index.ts';
import type { Dict, Stream } from './index.ts';

const lat = (s: string) => Buffer.from(s, 'latin1');

/** A small PDF written by hand: numbered object bodies, a classic cross-reference table, and the given trailer entries. */
const handmade = (objs: Record<number, string | Buffer>, trailer = '/Root 1 0 R', o: { header?: string } = {}): Buffer => {
  const parts: Buffer[] = [lat(o.header ?? '%PDF-1.7\n')];
  let len = parts[0]!.length;
  const offs: Record<number, number> = {};
  const max = Math.max(...Object.keys(objs).map(Number));
  for (const n of Object.keys(objs).map(Number)) {
    offs[n] = len;
    const b = Buffer.concat([lat(`${n} 0 obj\n`), Buffer.isBuffer(objs[n]) ? (objs[n] as Buffer) : lat(objs[n] as string), lat('\nendobj\n')]);
    parts.push(b);
    len += b.length;
  }
  let x = `xref\n0 ${max + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= max; n++) x += n in offs ? `${String(offs[n]).padStart(10, '0')} 00000 n \n` : '0000000000 00000 f \n';
  parts.push(lat(`${x}trailer\n<< /Size ${max + 1} ${trailer} >>\nstartxref\n${len}\n%%EOF\n`));
  return Buffer.concat(parts);
};
const stream = (dict: string, data: string | Buffer) => Buffer.concat([lat(`<< ${dict} /Length ${Buffer.byteLength(data as string)} >>\nstream\n`), Buffer.isBuffer(data) ? data : lat(data), lat('\nendstream')]);

const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
const onePage = (content: string, extra = '', res = '/Resources << /Font << /F1 5 0 R >> >>') =>
  handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${res} /Contents 4 0 R ${extra} >>`,
    4: stream('', content),
    5: font,
  });

const qpdf = (b: Buffer): string | undefined => {
  const dir = mkdtempSync(join(tmpdir(), 'pdfparse-'));
  try {
    const f = join(dir, 'x.pdf');
    writeFileSync(f, b);
    const r = spawnSync('qpdf', ['--check', f], { encoding: 'utf8' });
    if (r.error) return undefined;
    return r.status === 0 || r.status === 3 ? `${r.status}:${r.stdout}${r.stderr}` : `FAIL ${r.status}: ${r.stdout}${r.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const checked = (b: Buffer, what: string) => {
  const r = qpdf(b);
  if (r !== undefined) assert.ok(r.startsWith('0:'), `${what}: ${r}`);
};

const threePages = () => pdf([{ h: 'Alpha page' }, { p: 'First (page) body \\ text.' }, { space: 700 }, { h: 'Beta page' }, { p: 'Second page body.' }, { space: 700 }, { h: 'Gamma page' }, { p: 'Third page body.' }], { title: 'Three', author: 'Ana' });

test('object syntax: strings with escapes and nesting, hex, names with #xx, numbers, references, comments, nested containers', () => {
  const o = parseObjectText('<< /A (a\\(b\\)\\n\\101 (nested) c\\\nd) /B <48656C6C6F2> /C /Name#20With#23 /D [1 -2 3.5 .25 +7 true false null 12 0 R] % a comment\n /E << /F [ << /G 1 >> ] >> >>') as Dict;
  assert.equal((o.get('A') as PdfString).bytes.toString('latin1'), 'a(b)\nA (nested) cd');
  assert.deepEqual((o.get('B') as PdfString).bytes, Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20]), 'an odd hex digit is completed with 0');
  assert.equal((o.get('C') as Name).name, 'Name With#');
  const d = o.get('D') as unknown[];
  assert.deepEqual(d.slice(0, 8), [1, -2, 3.5, 0.25, 7, true, false, null]);
  assert.ok(d[8] instanceof Ref && d[8].num === 12 && d[8].gen === 0);
  assert.equal((((o.get('E') as Dict).get('F') as Dict[])[0]!).get('G'), 1);
});

test('object syntax errors are errors, not hangs: unclosed things, junk, nesting bombs', () => {
  for (const bad of ['(never ends', '<< /A 1', '[1 2', '<48 6', '<< 1 2 >>', '<< /A >>', '@@', '[1 foo]']) assert.throws(() => parseObjectText(bad), PdfError, bad);
  assert.throws(() => parseObjectText('['.repeat(2000)), /nested too deeply/);
});

test('a PDF made by the pdf block: pages, document info, text by page, and positions', () => {
  const doc = PdfDocument.open(threePages());
  assert.equal(doc.version, '1.7');
  assert.equal(doc.rebuilt, false);
  assert.equal(doc.pageCount, 3);
  assert.deepEqual(doc.info(), { title: 'Three', author: 'Ana', producer: 'zthr pdf' });
  assert.equal(doc.encryption(), undefined);
  assert.match(doc.pageText(0), /^Alpha page\nFirst \(page\) body \\ text\.\n1 of 3$/);
  assert.match(doc.pageText(1), /^Beta page\nSecond page body\.\n2 of 3$/);
  const items = doc.pageItems(0);
  const head = items.find((i) => i.text === 'Alpha page')!;
  assert.deepEqual([head.x, head.size, head.page, head.font], [56, 16, 0, 'F2']);
  const body = items.find((i) => i.text.startsWith('First'))!;
  assert.ok(head.y > body.y, 'the heading is above the body');
  assert.equal(body.size, 11);
  assert.ok(body.x2 > body.x);
  assert.equal(doc.text().split('\n\n').length, 3);
  assert.equal(doc.pages()[0]!.width.toFixed(2), '595.28');
});

test('text operators: Td, TD, T*, Tm, TJ kerning, quote operators, and graphics-state scaling', () => {
  const doc = PdfDocument.open(onePage(`BT /F1 12 Tf 14 TL 100 700 Td (Line one) Tj 0 -14 Td (Line two) Tj T* (Line three) Tj (Four) ' ET
BT /F1 10 Tf 1 0 0 1 300 500 Tm [(W) 80 (ord) -600 (gap)] TJ ET
q 2 0 0 2 0 0 cm BT /F1 10 Tf 50 100 Td (Scaled) Tj ET Q
BT /F1 9 Tf 0 -20 TD (After TD) Tj ET`));
  const by = (t: string) => doc.pageItems(0).find((i) => i.text === t)!;
  assert.deepEqual([by('Line one').x, by('Line one').y], [100, 700]);
  assert.deepEqual([by('Line two').x, by('Line two').y], [100, 686]);
  assert.deepEqual([by('Line three').x, by('Line three').y], [100, 672]);
  assert.deepEqual([by('Four').y], [658]);
  assert.deepEqual([by('W').x, by('W').y], [300, 500]);
  assert.ok(by('ord').x < 300 + 10 * 0.5 && by('ord').x > 300 + 4, 'a positive TJ number pulls the next text back');
  assert.ok(by('gap').x - by('ord').x > 5, 'a large negative number pushes it out');
  assert.deepEqual([by('Scaled').x, by('Scaled').y, by('Scaled').size], [100, 200, 20]);
  assert.deepEqual([by('After TD').x, by('After TD').y], [0, -20]);
});

test('lines are assembled by baseline, left to right, with a space only where there is a gap', () => {
  const t = (text: string, x: number, y: number, x2: number) => ({ text, x, y, x2, size: 10, font: 'F', page: 0 });
  assert.equal(itemsToText([t('world', 60, 100, 90), t('Hello', 10, 100.3, 50), t('next', 10, 80, 30)]), 'Hello world\nnext');
  assert.equal(itemsToText([t('Hel', 10, 100, 25), t('lo', 25.5, 100, 35)]), 'Hello', 'no gap, no space');
  assert.equal(itemsToText([]), '');
});

test('fonts: a ToUnicode map with ranges and two-byte codes, /Differences, and MacRoman', () => {
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
2 beginbfchar <0003> <0020> <0041> <00E9> endbfchar
1 beginbfrange <0010> <0012> <0061> endbfrange
1 beginbfrange <0020> <0021> [<0058> <0059005A>] endbfrange
endcmap`;
  const parsed = parseToUnicode(cmap);
  assert.equal(parsed.twoByte, true);
  assert.deepEqual([...parsed.map].map(([k, v]) => [k, v]), [[3, ' '], [0x41, 'é'], [0x10, 'a'], [0x11, 'b'], [0x12, 'c'], [0x20, 'X'], [0x21, 'YZ']]);
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R /F2 7 0 R /F3 8 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 12 Tf 10 700 Td <0010001100120003004100200021> Tj ET BT /F2 12 Tf 10 650 Td (a\\001b\\002) Tj ET BT /F3 12 Tf 10 600 Td (caf\\216) Tj ET'),
    5: '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode 6 0 R >>',
    6: stream('', cmap),
    7: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /Differences [1 /fi /Euro 2 /eacute] >> >>',
    8: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /MacRomanEncoding >>',
  });
  const d = PdfDocument.open(doc);
  const texts = d.pageItems(0).map((i) => i.text);
  assert.deepEqual(texts, ['abc éXYZ', 'aﬁbé'.replace('é', 'é'), 'café']);
});

test('a page tree inherits Resources, MediaBox and Rotate from above, nests, and a loop is refused', () => {
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 3 /MediaBox [0 0 100 200] /Rotate 90 /Resources << /Font << /F1 9 0 R >> >> >>',
    3: '<< /Type /Pages /Parent 2 0 R /Kids [4 0 R 5 0 R] /Count 2 /MediaBox [0 0 300 400] >>',
    4: '<< /Type /Page /Parent 3 0 R /Contents 7 0 R >>',
    5: '<< /Type /Page /Parent 3 0 R /Rotate 0 /Contents 8 0 R >>',
    6: '<< /Type /Page /Parent 2 0 R /CropBox [10 10 60 60] /Contents 8 0 R >>',
    7: stream('', 'BT /F1 12 Tf 10 10 Td (first) Tj ET'),
    8: stream('', 'BT /F1 12 Tf 10 10 Td (other) Tj ET'),
    9: font,
  };
  const d = PdfDocument.open(handmade(objs));
  assert.deepEqual(d.pages().map((p) => [p.width, p.height, p.rotate]), [[300, 400, 90], [300, 400, 0], [50, 50, 90]]);
  assert.equal(d.pageText(0), 'first', 'the font came from the root of the tree');
  const loop = { ...objs, 3: '<< /Type /Pages /Parent 2 0 R /Kids [2 0 R] /Count 1 >>' };
  assert.throws(() => PdfDocument.open(handmade(loop)).pages(), /loops back/);
});

test('an incremental update: the newest version of an object wins, found through Prev', () => {
  const base = onePage('BT /F1 12 Tf 10 10 Td (original) Tj ET');
  const startOld = Number(/startxref\n(\d+)/.exec(base.toString('latin1'))![1]);
  const body = stream('', 'BT /F1 12 Tf 10 10 Td (revised) Tj ET');
  const at = base.length;
  const obj = Buffer.concat([lat('4 0 obj\n'), body, lat('\nendobj\n')]);
  const x = at + obj.length;
  const upd = Buffer.concat([base, obj, lat(`xref\n4 1\n${String(at).padStart(10, '0')} 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R /Prev ${startOld} >>\nstartxref\n${x}\n%%EOF\n`)]);
  const d = PdfDocument.open(upd);
  assert.equal(d.rebuilt, false);
  assert.equal(d.pageText(0), 'revised');
  assert.equal(PdfDocument.open(base).pageText(0), 'original');
  const loop = Buffer.from(upd.toString('latin1').replace(`/Prev ${startOld}`, `/Prev ${x}`), 'latin1');
  assert.equal(PdfDocument.open(loop).rebuilt, true, 'a Prev loop is damage, and the file is rebuilt by scanning');
});

test('a cross-reference stream with PNG predictor and a compressed object stream', () => {
  const objs: [number, string][] = [[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>'], [5, font]];
  let table = '';
  let body = '';
  for (const [n, s] of objs) {
    table += `${n} ${body.length} `;
    body += `${s} `;
  }
  const objstm = deflateSync(lat(table + body));
  const header = lat('%PDF-1.5\n%\xe2\xe3\n');
  const content = deflateSync(lat('BT /F1 12 Tf 20 20 Td (compressed) Tj ET'));
  const p4 = Buffer.concat([lat(`4 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, lat('\nendstream\nendobj\n')]);
  const p6 = Buffer.concat([lat(`6 0 obj\n<< /Type /ObjStm /N ${objs.length} /First ${table.length} /Filter /FlateDecode /Length ${objstm.length} >>\nstream\n`), objstm, lat('\nendstream\nendobj\n')]);
  const o4 = header.length;
  const o6 = o4 + p4.length;
  const o7 = o6 + p6.length;
  // rows: type(1) offset(2) gen/index(1)
  const rows = [[0, 0, 255], [2, 6, 0], [2, 6, 1], [2, 6, 2], [1, o4, 0], [2, 6, 3], [1, o6, 0], [1, o7, 0]];
  // PNG "Up" predictor, 4 columns: each row is the difference from the one above.
  const plain = Buffer.concat(rows.map((r) => Buffer.from([r[0]!, r[1]! >> 8, r[1]! & 255, r[2]!])));
  const predicted = Buffer.concat(rows.map((_r, i) => Buffer.concat([Buffer.from([2]), Buffer.from(plain.subarray(i * 4, i * 4 + 4).map((v, k) => (v - (i ? plain[(i - 1) * 4 + k]! : 0)) & 255))])));
  const xs = deflateSync(predicted);
  const p7 = Buffer.concat([lat(`7 0 obj\n<< /Type /XRef /Size 8 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> /Length ${xs.length} >>\nstream\n`), xs, lat('\nendstream\nendobj\n')]);
  const file = Buffer.concat([header, p4, p6, p7, lat(`startxref\n${o7}\n%%EOF\n`)]);
  const d = PdfDocument.open(file);
  assert.equal(d.rebuilt, false);
  assert.equal(d.version, '1.5');
  assert.equal(d.pageCount, 1);
  assert.equal(d.pageText(0), 'compressed');
});

test('a damaged file is rebuilt by scanning: a bad startxref, a truncated tail, objects in a stream found again', () => {
  const good = onePage('BT /F1 12 Tf 10 10 Td (survivor) Tj ET');
  const s = good.toString('latin1');
  const badStart = Buffer.from(s.replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1');
  const a = PdfDocument.open(badStart);
  assert.deepEqual([a.rebuilt, a.pageText(0)], [true, 'survivor']);
  const cut = good.subarray(0, s.indexOf('xref\n0 6'));
  assert.equal(PdfDocument.open(cut).rebuilt, true, 'no trailer at all: the catalog is found by its type');
  assert.equal(PdfDocument.open(cut).pageText(0), 'survivor');
  const wrongOffsets = Buffer.from(s.replace(/(\d{10}) 00000 n/, '0000000009 00000 n'), 'latin1');
  assert.equal(PdfDocument.open(wrongOffsets).pageText(0), 'survivor');
  assert.throws(() => PdfDocument.open(lat('%PDF-1.4\n1 0 obj\n<< /Foo 1 >>\nendobj\n')), /catalog/);
  assert.throws(() => PdfDocument.open(lat('hello, this is not a PDF')), /no %PDF- header/);
});

test('a stream whose /Length is wrong or indirect is still read to its endstream', () => {
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 6 0 R >> >> /Contents 4 0 R >>',
    4: lat('<< /Length 5 0 R >>\nstream\nBT /F1 12 Tf 10 10 Td (indirect) Tj ET\nendstream'),
    5: '9999',
    6: font,
  });
  assert.equal(PdfDocument.open(doc).pageText(0), 'indirect');
});

test('stream filters: ASCIIHex, ASCII85, RunLength and Flate in a chain; predictors; the unsupported are named', () => {
  const mk = (filter: string, raw: Buffer, parms = ''): Stream => ({ dict: parseObjectText(`<< /Filter ${filter} ${parms} >>`) as Dict, raw });
  assert.equal(decodeStream(mk('/ASCIIHexDecode', lat('48 65 6C6c 6F>'))).toString(), 'Hello');
  assert.equal(decodeStream(mk('/ASCIIHexDecode', lat('48656C6C6F2>'))).toString('latin1'), 'Hello ');
  assert.equal(decodeStream(mk('/ASCII85Decode', lat('87cURD]i,"Ebo80~>'))).toString(), 'Hello World!');
  assert.equal(decodeStream(mk('/ASCII85Decode', lat('z~>'))).length, 4);
  assert.equal(decodeStream(mk('/RunLengthDecode', Buffer.from([2, 65, 66, 67, 254, 68, 128]))).toString(), 'ABCDDD');
  assert.equal(decodeStream(mk('[/ASCII85Decode /FlateDecode]', lat(`${deflateSync(lat('chained')).toString('latin1').length ? a85(deflateSync(lat('chained'))) : ''}`))).toString(), 'chained');
  assert.throws(() => decodeStream(mk('/DCTDecode', Buffer.alloc(4))), (e) => e instanceof UnsupportedFilter && e.filter === 'DCTDecode');
  assert.throws(() => decodeStream(mk('/ASCII85Decode', lat('abÿcd'))), PdfError);
  assert.throws(() => decodeStream(mk('/FlateDecode', lat('not zlib'))), /cannot be inflated/);
});

/** ASCII85 for the chain test above. */
function a85(b: Buffer): string {
  let out = '';
  for (let i = 0; i < b.length; i += 4) {
    const chunk = b.subarray(i, i + 4);
    const pad = 4 - chunk.length;
    let v = 0;
    for (let k = 0; k < 4; k++) v = v * 256 + (chunk[k] ?? 0);
    if (v === 0 && !pad) out += 'z';
    else {
      let s = '';
      for (let k = 0; k < 5; k++) {
        s = String.fromCharCode((v % 85) + 33) + s;
        v = Math.floor(v / 85);
      }
      out += s.slice(0, 5 - pad);
    }
  }
  return `${out}~>`;
}

test('decompression bombs are stopped at the limit, not inflated', () => {
  const bomb = deflateSync(Buffer.alloc(50 * 1024 * 1024));
  assert.ok(bomb.length < 100_000, 'a small file...');
  const s: Stream = { dict: parseObjectText('<< /Filter /FlateDecode >>') as Dict, raw: bomb };
  assert.throws(() => decodeStream(s, 1024 * 1024), /expands past the limit/);
  assert.equal(decodeStream(s, 64 * 1024 * 1024).length, 50 * 1024 * 1024);
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
    4: Buffer.concat([lat(`<< /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`), bomb, lat('\nendstream')]),
  });
  assert.deepEqual(PdfDocument.open(doc, { maxStreamBytes: 1 << 20 }).pageItems(0), [], 'a page whose content will not decode has no text, and the rest of the file is still readable');
});

test('a page with an unsupported image filter still gives its text; other pages are unaffected', () => {
  const d = PdfDocument.open(
    handmade({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 6 0 R >> /XObject << /Im 5 0 R >> >> /Contents [4 0 R] >>',
      4: stream('', 'q /Im Do Q BT /F1 10 Tf 5 5 Td (with image) Tj ET BI /W 1 /H 1 ID \u0001EI BT (hidden?) Tj ET EI'),
      5: lat('<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode /Length 3 >>\nstream\nabc\nendstream'),
      6: font,
    }),
  );
  assert.equal(d.pageText(0), 'with image');
});

test('a form XObject contributes its text, placed by its matrix', () => {
  const d = PdfDocument.open(
    handmade({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Fm 5 0 R >> >> /Contents 4 0 R >>',
      4: stream('', 'q 1 0 0 1 100 200 cm /Fm Do Q'),
      5: stream('/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Matrix [1 0 0 1 10 20] /Resources << /Font << /F1 6 0 R >> >>', 'BT /F1 10 Tf 0 0 Td (in a form) Tj ET'),
      6: font,
    }),
  );
  const [it] = d.pageItems(0);
  assert.deepEqual([it!.text, it!.x, it!.y], ['in a form', 110, 220]);
});

test('encrypted files are recognised and described, and refused for text and edits', () => {
  const enc = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>', 4: stream('', 'BT (x) Tj ET'), 5: '<< /Filter /Standard /V 4 /R 4 /Length 128 /CF << /StdCF << /CFM /AESV2 >> >> /O (x) /U (y) /P -4 >>' }, '/Root 1 0 R /Encrypt 5 0 R');
  const d = PdfDocument.open(enc);
  assert.deepEqual(d.encryption(), { filter: 'Standard', version: 4, revision: 4, keyBits: 128, method: 'AES-128' });
  assert.throws(() => d.pageText(0), Encrypted);
  assert.throws(() => execute(splitPlan(1, { every: 1 }), [d]), Encrypted);
  assert.equal(d.pageCount, 1, 'the structure can still be read');
  assert.equal(PdfDocument.open(threePages()).encryption(), undefined);
});

test('limits: file size, object count, page count', () => {
  assert.throws(() => PdfDocument.open(threePages(), { maxBytes: 100 }), /over 100 bytes/);
  assert.throws(() => PdfDocument.open(threePages(), { maxPages: 2 }).pages(), /too many pages/);
  const many = handmade(Object.fromEntries([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, '<< /Type /Pages /Kids [] /Count 0 >>'], ...Array.from({ length: 50 }, (_, i) => [i + 3, '1'])]));
  const damaged = many.subarray(0, many.toString('latin1').indexOf('xref\n0'));
  assert.throws(() => PdfDocument.open(damaged, { maxObjects: 10 }), /too many objects/);
  assert.equal(PdfDocument.open(damaged, { maxObjects: 100 }).objectCount, 52);
});

test('page ranges: one-based, inclusive, open-ended, in the order written, and refused when wrong', () => {
  assert.deepEqual(parseRanges('1-3,5,7-', 8), [0, 1, 2, 4, 6, 7]);
  assert.deepEqual(parseRanges('3,1', 3), [2, 0]);
  assert.deepEqual(parseRanges('-2', 5), [0, 1]);
  for (const bad of ['0', '4', '2-1', '1-9', 'a', '', '1,,2', '--']) assert.throws(() => parseRanges(bad, 3), PdfError, bad);
});

test('plans: split by count and by ranges, merge, rotate', () => {
  assert.deepEqual(splitPlan(5, { every: 2 }).outputs.map((o) => o.pages.map((p) => p.page)), [[0, 1], [2, 3], [4]]);
  assert.deepEqual(splitPlan(5, { ranges: '1-2;4,5' }).outputs.map((o) => o.pages.map((p) => p.page)), [[0, 1], [3, 4]]);
  assert.throws(() => splitPlan(5, { every: 0 }), PdfError);
  assert.deepEqual(mergePlan([2, 1]).outputs[0]!.pages, [{ doc: 0, page: 0 }, { doc: 0, page: 1 }, { doc: 1, page: 0 }]);
  assert.deepEqual(rotatePlan(3, -90, '2').outputs[0]!.pages.map((p) => p.rotate), [0, 270, 0]);
  assert.throws(() => rotatePlan(3, 45), /multiple of 90/);
});

test('split: each piece is a valid PDF with its own pages and nothing from the others', () => {
  const src = PdfDocument.open(threePages());
  const out = execute(splitPlan(3, { every: 1 }), [src]);
  assert.equal(out.length, 3);
  out.forEach((o, i) => {
    const d = PdfDocument.open(o.pdf);
    assert.equal(d.rebuilt, false);
    assert.equal(d.pageCount, 1);
    assert.match(d.pageText(0), new RegExp(['Alpha', 'Beta', 'Gamma'][i]!));
    assert.ok(!['Alpha', 'Beta', 'Gamma'].filter((_x, j) => j !== i).some((w) => d.pageText(0).includes(w)), 'no text from the others');
    assert.ok(o.pdf.length < threePages().length, 'smaller than the whole');
    checked(o.pdf, o.name);
  });
  const reordered = execute(splitPlan(3, { ranges: '3,1' }), [src])[0]!;
  const d = PdfDocument.open(reordered.pdf);
  assert.deepEqual([d.pageText(0).split('\n')[0], d.pageText(1).split('\n')[0]], ['Gamma page', 'Alpha page']);
  checked(reordered.pdf, 'reordered');
});

test('a page that inherited its fonts from the page tree keeps them when split out', () => {
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 300] /Resources << /Font << /F1 7 0 R >> >> >>',
    3: '<< /Type /Page /Parent 2 0 R /Contents 5 0 R >>',
    4: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R >>',
    5: stream('', 'BT /F1 12 Tf 10 10 Td (one) Tj ET'),
    6: stream('', 'BT /F1 12 Tf 10 10 Td (two) Tj ET'),
    7: font,
  };
  const src = PdfDocument.open(handmade(objs));
  const [second] = execute(splitPlan(2, { ranges: '2' }), [src]);
  const d = PdfDocument.open(second!.pdf);
  assert.deepEqual([d.pageText(0), d.pages()[0]!.width], ['two', 300]);
  checked(second!.pdf, 'inherited');
});

test('merge: two documents become one in order, each page keeping its own text', () => {
  const a = PdfDocument.open(threePages());
  const b = PdfDocument.open(onePage('BT /F1 12 Tf 10 10 Td (appended page) Tj ET'));
  const [m] = execute(mergePlan([a.pageCount, b.pageCount]), [a, b]);
  const d = PdfDocument.open(m!.pdf);
  assert.equal(d.pageCount, 4);
  assert.deepEqual([0, 1, 2, 3].map((i) => d.pageText(i).split('\n')[0]), ['Alpha page', 'Beta page', 'Gamma page', 'appended page']);
  assert.equal(d.version, '1.7');
  checked(m!.pdf, 'merged');
});

test('rotate: the turn is added to what each page already had, only on the chosen pages', () => {
  const src = PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', 3: '<< /Type /Page /Parent 2 0 R /Rotate 90 /MediaBox [0 0 10 10] >>', 4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>' }));
  const [r] = execute(rotatePlan(2, 270, '1'), [src]);
  assert.deepEqual(PdfDocument.open(r!.pdf).pages().map((p) => p.rotate), [0, 0], '90 + 270 is a full turn');
  const [s] = execute(rotatePlan(2, 90), [src]);
  assert.deepEqual(PdfDocument.open(s!.pdf).pages().map((p) => p.rotate), [180, 90]);
  checked(s!.pdf, 'rotated');
});

test('copying does not drag the source document along: links to other pages are cut, and no stray pages appear', () => {
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [6 0 R 8 0 R] /Contents 5 0 R >>',
    4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>',
    5: stream('', 'q Q'),
    6: '<< /Type /Annot /Subtype /Link /Rect [0 0 10 10] /Dest [4 0 R /Fit] /P 3 0 R >>',
    8: '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] /Contents (note) /P 3 0 R >>',
  };
  const src = PdfDocument.open(handmade(objs));
  const [o] = execute(splitPlan(2, { ranges: '1' }), [src]);
  const d = PdfDocument.open(o!.pdf);
  assert.equal(d.pageCount, 1);
  assert.ok(d.objectCount <= 8, `only what page 1 needs: ${d.objectCount}`);
  const annots = d.pages()[0]!.dict.get('Annots') as Ref[];
  assert.equal(annots.length, 2);
  assert.equal(((d.get(annots[0]!) as Dict).get('Dest') as unknown[])[0], null, 'the link to the other page now goes nowhere');
  assert.equal((d.get(annots[1]!) as Dict).get('P'), null);
  assert.equal(((d.get(annots[1]!) as Dict).get('Contents') as PdfString).text, 'note');
  checked(o!.pdf, 'annots');
});

test('plans that name pages that are not there, or nothing, are refused', () => {
  const src = PdfDocument.open(threePages());
  assert.throws(() => execute({ outputs: [{ name: 'x', pages: [{ doc: 0, page: 9 }] }] }, [src]), /no page 10/);
  assert.throws(() => execute({ outputs: [{ name: 'x', pages: [] }] }, [src]), /no pages/);
  assert.throws(() => execute({ outputs: [{ name: 'x', pages: [{ doc: 3, page: 0 }] }] }, [src]), /document 4/);
});

// ---------------------------------------------------------------- hostile input

const withTail = (good: Buffer, from: string, to: string): Buffer => Buffer.from(good.toString('latin1').replace(from, to), 'latin1');

test('a cross-reference table that stops making sense is given up on, and the file is rebuilt, never read forever', () => {
  const good = onePage('BT /F1 12 Tf 10 10 Td (survivor) Tj ET');
  for (const junk of ['<< >>', '[ ]', '(text)', '/Name', '{', '0 1\n0000000000 65535 f \n<< >>']) {
    const d = PdfDocument.open(withTail(good, 'xref\n0 6', `xref\n${junk}\n0 6`));
    assert.equal(d.rebuilt, true, junk);
    assert.equal(d.pageText(0), 'survivor', junk);
  }
  for (const head of ['x 1', '0 x', '-1 1', '0 -1', '0 1.5', '0.5 1', '0 99999999']) {
    const d = PdfDocument.open(withTail(good, 'xref\n0 6', `xref\n${head}\n0 6`));
    assert.equal(d.rebuilt, true, head);
  }
  assert.equal(PdfDocument.open(good).rebuilt, false);
});

/** The good file with a cross-reference stream (given dictionary text and data) appended as its newest section. */
function withXrefStream(good: Buffer, dictText: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const at = good.length;
  return Buffer.concat([good, lat(`9 0 obj\n<< /Type /XRef ${dictText} /Length ${data.length} >>\nstream\n`), data, lat(`\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`)]);
}

test('a cross-reference stream that claims billions of objects, or has an index that makes no sense, is given up on', () => {
  const good = onePage('BT /F1 12 Tf 10 10 Td (survivor) Tj ET');
  const cases: [string, Buffer][] = [
    ['no field widths and a huge size', Buffer.alloc(0)],
    ['one byte per row', Buffer.alloc(4)],
  ];
  const w0 = withXrefStream(good, '/Size 4000000000 /W [0 0 0] /Root 1 0 R');
  assert.equal(PdfDocument.open(w0).rebuilt, true);
  assert.equal(PdfDocument.open(w0).pageText(0), 'survivor');
  for (const [what, data] of cases) assert.equal(PdfDocument.open(withXrefStream(good, `/Size 4000000000 /W [1 1 1] /Root 1 0 R`, data)).rebuilt, true, what);
  for (const index of ['[0 1.5]', '[-1 2]', '[0 -2]', '[(a) 1]', '[0 600000]', '[0 300000 300000 300000]', '7', '<< >>']) {
    const d = PdfDocument.open(withXrefStream(good, `/Size 9 /W [1 1 1] /Index ${index} /Root 1 0 R`, Buffer.alloc(30)));
    assert.equal(d.rebuilt, true, index);
    assert.equal(d.pageText(0), 'survivor', index);
  }
  for (const w of ['5', '(x)', '[1 1]', '[1 1 1 1]', '[1 9 1]', '[-1 1 1]', '<< >>']) assert.equal(PdfDocument.open(withXrefStream(good, `/Size 9 /W ${w} /Root 1 0 R`, Buffer.alloc(30))).rebuilt, true, w);
});

test('run-length data that claims a great run is stopped at the limit before any of it is made', () => {
  const mk = (raw: Buffer): Stream => ({ dict: parseObjectText('<< /Filter /RunLengthDecode >>') as Dict, raw });
  const bomb = Buffer.concat(Array.from({ length: 20 }, () => Buffer.from([129, 0x41])));
  assert.throws(() => decodeStream(mk(bomb), 1000), /expands past the limit/);
  assert.equal(decodeStream(mk(bomb), 2560).length, 2560);
  assert.throws(() => decodeStream(mk(bomb), 2559), /expands past the limit/);
  assert.equal(decodeStream(mk(Buffer.from([255, 7])), 2).toString('latin1'), '\x07\x07');
  assert.throws(() => decodeStream(mk(Buffer.from([255, 7])), 1), /expands past the limit/);
  assert.equal(decodeStream(mk(Buffer.from([0, 65, 1, 66, 67, 128, 9, 9])), 100).toString(), 'ABC');
  assert.equal(decodeStream(mk(Buffer.from([5, 65, 66])), 100).toString(), 'AB', 'a copy run cut short by the end of the data');
  assert.equal(decodeStream(mk(Buffer.from([255])), 100).length, 0, 'a repeat with no byte to repeat gives nothing');
  assert.equal(decodeStream(mk(Buffer.from([0, 65, 254])), 100).toString(), 'A');
  assert.equal(decodeStream(mk(Buffer.alloc(0)), 100).length, 0);
});

test('objects linked one to the next, tens of thousands deep, are copied into a split file without overflowing the stack', () => {
  const depth = 30_000;
  const objs: Record<number, string> = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Chain 10 0 R >>',
  };
  for (let n = 10; n < 10 + depth; n++) objs[n] = n + 1 < 10 + depth ? `<< /Next ${n + 1} 0 R >>` : '<< /End true >>';
  const doc = PdfDocument.open(handmade(objs));
  const out = execute(splitPlan(1, { every: 1 }), [doc])[0]!.pdf;
  const again = PdfDocument.open(out);
  assert.equal(again.pageCount, 1);
  assert.ok(again.objectCount >= depth + 3);
  // the chain is whole: walk it to its end
  let cur = again.pages()[0]!.dict.get('Chain');
  let steps = 0;
  while (cur instanceof Ref) {
    const o = again.get(cur) as Dict;
    steps++;
    cur = o.get('Next');
  }
  assert.equal(steps, depth);
});

test('a ring of objects that refer to one another is copied once each', () => {
  const doc = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Ring 10 0 R >>',
    10: '<< /Next 11 0 R >>',
    11: '<< /Next 12 0 R /Self 11 0 R >>',
    12: '<< /Next 10 0 R >>',
  }));
  const again = PdfDocument.open(execute(splitPlan(1, { every: 1 }), [doc])[0]!.pdf);
  assert.equal(again.objectNumbers().length, 3 + 3, 'catalog, pages, page and the three in the ring');
});

test('a form that draws itself many times over, several levels down, is refused instead of drawn billions of times', () => {
  const calls = Array.from({ length: 100 }, () => '/Fm Do').join(' ');
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /Fm 5 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 12 Tf 10 10 Td (before) Tj ET /Fm Do'),
    5: stream('/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /XObject << /Fm 5 0 R >> /Font << /F1 6 0 R >> >>', `BT /F1 12 Tf 10 10 Td (x) Tj ET ${calls}`),
    6: font,
  });
  const d = PdfDocument.open(doc);
  const t0 = Date.now();
  assert.throws(() => d.pageItems(0), (e: unknown) => e instanceof PdfError && /too many form XObjects/.test((e as Error).message));
  assert.ok(Date.now() - t0 < 20_000, 'and quickly');
});

test('form XObjects used a reasonable number of times, nested or side by side, still give all their text', () => {
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /A 5 0 R /B 7 0 R >> /Font << /F1 6 0 R >> >> /Contents 4 0 R >>',
    4: stream('', '/A Do /A Do /B Do'),
    5: stream('/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /XObject << /B 7 0 R >> /Font << /F1 6 0 R >> >>', 'BT /F1 12 Tf 10 10 Td (a) Tj ET /B Do'),
    6: font,
    7: stream('/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /Font << /F1 6 0 R >> >>', 'BT /F1 12 Tf 10 50 Td (b) Tj ET'),
  });
  assert.deepEqual(PdfDocument.open(doc).pageItems(0).map((i) => i.text), ['a', 'b', 'a', 'b', 'b']);
});

test('a character map cannot climb past the last code point, and cannot grow without limit', () => {
  const past = parseToUnicode('1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0000> <0005> <DBFFDFFE> endbfrange');
  assert.deepEqual([...past.map].map(([k, v]) => [k, v.codePointAt(0)]), [[0, 0x10fffe], [1, 0x10ffff]]);
  const lone = parseToUnicode('1 beginbfrange <0000> <0001> <DBFFDFFF> endbfrange');
  assert.equal(lone.map.size, 1);
  const spread = (n: number) => Array.from({ length: n }, (_, i) => `<${(i * 0x10000).toString(16).padStart(8, '0')}> <${(i * 0x10000 + 0xffff).toString(16).padStart(8, '0')}> <0041>`).join(' ');
  const wide = `1 beginbfrange ${spread(20)} endbfrange`;
  assert.throws(() => parseToUnicode(wide), (e: unknown) => e instanceof PdfError && /too many entries/.test((e as Error).message));
  const chars = `1 beginbfchar ${Array.from({ length: 70_000 }, (_, i) => `<${(i % 65536).toString(16).padStart(4, '0')}> <0041>`).join(' ')} endbfchar`;
  assert.equal(parseToUnicode(chars).map.size, 65536);
  const arrays = `1 beginbfrange ${Array.from({ length: 20 }, (_, i) => `<${(i * 0x1000).toString(16).padStart(4, '0')}> <${(i * 0x1000 + 0xfff).toString(16).padStart(4, '0')}> <0041>`).join(' ')} endbfrange`;
  assert.equal(parseToUnicode(arrays).map.size, 20 * 0x1000);
  // a map that cannot be used leaves the font on its own encoding, and the page still has its text
  const big = spread(20);
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 12 Tf 10 10 Td (plain) Tj ET'),
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>',
    6: stream('', `1 beginbfrange ${big} endbfrange`),
  });
  assert.equal(PdfDocument.open(doc).pageText(0), 'plain');
});

test('an object stream is read one object at a time: a bad neighbour does not spoil a good object', () => {
  const body = '<< /Type /Catalog /Pages 2 0 R >> @@@@ << /Type /Pages /Kids [3 0 R] /Count 1 >> << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>';
  const first = body.indexOf('<< /Type /Catalog');
  const table = `1 0 10 ${body.indexOf('@@@@')} 2 ${body.indexOf('<< /Type /Pages')} 3 ${body.indexOf('<< /Type /Page ')} `;
  const data = `${table}${body}`;
  void first;
  const file = handmade({ 7: stream(`/Type /ObjStm /N 4 /First ${table.length}`, data) }, '/Root 1 0 R');
  const d = PdfDocument.open(file);
  assert.equal(d.rebuilt, true);
  assert.deepEqual(d.pages().length, 1);
  assert.throws(() => d.get(new Ref(10, 0)), PdfError);
  assert.ok(d.get(new Ref(1, 0)) instanceof Map);
});

test('an object stream with a header that makes no sense is refused', () => {
  const make = (head: string) => handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 7: stream('/Type /ObjStm /N 2 /First 10', `${head} << >> << >>`) });
  for (const head of ['1 x 2 5', '1 -5 2 5', '1 1.5 2 5', '1.5 1 2 5']) {
    const d = PdfDocument.open(make(head));
    assert.ok(d.objectCount >= 1, head);
  }
});

// ---------------------------------------------------------------- reading strings and objects

test('a PDF string is text by its byte-order mark: UTF-16BE, UTF-8, or Latin-1 when there is none', () => {
  const t = (...b: number[]) => new PdfString(Buffer.from(b)).text;
  assert.equal(t(0xfe, 0xff, 0x00, 0x41, 0x20, 0xac), 'A€');
  assert.equal(t(0xef, 0xbb, 0xbf, 0x41, 0xc3, 0xa9), 'Aé');
  assert.equal(t(0xfe, 0x41), 'þA', 'half a UTF-16 mark is not one');
  assert.equal(t(0xff, 0xfe, 0x41), 'ÿþA', 'nor is the little-endian mark');
  assert.equal(t(0x41, 0xff), 'Aÿ');
  assert.equal(t(0xef, 0xbb, 0x41), 'ï»A');
  assert.equal(t(0xef, 0x41, 0xbf), 'ïA¿');
  assert.equal(t(0x41, 0xbb, 0xbf), 'A»¿');
  assert.equal(t(0xfe), 'þ');
  assert.equal(t(0xef, 0xbb), 'ï»');
  assert.equal(t(), '');
  assert.equal(t(0xfe, 0xff), '');
  assert.equal(t(0xef, 0xbb, 0xbf), '');
  assert.equal(t(0xe9), 'é');
});

const str = (src: string) => (parseObjectText(src) as PdfString).bytes;

test('literal strings: every escape, octal of one to three digits, line continuations, balanced parentheses', () => {
  assert.deepEqual([...str('(\\n\\r\\t\\b\\f\\(\\)\\\\)')], [10, 13, 9, 8, 12, 40, 41, 92]);
  assert.deepEqual([...str('(\\101\\60\\7\\0000)')], [65, 48, 7, 0, 48]);
  assert.deepEqual([...str('(\\12x)')], [10, 120]);
  assert.deepEqual([...str('(\\8\\9\\q\\ )')], [56, 57, 113, 32]);
  assert.deepEqual([...str('(\\777)')], [255], 'octal wraps to a byte');
  assert.deepEqual([...str('(\\1234)')], [83, 52], 'at most three octal digits');
  assert.deepEqual([...str('(a\\\r\nb\\\rc\\\nd\\\r\r)')], [97, 98, 99, 100, 13], 'a backslash before a line end joins the lines (CR LF counts once)');
  assert.deepEqual([...str('(a(b(c)d)e)')], [97, 40, 98, 40, 99, 41, 100, 41, 101]);
  assert.deepEqual([...str('()')], []);
  assert.deepEqual([...str('(a\nb\r\nc)')], [97, 10, 98, 13, 10, 99]);
  assert.throws(() => parseObjectText('(a\\'), /never ends/);
  assert.throws(() => parseObjectText('(a(b)'), /never ends/);
  assert.throws(() => parseObjectText('(\\1'), /never ends/);
  assert.throws(() => parseObjectText('('), /never ends/);
  assert.deepEqual([...str('(\\18)')], [1, 56], 'a non-octal digit stops the octal');
  assert.deepEqual([...str('(\\07)')], [7]);
});

test('hex strings: whitespace between digits, odd digits, bad characters, no end', () => {
  assert.deepEqual([...str('<4 1\n4\t2\r4 3 >')], [0x41, 0x42, 0x43]);
  assert.deepEqual([...str('<>')], []);
  assert.deepEqual([...str('<aBcD>')], [0xab, 0xcd]);
  assert.deepEqual([...str('<7>')], [0x70]);
  assert.throws(() => parseObjectText('<41 4g>'), /bad character in a hex string/);
  assert.throws(() => parseObjectText('<41'), /never ends/);
  assert.throws(() => parseObjectText('<'), /never ends/);
  assert.deepEqual([...str('<41\x0c42>')], [0x41, 0x42], 'a form feed is white space');
  assert.deepEqual([...str('<41\x0042>')], [0x41, 0x42], 'so is a null');
});

test('names, numbers, keywords and references in the places they can go wrong', () => {
  assert.equal((parseObjectText('/A#42C') as Name).name, 'ABC');
  assert.equal((parseObjectText('/A#4') as Name).name, 'A#4');
  assert.equal((parseObjectText('/') as Name).name, '');
  assert.equal((parseObjectText('/a/b') as Name).name, 'a');
  assert.deepEqual(parseObjectText('[/a/b(c)<41>[1]<<>>]'), [new Name('a'), new Name('b'), new PdfString(Buffer.from('c')), new PdfString(Buffer.from('A')), [1], new Map()]);
  assert.deepEqual(parseObjectText('[+.5 -.5 1. -0 007 1.50 +3]'), [0.5, -0.5, 1, -0, 7, 1.5, 3]);
  assert.throws(() => parseObjectText('[1 0 Rx]'), /unexpected keyword "Rx"/);
  assert.deepEqual(parseObjectText('[3 0 4 5 R]'), [3, 0, new Ref(4, 5)]);
  assert.deepEqual(parseObjectText('[1 0 R]'), [new Ref(1, 0)]);
  assert.deepEqual(parseObjectText('[1 2 R]'), [new Ref(1, 2)]);
  assert.deepEqual(parseObjectText('[1 2 3]'), [1, 2, 3]);
  assert.throws(() => parseObjectText('[1.5 0 R]'), /unexpected keyword "R"/);
  assert.throws(() => parseObjectText('[-1 0 R]'), /unexpected keyword "R"/, 'a negative number is not an object number');
  assert.throws(() => parseObjectText('[1 -1 R]'), /unexpected keyword "R"/, 'nor a negative generation');
  assert.equal(parseObjectText('true'), true);
  assert.equal(parseObjectText('false'), false);
  assert.equal(parseObjectText('null'), null);
  assert.throws(() => parseObjectText('trueish'), /unexpected keyword "trueish"/);
  assert.throws(() => parseObjectText('abcdefghijklmnopqrstuvwxyz'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'unexpected keyword "abcdefghijklmnopqrst"');
  assert.throws(() => parseObjectText(')'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'unexpected character ")"');
  assert.throws(() => parseObjectText('   '), (e: unknown) => e instanceof PdfError && (e as Error).message === 'unexpected end of data');
  assert.throws(() => parseObjectText(''), /unexpected end of data/);
  assert.throws(() => parseObjectText('% only a comment'), /unexpected end of data/);
  assert.deepEqual(parseObjectText('% c1\r% c2\n [ 1 % c3\n 2 ]'), [1, 2]);
  assert.deepEqual(parseObjectText('\x00\t\n\x0c\r [1]'), [1]);
  assert.throws(() => parseObjectText('[1 2'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'an array that never ends');
  assert.throws(() => parseObjectText('[1 endobj]'), (e: unknown) => e instanceof PdfError && /unexpected keyword/.test((e as Error).message));
  assert.equal(((parseObjectText('<</A 1 /A 2 /B 3>>')) as Dict).get('A'), 1, 'the first of a repeated key stands');
  assert.deepEqual([...(parseObjectText('<</A 1 /A 2 /B 3>>') as Dict).keys()], ['A', 'B']);
  assert.throws(() => parseObjectText('<< (a) 1 >>'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a dictionary key that is not a name');
  assert.throws(() => parseObjectText('<< /A >>'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a dictionary key with no value');
  assert.throws(() => parseObjectText('<< /A'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'unexpected end of data');
  assert.throws(() => parseObjectText('<< /A 1'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a dictionary that never ends');
  assert.throws(() => parseObjectText('<<'), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a dictionary that never ends');
  assert.deepEqual([...(parseObjectText('<</A 1>>>') as Dict).keys()], ['A']);
  assert.equal((parseObjectText('<</A <</B 2>> >>') as Dict).size, 1);
  const big = `<< ${Array.from({ length: 100_001 }, (_, i) => `/k${i} 1`).join(' ')} >>`;
  assert.throws(() => parseObjectText(big), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a dictionary that is too large');
  assert.equal((parseObjectText(`<< ${Array.from({ length: 100_000 }, (_, i) => `/k${i} 1`).join(' ')} >>`) as Dict).size, 100_000);
  assert.throws(() => parseObjectText(`[${'['.repeat(5)}`, 3), /nested too deeply/);
  assert.deepEqual(parseObjectText('[[[1]]]', 4), [[[1]]]);
  assert.throws(() => parseObjectText('[[[1]]]', 3), /nested too deeply/);
  assert.throws(() => parseObjectText('<</A <</B 1>>>>', 2), /nested too deeply/);
  assert.equal((parseObjectText('<</A <</B 1>>>>', 3) as Dict).size, 1);
  assert.throws(() => parseObjectText('[1 }]'), PdfError);
  assert.deepEqual(parseObjectText('[1]x'), [1], 'only the first object is read');
});

// ---------------------------------------------------------------- filters

const flate = (b: Buffer) => deflateSync(b);
/** PNG-filters rows of raw bytes with the given filter type, independently of the decoder. */
function pngFilter(rows: Buffer[], types: number[], bpp: number): Buffer {
  const out: number[] = [];
  rows.forEach((row, r) => {
    out.push(types[r]!);
    for (let i = 0; i < row.length; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = r > 0 ? rows[r - 1]![i]! : 0;
      const c = r > 0 && i >= bpp ? rows[r - 1]![i - bpp]! : 0;
      const t = types[r]!;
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
      out.push((row[i]! - pred) & 255);
    }
  });
  return Buffer.from(out);
}

test('PNG predictors: every filter type, with pixels of one, three and two bytes, over several rows', () => {
  const rowsFor = (n: number, len: number) => Array.from({ length: n }, (_, r) => Buffer.from(Array.from({ length: len }, (_, i) => (r * 53 + i * 37 + (i * i * 11) + 200 * (i % 3)) & 255)));
  const cases: { parms: string; row: number; bpp: number }[] = [
    { parms: '/Colors 3 /Columns 5', row: 15, bpp: 3 },
    { parms: '/Colors 1 /BitsPerComponent 16 /Columns 6', row: 12, bpp: 2 },
    { parms: '/Columns 9', row: 9, bpp: 1 },
    { parms: '/Colors 1 /BitsPerComponent 1 /Columns 20', row: 3, bpp: 1 },
    { parms: '/Colors 4 /BitsPerComponent 4 /Columns 5', row: 10, bpp: 2 },
  ];
  for (const c of cases) {
    for (const type of [0, 1, 2, 3, 4]) {
      const rows = rowsFor(4, c.row);
      const filtered = pngFilter(rows, [type, type, type, type], c.bpp);
      const s: Stream = { dict: parseObjectText(`<< /Filter /FlateDecode /DecodeParms << /Predictor 15 ${c.parms} >> >>`) as Dict, raw: flate(filtered) };
      assert.deepEqual(decodeStream(s), Buffer.concat(rows), `${c.parms} type ${type}`);
    }
    const rows = rowsFor(6, c.row);
    const mixed = pngFilter(rows, [0, 1, 2, 3, 4, 2], c.bpp);
    const s: Stream = { dict: parseObjectText(`<< /Filter /FlateDecode /DecodeParms << /Predictor 12 ${c.parms} >> >>`) as Dict, raw: flate(mixed) };
    assert.deepEqual(decodeStream(s), Buffer.concat(rows), `${c.parms} mixed`);
  }
});

test('predictor parameters: defaults, values below 10 leave the data alone, nonsense is refused, a cut row is dropped', () => {
  const ds = (parms: string, raw: Buffer, filter = '/FlateDecode') => decodeStream({ dict: parseObjectText(`<< /Filter ${filter} /DecodeParms ${parms} >>`) as Dict, raw });
  const plain = Buffer.from([1, 2, 3, 4]);
  assert.deepEqual(ds('<< /Predictor 1 /Columns 2 >>', flate(plain)), plain);
  assert.deepEqual(ds('<< /Predictor 2 /Columns 2 >>', flate(plain)), plain, 'TIFF prediction is not applied');
  assert.deepEqual(ds('<< /Predictor 9 /Columns 2 >>', flate(plain)), plain);
  assert.deepEqual(ds('<< >>', flate(plain)), plain);
  assert.deepEqual(ds('<< /Predictor 10 >>', flate(Buffer.from([0, 9, 0, 8, 0, 7]))), Buffer.from([9, 8, 7]), 'one column of one byte by default');
  assert.deepEqual(ds('<< /Predictor 10 /Columns 2 >>', flate(Buffer.from([0, 1, 2, 0, 3]))), Buffer.from([1, 2]), 'a cut last row is dropped');
  assert.deepEqual(ds('<< /Predictor 10 /Columns 2 >>', flate(Buffer.from([0, 1, 2, 0, 3, 4]))), Buffer.from([1, 2, 3, 4]));
  assert.deepEqual(ds('<< /Predictor 10 /Columns 2 >>', flate(Buffer.alloc(0))), Buffer.alloc(0));
  assert.throws(() => ds('<< /Predictor 10 /Columns 2 >>', flate(Buffer.from([7, 1, 2]))), /unknown PNG predictor/);
  assert.throws(() => ds('<< /Predictor 10 /Columns 0 >>', flate(plain)), /impossible predictor width/);
  assert.throws(() => ds('<< /Predictor 10 /Columns -3 >>', flate(plain)), /impossible predictor width/);
  assert.throws(() => ds('<< /Predictor 10 /Columns 20000000 >>', flate(plain)), /impossible predictor width/);
  assert.throws(() => ds('<< /Predictor 10 /Columns 16777217 >>', flate(plain)), /impossible predictor width/);
  assert.deepEqual(ds('<< /Predictor 10 /Columns 16777216 >>', flate(plain)), Buffer.alloc(0), 'the widest row allowed');
  assert.throws(() => ds('<< /Predictor 10 /Columns /x >>', flate(plain)), /impossible predictor width/);
  assert.throws(() => ds('<< /Predictor 10 /Colors 0 /Columns 2 >>', flate(plain)), /impossible predictor width/);
  assert.throws(() => ds('<< /Predictor 10 /BitsPerComponent 0 /Columns 2 >>', flate(plain)), /impossible predictor width/);
  assert.deepEqual(ds('[<< /Predictor 12 /Columns 2 >>]', flate(Buffer.from([2, 5, 6, 2, 1, 1]))), Buffer.from([5, 6, 6, 7]));
  assert.deepEqual(ds('<< /Predictor 12 /Columns 2 >>', flate(Buffer.from([2, 5, 6, 2, 1, 1])), '[/FlateDecode]'), Buffer.from([5, 6, 6, 7]));
  assert.deepEqual(ds('null', flate(plain)), plain);
});

test('ASCII85: groups of every length, the z shortcut, white space, and the end marker', () => {
  const dec = (s: string) => decodeStream({ dict: parseObjectText('<< /Filter /ASCII85Decode >>') as Dict, raw: lat(s) });
  for (let n = 0; n <= 11; n++) {
    const b = Buffer.from(Array.from({ length: n }, (_, i) => (i * 61 + 7) & 255));
    assert.deepEqual(dec(a85(b)), b, `${n} bytes`);
    assert.deepEqual(dec(a85(b).replace(/(.{3})/g, '$1 \n\t')), b, `${n} bytes with white space`);
  }
  assert.deepEqual(dec('zz~>'), Buffer.alloc(8));
  assert.deepEqual(dec('87cURD]i,"Ebo80'), Buffer.from('Hello World!'), 'no end marker is needed');
  assert.deepEqual(dec('87cURD]i,"Ebo80~>garbage ÿ'), Buffer.from('Hello World!'), 'nothing after the marker counts');
  assert.deepEqual(dec('87cUR~>'), Buffer.from('Hell'));
  assert.deepEqual(dec('8~>'), Buffer.alloc(0), 'a single digit holds no byte');
  assert.deepEqual(dec('87~>'), Buffer.from('H'));
  assert.deepEqual(dec('87c~>'), Buffer.from('He'));
  assert.deepEqual(dec('87cU~>'), Buffer.from('Hel'));
  assert.throws(() => dec('87cU z~>'), /bad ASCII85 character/);
  assert.throws(() => dec('87cUz~>'), /bad ASCII85 character/);
  assert.deepEqual(dec('87cURz~>'), Buffer.concat([Buffer.from('Hell'), Buffer.alloc(4)]), 'z right after a whole group is a group of zeros');
  assert.throws(() => dec('87cUR\x20v~>'), /bad ASCII85 character/);
  assert.throws(() => dec('!!!!!v~>'), /bad ASCII85 character/);
  assert.throws(() => dec('\u0001~>'), /bad ASCII85 character/);
  assert.deepEqual(dec('!!!!!~>'), Buffer.alloc(4));
});

test('filter names in full and short form, the /F and /DP spellings, a list with parameters in step, and what cannot be named', () => {
  const dec = (dict: string, raw: Buffer) => decodeStream({ dict: parseObjectText(`<< ${dict} >>`) as Dict, raw });
  const plain = Buffer.from('Hello');
  assert.deepEqual(dec('/Filter /Fl', flate(plain)), plain);
  assert.deepEqual(dec('/Filter /AHx', lat('48656c6c6f>')), plain);
  assert.deepEqual(dec('/Filter /A85', lat(a85(plain))), plain);
  assert.deepEqual(dec('/Filter /RL', Buffer.from([4, 72, 101, 108, 108, 111, 128])), plain);
  assert.deepEqual(dec('/F /FlateDecode', flate(plain)), plain);
  assert.deepEqual(dec('/Filter /FlateDecode /F /DCTDecode', flate(plain)), plain, '/Filter wins over /F');
  assert.deepEqual(dec('/Filter null', plain), plain);
  assert.deepEqual(dec('', plain), plain);
  assert.deepEqual(dec('/Filter []', plain), plain);
  assert.deepEqual(dec('/Filter [/AHx /FlateDecode]', lat(`${flate(plain).toString('hex')}>`)), plain);
  const rows = [Buffer.from([1, 2]), Buffer.from([3, 4])];
  assert.deepEqual(dec('/Filter [/AHx /FlateDecode] /DecodeParms [null << /Predictor 12 /Columns 2 >>]', lat(`${flate(pngFilter(rows, [2, 2], 1)).toString('hex')}>`)), Buffer.concat(rows));
  assert.deepEqual(dec('/Filter [/AHx /FlateDecode] /DecodeParms [null null]', lat(`${flate(plain).toString('hex')}>`)), plain);
  assert.deepEqual(dec('/Filter /FlateDecode /DP << /Predictor 12 /Columns 2 >>', flate(pngFilter(rows, [2, 2], 1))), Buffer.concat(rows));
  assert.deepEqual(dec('/Filter /FlateDecode /DecodeParms 7', flate(plain)), plain);
  assert.throws(() => dec('/Filter 7', plain), (e: unknown) => e instanceof UnsupportedFilter && e.filter === '?');
  assert.throws(() => dec('/Filter [/LZWDecode]', plain), (e: unknown) => e instanceof UnsupportedFilter && e.filter === 'LZWDecode' && e.message === 'the LZWDecode filter is not decoded here');
  assert.deepEqual(dec('/Filter /AHx', lat('4 8\n6 5 6C6c 6F 2>junk')), Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x20]));
  assert.deepEqual(dec('/Filter /AHx', lat('48 65\n>6c')), Buffer.from('He'), 'nothing after > counts');
  assert.deepEqual(dec('/Filter /AHx', lat('4>')), Buffer.from([0x40]));
  assert.deepEqual(dec('/Filter /AHx', lat('>')), Buffer.alloc(0));
  assert.throws(() => dec('/Filter /FlateDecode', lat('garbage')), (e: unknown) => e instanceof PdfError && (e as Error).message === 'a stream that cannot be inflated');
  const tail = flate(Buffer.from('abcdefghijklmnopqrstuvwxyz'.repeat(40)));
  assert.equal(dec('/Filter /FlateDecode', tail.subarray(0, tail.length - 4)).toString().startsWith('abcdefghij'), true, 'a truncated tail is tolerated');
});

// ---------------------------------------------------------------- glyph names

test('/Differences glyph names map to the characters they name', () => {
  const glyphs: [string, string][] = [['space', ' '], ['exclam', '!'], ['quotedbl', '"'], ['numbersign', '#'], ['dollar', '$'], ['percent', '%'], ['ampersand', '&'], ['quotesingle', "'"], ['parenleft', '('], ['parenright', ')'], ['asterisk', '*'], ['plus', '+'], ['comma', ','], ['hyphen', '-'], ['minus', '−'], ['period', '.'], ['slash', '/'], ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5'], ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'], ['colon', ':'], ['semicolon', ';'], ['less', '<'], ['equal', '='], ['greater', '>'], ['question', '?'], ['at', '@'], ['bracketleft', '['], ['backslash', '\\'], ['bracketright', ']'], ['asciicircum', '^'], ['underscore', '_'], ['grave', '`'], ['braceleft', '{'], ['bar', '|'], ['braceright', '}'], ['asciitilde', '~'], ['bullet', '•'], ['endash', '–'], ['emdash', '—'], ['quoteleft', '‘'], ['quoteright', '’'], ['quotedblleft', '“'], ['quotedblright', '”'], ['ellipsis', '…'], ['Euro', '€'], ['fi', 'ﬁ'], ['fl', 'ﬂ'], ['eacute', 'é'], ['egrave', 'è'], ['aacute', 'á'], ['agrave', 'à'], ['adieresis', 'ä'], ['odieresis', 'ö'], ['udieresis', 'ü'], ['germandbls', 'ß'], ['ntilde', 'ñ'], ['ccedilla', 'ç'], ['copyright', '©'], ['registered', '®'], ['degree', '°'], ['multiply', '×'], ['divide', '÷'], ['A', 'A'], ['z', 'z'], ['uni00E9', 'é'], ['uni20AC', '€'], ['u1F600', '\u{1f600}'], ['u0041', 'A'], ['u10FFFF', '\u{10ffff}']];
  const diffs = glyphs.map(([g]) => `/${g}`).join(' ');
  const codes = glyphs.map((_, i) => `\\${(i + 1).toString(8).padStart(3, '0')}`).join('');
  const doc = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', `BT /F1 12 Tf 10 700 Td (${codes}) Tj ET`),
    5: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [1 ${diffs} 200 /nosuchglyph /uni12 /uniZZZZ /ab /u12 /u1234567] >> >>`,
  });
  const text = PdfDocument.open(doc).pageText(0);
  assert.equal(text, glyphs.map(([, ch]) => ch).join(''));
  // unknown names leave the code to the font's own encoding, and the code counter still moves on
  const doc2 = handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 12 Tf 10 700 Td (ABCDE) Tj ET'),
    5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [65 /nosuch /bullet /nosuch2 /endash] >> >>',
  });
  assert.equal(PdfDocument.open(doc2).pageText(0), 'A•C–E');
});

// ---------------------------------------------------------------- text operators, with widths

const WIDTHS_FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 65 /LastChar 67 /Widths [600 700 800] >>';
const textDoc = (content: string, fonts = '/F1 5 0 R', extra: Record<number, string> = {}) =>
  PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << ${fonts} >> >> /Contents 4 0 R >>`,
    4: stream('', content),
    5: WIDTHS_FONT,
    ...extra,
  }));
const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} vs ${b}`);

test('text advances: font widths, default width, character and word spacing, horizontal scaling, and where the text ends', () => {
  const items = (c: string) => textDoc(c).pageItems(0);
  let [a] = items('BT /F1 10 Tf 100 700 Td (ABC) Tj ET');
  near(a!.x2, 100 + (600 + 700 + 800) / 100, 'ABC at 10pt');
  [a] = items('BT /F1 10 Tf 100 700 Td (AZ) Tj ET');
  near(a!.x2, 100 + (600 + 500) / 100, 'a code with no width uses the default of 500');
  [a] = items('BT /F1 10 Tf 2 Tc 100 700 Td (ABC) Tj ET');
  near(a!.x2, 100 + 21 + 3 * 2, 'character spacing adds to each character');
  [a] = items('BT /F1 10 Tf 5 Tw 100 700 Td (A A) Tj ET');
  near(a!.x2, 100 + (600 + 500 + 600) / 100 + 5, 'word spacing adds only to the space');
  [a] = items('BT /F1 10 Tf 50 Tz 100 700 Td (ABC) Tj ET');
  near(a!.x2, 100 + 21 / 2, 'horizontal scaling halves it');
  [a] = items('BT /F1 10 Tf 200 Tz 2 Tc 100 700 Td (AB) Tj ET');
  near(a!.x2, 100 + (13 + 4) * 2, 'scaling applies to spacing too');
  [a] = items('q 3 0 0 3 0 0 cm BT /F1 10 Tf 10 10 Td (ABC) Tj ET Q');
  near(a!.x2, 30 + 21 * 3, 'a scaled page scales the end too');
  const two = items('BT /F1 10 Tf 100 700 Td (AB) Tj (C) Tj ET');
  near(two[1]!.x, 100 + 13, 'the next string starts where the last ended');
  const kern = items('BT /F1 10 Tf 100 700 Td [(A) -500 (B) 1000 (C)] TJ ET');
  near(kern[0]!.x, 100);
  near(kern[1]!.x, 100 + 6 + 5, 'a negative number moves right, in thousandths of the size');
  near(kern[2]!.x, 100 + 6 + 5 + 7 - 10, 'a positive number moves left');
  const scaled = items('BT /F1 10 Tf 50 Tz 100 700 Td [(A) -1000 (B)] TJ ET');
  near(scaled[1]!.x, 100 + 3 + 5, 'kerning is scaled by the horizontal scaling');
  const fsize = items('BT /F1 20 Tf 100 700 Td [(A) -500 (B)] TJ ET');
  near(fsize[1]!.x, 100 + 12 + 10, 'and by the font size');
});

test('the text operators move the line: Td, TD, T*, quote, double quote, Tm, TL, with and without a font in force', () => {
  const by = (c: string) => textDoc(c).pageItems(0).map((i) => [i.text, i.x, i.y, i.size] as const);
  assert.deepEqual(by('BT /F1 10 Tf 12 TL 100 700 Td (a) Tj T* (b) Tj ET'), [['a', 100, 700, 10], ['b', 100, 688, 10]]);
  assert.deepEqual(by('BT /F1 10 Tf 100 700 Td 0 -15 TD (a) Tj T* (b) Tj ET'), [['a', 100, 685, 10], ['b', 100, 670, 10]]);
  assert.deepEqual(by('BT /F1 10 Tf 14 TL 100 700 Td (a) \' (b) \' ET'), [['a', 100, 686, 10], ['b', 100, 672, 10]]);
  assert.deepEqual(by('BT /F1 10 Tf 14 TL 100 700 Td 3 1 (a) " ET'), [['a', 100, 686, 10]]);
  const dq = textDoc('BT /F1 10 Tf 14 TL 100 700 Td 5 2 (A A) " ET').pageItems(0)[0]!;
  near(dq.x2, 100 + (600 + 500 + 600) / 100 + 3 * 2 + 5, 'the double quote sets word and character spacing');
  assert.deepEqual(by('BT /F1 10 Tf 1 0 0 1 50 60 Tm (a) Tj 5 7 Td (b) Tj ET'), [['a', 50, 60, 10], ['b', 55, 67, 10]]);
  assert.deepEqual(by('BT /F1 10 Tf 2 0 0 3 50 60 Tm (a) Tj ET'), [['a', 50, 60, Math.hypot(0, 3) * 10]]);
  assert.deepEqual(by('BT /F1 10 Tf 100 700 Td (a) Tj ET BT 30 40 Td (b) Tj ET'), [['a', 100, 700, 10], ['b', 30, 40, 10]], 'BT resets the matrices');
  assert.deepEqual(by('BT 100 700 Td (no font) Tj ET'), [], 'no font, no text');
  assert.deepEqual(textDoc('BT /Nope 10 Tf 100 700 Td (a) Tj ET').pageItems(0).map((i) => [i.text, i.font]), [['a', 'Nope']], 'a font that is not in the resources still shows its bytes, as WinAnsi');
  assert.deepEqual(by('BT /F1 10 Tf (empty) Tj /F1 0 Tf 100 700 Td (a) Tj ET').map((x) => x[0]), ['empty', 'a']);
  assert.deepEqual(by('q 1 0 0 1 10 20 cm q 1 0 0 1 5 5 cm BT /F1 10 Tf 0 0 Td (in) Tj ET Q BT /F1 10 Tf 0 0 Td (out) Tj ET Q BT /F1 10 Tf 0 0 Td (bare) Tj ET'), [['in', 15, 25, 10], ['out', 10, 20, 10], ['bare', 0, 0, 10]]);
  assert.deepEqual(by('Q Q BT /F1 10 Tf 0 0 Td (x) Tj ET'), [['x', 0, 0, 10]], 'an unmatched Q does nothing');
  assert.deepEqual(by('BT /F1 10 Tf 1 0 0 1 10 10 Tm 0 0 Td (a) Tj ET'), [['a', 10, 10, 10]], 'Td moves from the line start Tm set');
  assert.deepEqual(by('BT /F1 10 Tf 5 0 Td (a) Tj 5 0 Td (b) Tj ET').map((x) => x[1]), [5, 10]);
  assert.deepEqual(by('BT /F1 abc Tf 100 700 Td (a) Tj ET'), [], 'a keyword among the operands cancels the operator, and with no font there is no text');
  assert.deepEqual(by('BT /F1 (x) Tf 100 700 Td (a) Tj ET'), [['a', 100, 700, 0]], 'a size that is not a number is zero');
  assert.deepEqual(by('BT /F1 10 Tf 100 700 Td (a) Tj ET (b) Tj'), [['a', 100, 700, 10], ['b', 105, 700, 10]], 'what comes after ET is still drawn from the state left behind');
});

test('content that is damaged is read as far as it goes, and text after the damage is still found', () => {
  const items = (c: string) => textDoc(c).pageItems(0).map((i) => i.text);
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td (a) Tj ) ] } (b) Tj ET'), ['a', 'b']);
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td (a) Tj << /A ET (b) Tj'), ['a', 'b']);
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td (a) Tj [ (x) Tj (b) Tj ET'), ['a', 'b'], 'an array with an operator inside is dropped, and reading goes on after it');
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td (a) Tj BI /W 1 /H 1 ID \x00\x01 EI (b) Tj ET'), ['a', 'b'], 'inline image data is skipped');
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td BI /W 1 ID xEI (hidden) Tj  EI (shown) Tj ET'), ['shown'], 'an EI inside the data does not end it');
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td (a) Tj BI /W 1 ID abc'), ['a'], 'an inline image with no end takes the rest');
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td BI ID EI (x) Tj ET'), ['x']);
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td BI ID ab EI'), []);
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td BI ID ab EI\n(x) Tj ET'), ['x'], 'EI followed by a line end');
  assert.deepEqual(items('BT /F1 10 Tf 0 0 Td BI ID ab\nEI (x) Tj ET'), ['x']);
  assert.ok(Array.isArray(items('BT /F1 10 Tf 0 0 Td ' + Array.from({ length: 5000 }, (_, i) => i).join(' ') + ' (z) Tj ET')), 'a very long operand list does not break the reader');
});

test('contents given as several streams are each read, and ones that cannot be read are passed over', () => {
  const doc = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents [4 0 R 7 0 R 8 0 R 9 0 R null] >>',
    4: stream('', 'BT /F1 10 Tf 10 10 Td (one) Tj ET'),
    5: font,
    7: stream('/Filter /DCTDecode', 'junk'),
    8: stream('', 'BT /F1 10 Tf 10 20 Td (two) Tj ET'),
    9: '(not a stream)',
  }));
  assert.deepEqual(doc.pageItems(0).map((i) => i.text), ['one', 'two']);
  const none = PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R >>' }));
  assert.deepEqual(none.pageItems(0), []);
  assert.equal(none.pageText(0), '');
  assert.throws(() => none.pageItems(1), /no page 2/);
  assert.throws(() => none.pageItems(-1), /no page 0/);
});

test('a form XObject: its matrix, its own resources or the page\'s, nesting limit, and a reference loop', () => {
  const mk = (formDict: string, formBody: string, extraRes = '') => PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 6 0 R >> /XObject << /Fm 5 0 R /Im 7 0 R >> ${extraRes} >> /Contents 4 0 R >>`,
    4: stream('', 'q 2 0 0 2 10 10 cm /Fm Do Q /Im Do /Missing Do BT /F1 10 Tf 0 0 Td (page) Tj ET'),
    5: stream(`/Type /XObject /Subtype /Form /BBox [0 0 10 10] ${formDict}`, formBody),
    6: font,
    7: stream('/Type /XObject /Subtype /Image /Width 1 /Height 1', 'x'),
  }));
  assert.deepEqual(mk('/Matrix [1 0 0 1 5 5]', 'BT /F1 10 Tf 0 0 Td (inner) Tj ET').pageItems(0).map((i) => [i.text, i.x, i.y, i.size]), [['inner', 2 * 5 + 10, 2 * 5 + 10, 20], ['page', 0, 0, 10]]);
  assert.deepEqual(mk('/Matrix [1 0 0]', 'BT /F1 10 Tf 0 0 Td (inner) Tj ET').pageItems(0).map((i) => [i.x, i.y]), [[10, 10], [0, 0]], 'a matrix that is not six numbers is the identity');
  assert.deepEqual(mk('', 'BT /F1 10 Tf 0 0 Td (own) Tj ET').pageItems(0).map((i) => i.text), ['own', 'page'], 'with no resources of its own, the form uses the page\'s');
  assert.deepEqual(mk('/Resources << >>', 'BT /F1 10 Tf 0 0 Td (own) Tj ET').pageItems(0).map((i) => i.text), ['page'], 'its own resources, when it has them, are the ones used');
  assert.deepEqual(mk('/Filter /DCTDecode', 'junk').pageItems(0).map((i) => i.text), ['page'], 'a form that cannot be decoded gives no text but does not stop the page');
  assert.deepEqual(mk('/Resources << /XObject << /Fm 5 0 R >> /Font << /F1 6 0 R >> >>', 'BT /F1 10 Tf 0 0 Td (loop) Tj ET /Fm Do').pageItems(0).map((i) => i.text), ['loop', 'loop', 'loop', 'loop', 'loop', 'page'], 'a form that draws itself stops at five levels');
  assert.deepEqual(mk('', 'BT /F1 10 Tf 0 0 Td (own) Tj ET', '/Pattern 5 0 R').pageItems(0).length, 2);
});

test('font encodings: widths indexed from FirstChar, MacRoman, WinAnsi, Type0 widths, a font that is missing or damaged', () => {
  const run = (fontObj: string, bytes: string) => PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', `BT /F1 10 Tf 0 0 Td ${bytes} Tj ET`),
    5: fontObj,
  })).pageItems(0);
  assert.equal(run('<< /Type /Font /Subtype /Type1 /Encoding /MacRomanEncoding >>', '(caf\\216 \\245)')[0]!.text, 'café •');
  assert.equal(run('<< /Type /Font /Subtype /Type1 /Encoding /WinAnsiEncoding >>', '(caf\\351 \\225)')[0]!.text, 'café •');
  assert.equal(run('<< /Type /Font /Subtype /Type1 >>', '(caf\\351)')[0]!.text, 'café');
  assert.equal(run('<< /Type /Font /Subtype /Type1 /Encoding << /BaseEncoding /MacRomanEncoding >> >>', '(\\216)')[0]!.text, 'é');
  assert.equal(run('<< /Type /Font /Subtype /Type1 /Encoding << /BaseEncoding /WinAnsiEncoding >> >>', '(\\216)')[0]!.text, 'Ž');
  assert.equal(run('<< /Type /Font /Subtype /Type1 /Encoding << /Differences [65 /B 99 /C] >> >>', '(ABc)')[0]!.text, 'BBC'.slice(0, 1) + 'B' + 'C');
  assert.deepEqual(run('<< /Type /Font /Subtype /Type1 /FirstChar 70 /Widths [100 200 300] >>', '(F)')[0]!.x2, 1);
  const w = run('<< /Type /Font /Subtype /Type1 /FirstChar 70 /Widths [1000 2000 3000] >>', '(FGH)')[0]!;
  near(w.x2, 60 + 0 + 0, 'widths start at FirstChar');
  const w2 = run('<< /Type /Font /Subtype /Type1 /Widths [1000 2000 3000] >>', '(\\000\\001\\002\\003)')[0]!;
  near(w2.x2, 10 + 20 + 30 + 5, 'with no FirstChar they start at zero');
  const t0 = run('<< /Type /Font /Subtype /Type0 /Encoding /Identity-H >>', '<00410042>');
  assert.deepEqual(t0, [], 'two-byte codes with no map give nothing');
  assert.deepEqual(run('(not a font dict)', '(x)').map((i) => i.text), ['x'], 'a font that is not a dictionary still shows its bytes');
});

test('a ToUnicode map with ranges that overlap the font\'s own Differences keeps the map, and fills the gaps from Differences', () => {
  const cmap = '1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <0058> endbfchar';
  const d = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 10 Tf 0 0 Td (ABC) Tj ET'),
    5: '<< /Type /Font /Subtype /Type1 /ToUnicode 6 0 R /Encoding << /Differences [65 /Q /R] >> >>',
    6: stream('', cmap),
  }));
  assert.equal(d.pageText(0), 'XRC');
});

// ---------------------------------------------------------------- structure

test('document information and encryption are described field by field', () => {
  const d = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [] /Count 0 >>',
    5: '<< /Title (T) /Author <FEFF00410042> /Subject (S) /Creator (C) /Producer (P) /Keywords (K) /Other 5 >>',
  }, '/Root 1 0 R /Info 5 0 R'));
  assert.deepEqual(d.info(), { title: 'T', author: 'AB', subject: 'S', creator: 'C', producer: 'P' });
  assert.deepEqual(PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>' })).info(), {});
  assert.deepEqual(PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: '(x)' }, '/Root 1 0 R /Info 5 0 R')).info(), {});
  const enc = (e: string) => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: e }, '/Root 1 0 R /Encrypt 5 0 R')).encryption();
  assert.deepEqual(enc('<< /V 1 /R 2 >>'), { filter: 'Standard', version: 1, revision: 2, keyBits: 40, method: 'RC4' });
  assert.deepEqual(enc('<< /Filter /Custom /V 2 /R 3 /Length 128 >>'), { filter: 'Custom', version: 2, revision: 3, keyBits: 128, method: 'RC4' });
  assert.equal(enc('<< /V 5 /R 6 /Length 256 /CF << /StdCF << /CFM /AESV3 >> >> >>')!.method, 'AES-256');
  assert.equal(enc('<< /V 4 /R 4 /CF << /StdCF << /CFM /AESV2 >> >> >>')!.method, 'AES-128');
  assert.equal(enc('<< /V 4 /R 4 /CF << /StdCF << /CFM /V2 >> >> >>')!.method, 'V2');
  assert.equal(enc('<< /V 4 /R 4 /CF << /StdCF << /CFM /None >> >> >>')!.method, 'None');
  assert.equal(enc('<< /V 4 /R 4 /CF << /StdCF << >> >> >>')!.method, 'RC4');
  assert.equal(enc('<< /V 4 /R 4 /CF 7 >>')!.method, 'RC4');
  assert.equal(enc('<< /V (x) /R /y /Length null >>')!.version, 0);
  assert.deepEqual(enc('<< /V (x) /R /y /Length null >>'), { filter: 'Standard', version: 0, revision: 0, keyBits: 40, method: 'RC4' });
  assert.equal(enc('7'), undefined);
});

test('the page tree: inherited boxes, rotation normalised, bad boxes replaced, a loop and a too-deep tree refused', () => {
  const pages = (kids: string, extra: Record<number, string> = {}) => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: `<< /Type /Pages ${kids} >>`, ...extra }));
  const pg = (attrs: string) => pages('/Kids [3 0 R] /Count 1', { 3: `<< /Type /Page /Parent 2 0 R ${attrs} >>` }).pages()[0]!;
  assert.deepEqual([pg('').width, pg('').height, pg('').rotate], [612, 792, 0]);
  assert.deepEqual([pg('/MediaBox [10 20 110 220]').width, pg('/MediaBox [10 20 110 220]').height], [100, 200]);
  assert.deepEqual([pg('/MediaBox [110 220 10 20]').width, pg('/MediaBox [110 220 10 20]').height], [100, 200], 'corners in either order');
  assert.deepEqual([pg('/MediaBox [0 0 100 200] /CropBox [0 0 50 60]').width, pg('/MediaBox [0 0 100 200] /CropBox [0 0 50 60]').height], [50, 60], 'the crop box shows');
  assert.deepEqual([pg('/MediaBox [0 0 100]').width, pg('/MediaBox [0 0 100]').height], [612, 792], 'a box of three numbers is no box');
  assert.deepEqual([pg('/MediaBox [0 0 100 200 300]').width], [612]);
  assert.deepEqual([pg('/MediaBox [0 0 (a) 200]').width], [612]);
  assert.deepEqual([pg('/MediaBox 5').width], [612]);
  assert.deepEqual([pg('/MediaBox [0 0 100 200]').rotate, pg('/Rotate 90').rotate, pg('/Rotate -90').rotate, pg('/Rotate 450').rotate, pg('/Rotate 360').rotate, pg('/Rotate (x)').rotate, pg('/Rotate 90.5').rotate], [0, 90, 270, 90, 0, 0, 90.5]);
  assert.equal(pg('').ref!.num, 3);
  assert.equal(pages('/Kids [<< /Type /Page >>]').pages()[0]!.ref, undefined, 'a page that is written in place has no reference');
  const tree = pages('/Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 300 400] /Rotate 180', { 3: '<< /Type /Page /Parent 2 0 R >>', 4: '<< /Type /Pages /Parent 2 0 R /Kids [5 0 R] /MediaBox [0 0 10 20] >>', 5: '<< /Type /Page /Parent 4 0 R /Rotate 90 >>' });
  assert.deepEqual(tree.pages().map((p) => [p.index, p.width, p.height, p.rotate, p.ref!.num]), [[0, 300, 400, 180, 3], [1, 10, 20, 90, 5]]);
  assert.equal(tree.pageCount, 2);
  assert.throws(() => pages('/Kids [3 0 R] /Count 1', { 3: '<< /Type /Pages /Kids [2 0 R] >>' }).pages(), /loops back on itself/);
  const deep: Record<number, string> = {};
  for (let i = 0; i < 45; i++) deep[3 + i] = `<< /Type /Pages /Kids [${4 + i} 0 R] >>`;
  deep[48] = '<< /Type /Page >>';
  assert.throws(() => pages('/Kids [3 0 R]', deep).pages(), /nested too deeply/);
  const ok: Record<number, string> = {};
  for (let i = 0; i < 38; i++) ok[3 + i] = `<< /Type /Pages /Kids [${4 + i} 0 R] >>`;
  ok[41] = '<< /Type /Page >>';
  assert.equal(pages('/Kids [3 0 R]', ok).pageCount, 1);
  assert.equal(pages('/Kids [3 0 R 99 0 R (x) null]', { 3: '<< /Type /Page >>' }).pageCount, 1, 'kids that are not pages are skipped');
  assert.equal(pages('/Kids [3 0 R]', { 3: '<< /Type /Page /Kids [4 0 R] >>', 4: '<< /Type /Page >>' }).pageCount, 1, 'a page with Kids is still a page');
  assert.equal(pages('/Kids [3 0 R]', { 3: '<< /Kids [4 0 R] >>', 4: '<< >>' }).pageCount, 1, 'a node with no Type and Kids is a tree node');
  assert.equal(PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Page >>' })).pageCount, 1, 'a tree that is one page');
  assert.equal(PdfDocument.open(handmade({ 1: '<< /Type /Catalog >>' })).pageCount, 0);
  const d = PdfDocument.open(threePages());
  assert.equal(d.pages(), d.pages(), 'the list is made once');
});

test('references: a chain is followed, a chain that does not end is an error, a missing object is null, an object cannot need itself', () => {
  const d = PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: '6 0 R', 6: '7 0 R', 7: '(end)', 8: '9 0 R', 9: '8 0 R', 10: '<< /Length 10 0 R >>' }));
  assert.equal((d.get(new Ref(5, 0)) as PdfString).text, 'end');
  assert.equal(d.get(new Ref(99, 0)), null);
  assert.equal(d.get(undefined), null);
  assert.equal(d.get(7), 7);
  assert.throws(() => d.get(new Ref(8, 0)), /reference chain that does not end/);
  const chain: Record<number, string> = { 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>' };
  for (let i = 0; i < 40; i++) chain[10 + i] = `${11 + i} 0 R`;
  chain[50] = '(far)';
  const c = PdfDocument.open(handmade(chain));
  assert.throws(() => c.get(new Ref(10, 0)), /does not end/);
  assert.equal((c.get(new Ref(20, 0)) as PdfString).text, 'far');
  assert.equal((c.get(new Ref(18, 0)) as PdfString).text, 'far', '32 hops are allowed');
  assert.throws(() => c.get(new Ref(17, 0)), /does not end/);
  assert.deepEqual(d.objectNumbers().slice(0, 3), [1, 2, 5]);
  assert.ok(!d.objectNumbers().includes(0));
  assert.ok(d.objectCount >= d.objectNumbers().length);
});

test('a document that says its object is elsewhere than it is, or that is read while it is being read, fails clearly', () => {
  const good = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] >>', 3: '<< /Type /Page /Contents 4 0 R >>', 4: lat('<< /Length 4 0 R >>\nstream\nBT ET\nendstream') });
  const d = PdfDocument.open(good);
  assert.equal(d.pageCount, 1);
  assert.deepEqual(d.pageItems(0), []);
  const swapped = Buffer.from(good.toString('latin1').replace(/(\d{10}) 00000 n \n(\d{10}) 00000 n/, '$2 00000 n \n$1 00000 n'), 'latin1');
  const s = PdfDocument.open(swapped);
  assert.equal(s.rebuilt, true, 'when the table disagrees with the objects, the objects are scanned');
  assert.equal(s.pageCount, 1);
});

test('a classic table with several sections, a hybrid cross-reference stream, free entries, and a prefix before the header', () => {
  const body = ['%PDF-1.4\n', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 60] >>\nendobj\n'];
  const offs: number[] = [];
  let at = 0;
  for (const b of body) {
    offs.push(at);
    at += b.length;
  }
  const f = (o: number, g: number, k: string) => `${String(o).padStart(10, '0')} ${String(g).padStart(5, '0')} ${k} \n`;
  // two subsections: objects 0-1 first, then 2-3
  const file = `${body.join('')}xref\n0 2\n${f(0, 65535, 'f')}${f(offs[1]!, 0, 'n')}2 2\n${f(offs[2]!, 0, 'n')}${f(offs[3]!, 0, 'n')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`;
  const d = PdfDocument.open(lat(file));
  assert.equal(d.rebuilt, false);
  assert.equal(d.pages()[0]!.width, 50);
  assert.deepEqual(d.objectNumbers(), [1, 2, 3]);
  // an older section is found through /Prev and what the newer one says wins
  const upd = `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 70 80] >>\nendobj\n`;
  const x2 = at + upd.length + file.length - at;
  void x2;
  const base = file;
  const updAt = base.length;
  const tail = `${upd}xref\n3 1\n${f(updAt, 0, 'n')}trailer\n<< /Size 4 /Root 1 0 R /Prev ${at} >>\nstartxref\n${updAt + upd.length}\n%%EOF\n`;
  const d2 = PdfDocument.open(lat(base + tail));
  assert.equal(d2.rebuilt, false);
  assert.equal(d2.pages()[0]!.width, 70);
  assert.equal(PdfDocument.open(lat(base + tail.replace('/Prev ' + at, '/Prev ' + (updAt + upd.length)))).rebuilt, true, 'sections that loop are given up on');
  // a free entry hides an object that is still in the file
  const freed = file.replace(f(offs[3]!, 0, 'n'), f(0, 1, 'f'));
  const fr = PdfDocument.open(lat(freed));
  assert.deepEqual(fr.objectNumbers(), [1, 2]);
  assert.equal(fr.pageCount, 0, 'page 3 is gone');
  assert.equal(fr.get(new Ref(3, 0)), null);
  // junk before the header shifts every offset
  const junk = 'JUNKJUNK\n';
  const shifted = lat(junk + file);
  const sh = PdfDocument.open(shifted);
  assert.equal(sh.rebuilt, false);
  assert.equal(sh.pages()[0]!.width, 50);
  // and the version comes from the header
  assert.equal(sh.version, '1.4');
  assert.equal(PdfDocument.open(lat(file.replace('%PDF-1.4', '%PDF-2.0'))).version, '2.0');
  assert.equal(PdfDocument.open(lat(`${'x'.repeat(1000)}\n${file}`)).version, '1.4', 'the header may be anywhere in the first kilobyte');
  assert.throws(() => PdfDocument.open(lat(`${'x'.repeat(1100)}\n${file}`)), /no %PDF- header/);
});

// ---------------------------------------------------------------- writing

const rawText = (b: Buffer) => b.toString('latin1');

test('a split file writes every kind of value in a form any reader takes back as it was', () => {
  const src = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /X1 12.5 /X2 0.25 /X3 -2 /X4 2.00001 /X5 123456 /X6 100.1 /X7 -0.5 /X8 0 /T true /F false /N null /Nm /A#20B#23#28#2F /S (a\\(b\\)\\\\ \\n) /H <00FF10> /Arr [1 [2 /x] (s)] /D << /K 1 /L [ ] >> /St 5 0 R /Ref 6 0 R >>',
    5: stream('/Type /XObject /WrongKey 1', 'abc\ndef'),
    6: '(shared)',
  }));
  const out = execute(splitPlan(1, { every: 1 }), [src])[0]!.pdf;
  const text = rawText(out);
  assert.match(text, /\/X1 12\.5 \/X2 0\.25 \/X3 -2 \/X4 2 \/X5 123456 \/X6 100\.1 \/X7 -0\.5 \/X8 0 /);
  assert.match(text, /\/T true \/F false \/N null /);
  assert.match(text, /\/Nm \/A#20B#23#28#2f /);
  assert.match(text, /\/S <612862295c200a> /);
  assert.match(text, /\/H <00ff10>/);
  assert.match(text, /\/Arr \[1 \[2 \/x\] <73>\]/);
  assert.match(text, /\/D <<\/K 1 \/L \[\] >>/);
  assert.match(text, /\/Type \/XObject \/WrongKey 1 \/Length 7 >>\nstream\nabc\ndef\nendstream/);
  assert.match(text, /^%PDF-1\.7\n%âãÏÓ\n/);
  assert.match(text, /\nstartxref\n\d+\n%%EOF\n$/);
  const back = PdfDocument.open(out);
  assert.equal(back.rebuilt, false);
  const page = back.pages()[0]!.dict;
  assert.equal(page.get('X4'), 2);
  assert.equal((page.get('S') as PdfString).bytes.toString('latin1'), 'a(b)\\ \n');
  assert.equal((page.get('Nm') as Name).name, 'A B#(/');
  assert.deepEqual((page.get('H') as PdfString).bytes, Buffer.from([0, 255, 16]));
  assert.equal((back.get(page.get('Ref')) as PdfString).text, 'shared');
  const st = back.get(page.get('St')) as Stream;
  assert.equal(st.raw.toString(), 'abc\ndef');
  assert.equal(st.dict.get('Length'), 7);
  // the table is exact: every offset points at its object, and the trailer names the catalog and an ID
  const m = /xref\n0 (\d+)\n0000000000 65535 f \n((?:\d{10} 00000 n \n)+)trailer\n<< \/Size (\d+) \/Root (\d+) 0 R \/ID \[<([0-9a-f]{32})> <\5>\] >>/.exec(text)!;
  assert.equal(m[1], m[3]);
  const offs = m[2]!.trim().split('\n').map((l) => Number(l.slice(0, 10)));
  offs.forEach((o, i) => assert.equal(text.slice(o, o + `${i + 1} 0 obj`.length), `${i + 1} 0 obj`));
  assert.equal(offs.length + 1, Number(m[1]));
  assert.ok(back.root()!.get('Pages') instanceof Ref);
  checked(out, 'every kind of value');
});

test('what a page must not carry into a new file stays behind, and what it needs comes with it', () => {
  const src = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /StructParents 1 /B [5 0 R] /Thumb 5 0 R /PieceInfo << /X 1 >> /AA << /O 1 >> /Metadata 5 0 R /Keep 7 /Annots [5 0 R 8 0 R] /Contents 9 0 R /Resources << /Font << >> >> >>',
    5: '<< /Type /Annot /Subtype /Link /Dest [3 0 R /Fit] /P 3 0 R >>',
    8: '<< /Type /Annot /Subtype /Link /Dest [2 0 R /Fit] >>',
    9: stream('', 'q Q'),
  }));
  const out = PdfDocument.open(execute(splitPlan(1, { every: 1 }), [src])[0]!.pdf);
  const page = out.pages()[0]!.dict;
  for (const k of ['StructParents', 'B', 'Thumb', 'PieceInfo', 'AA', 'Metadata']) assert.equal(page.has(k), false, k);
  assert.deepEqual([page.get('Keep'), (page.get('Type') as Name).name, page.get('Resources') instanceof Map], [7, 'Page', true]);
  assert.ok(page.get('Parent') instanceof Ref);
  assert.equal(((out.root()!.get('Pages') as Ref) instanceof Ref), true);
  const annots = page.get('Annots') as Ref[];
  assert.equal(annots.length, 2);
  assert.equal(((out.get(annots[0]!) as Dict).get('Dest') as unknown[])[0], null, 'a link to the page itself is cut too');
  assert.equal(((out.get(annots[1]!) as Dict).get('Dest') as unknown[])[0], null, 'and one to the page tree');
  assert.ok(out.get(page.get('Contents')) && (out.get(page.get('Contents')) as Stream).raw.toString() === 'q Q');
  const pagesObj = out.get(out.root()!.get('Pages')) as Dict;
  assert.deepEqual([(pagesObj.get('Type') as Name).name, (pagesObj.get('Kids') as Ref[]).length, pagesObj.get('Count')], ['Pages', 1, 1]);
  assert.equal((out.root()!.get('Type') as Name).name, 'Catalog');
  assert.deepEqual([...out.root()!.keys()].sort(), ['Pages', 'Type']);
  // an annotation list loses the entries that point nowhere, and keeps the rest
  const withNull = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /Annots [4 0 R 5 0 R 99 0 R] >>',
    4: '<< /Type /Page /Parent 2 0 R >>',
    5: '<< /Type /Annot >>',
  }));
  const kept = PdfDocument.open(execute(splitPlan(2, { ranges: '1' }), [withNull])[0]!.pdf).pages()[0]!.dict.get('Annots') as unknown[];
  assert.equal(kept.length, 2, 'the page the list pointed to is cut; a reference to nothing stays as a reference to nothing');
});

test('the version of a merged file is the newest of its parts, and a mixed merge keeps each part\'s pages in order', () => {
  const mk = (v: string) => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>' }, '/Root 1 0 R', { header: `%PDF-${v}\n` }));
  const out = execute(mergePlan([1, 1, 1]), [mk('1.4'), mk('1.7'), mk('1.5')])[0]!.pdf;
  assert.equal(rawText(out).slice(0, 8), '%PDF-1.7');
  assert.equal(PdfDocument.open(out).version, '1.7');
  assert.equal(rawText(execute(mergePlan([1]), [mk('2.0')])[0]!.pdf).slice(0, 8), '%PDF-2.0');
  assert.equal(rawText(execute(mergePlan([1, 1]), [mk('1.4'), mk('1.4')])[0]!.pdf).slice(0, 8), '%PDF-1.4');
  assert.equal(PdfDocument.open(out).pageCount, 3);
  assert.throws(() => execute(mergePlan([]), []), /no pages/);
});

// ---------------------------------------------------------------- the file structure, section by section

const rel = (parts: string[]) => parts.join('');
const entry = (o: number, g: number, k: string) => `${String(o).padStart(10, '0')} ${String(g).padStart(5, '0')} ${k} \n`;

test('page ranges say what is wrong with them', () => {
  assert.throws(() => parseRanges('a', 3), (e: unknown) => e instanceof PdfError && (e as Error).message === '"a" is not a page range');
  assert.throws(() => parseRanges('1,,2', 3), (e: unknown) => (e as Error).message === '"" is not a page range');
  assert.throws(() => parseRanges('4', 3), (e: unknown) => (e as Error).message === '"4" is outside pages 1 to 3');
  assert.throws(() => parseRanges('2-1', 3), (e: unknown) => (e as Error).message === '"2-1" is outside pages 1 to 3');
  assert.throws(() => parseRanges('0-2', 3), (e: unknown) => (e as Error).message === '"0-2" is outside pages 1 to 3');
  assert.throws(() => parseRanges(' 1-9 ', 3), (e: unknown) => (e as Error).message === '"1-9" is outside pages 1 to 3');
  assert.deepEqual(parseRanges(' 2 - 3'.replace(' - ', '-'), 3), [1, 2]);
  assert.deepEqual(parseRanges('2-', 3), [1, 2]);
  assert.deepEqual(parseRanges('3-3', 3), [2]);
  assert.throws(() => splitPlan(3, { every: 0 }), (e: unknown) => (e as Error).message === 'every needs a whole number of pages, at least 1');
  assert.throws(() => splitPlan(3, { every: 1.5 }), /whole number/);
  assert.throws(() => rotatePlan(3, 45), (e: unknown) => (e as Error).message === 'rotation is a multiple of 90 degrees');
  assert.throws(() => rotatePlan(3, 90.5), /multiple of 90/);
  assert.deepEqual(rotatePlan(3, -90).outputs[0]!.pages.map((p) => p.rotate), [270, 270, 270]);
  assert.deepEqual(rotatePlan(3, 450, '2').outputs[0]!.pages.map((p) => p.rotate), [0, 90, 0]);
  assert.deepEqual(rotatePlan(2, 0).outputs[0]!.pages.map((p) => p.rotate), [0, 0]);
  assert.deepEqual(splitPlan(5, { every: 2 }).outputs.map((o) => o.name), ['part-1', 'part-2', 'part-3']);
  assert.deepEqual(splitPlan(5, { ranges: '1-2;4' }).outputs.map((o) => [o.name, o.pages.map((p) => [p.doc, p.page])]), [['part-1', [[0, 0], [0, 1]]], ['part-2', [[0, 3]]]]);
  assert.deepEqual(mergePlan([2, 1]).outputs, [{ name: 'merged', pages: [{ doc: 0, page: 0 }, { doc: 0, page: 1 }, { doc: 1, page: 0 }] }]);
  assert.deepEqual(rotatePlan(1, 90).outputs[0]!.name, 'rotated');
});

test('where a stream\'s data starts and ends: after the line end that follows the keyword, whichever it is', () => {
  for (const eol of ['\r\n', '\n', '\r']) {
    for (const len of ['3', '99', '0', '-1']) {
      const file = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: lat(`<< /Length ${len} >>\nstream${eol}abc\nendstream`) });
      const d = PdfDocument.open(file);
      const s = d.get(new Ref(5, 0)) as Stream;
      if (len === '3') assert.equal(s.raw.toString('latin1'), 'abc', `eol ${JSON.stringify(eol)} length ${len}`);
      else assert.equal(s.raw.toString('latin1'), 'abc', `eol ${JSON.stringify(eol)} length ${len}`);
    }
  }
  const lf = (data: string, tail: string, len: number) => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: lat(`<< /Length ${len} >>\nstream\n${data}${tail}endstream`) })).get(new Ref(5, 0)) as Stream;
  assert.equal(lf('abc', '\r\n', 99).raw.toString('latin1'), 'abc', 'a CR LF before endstream is not data');
  assert.equal(lf('abc', '\r', 99).raw.toString('latin1'), 'abc');
  assert.equal(lf('abc', '\n', 99).raw.toString('latin1'), 'abc');
  assert.equal(lf('abc', '', 99).raw.toString('latin1'), 'abc');
  assert.equal(lf('abc', '\n\n', 99).raw.toString('latin1'), 'abc\n', 'only one line end is cut');
  assert.equal(lf('abc', '\n', 3).raw.toString('latin1'), 'abc');
  assert.equal(lf('abc', '\n', 4).raw.toString('latin1'), 'abc\n', 'a length that lands just before endstream is believed');
  assert.equal(lf('a\r\nb', '\n', 4).raw.toString('latin1'), 'a\r\nb');
  assert.equal(lf('xx', '\n', 2).raw.toString('latin1'), 'xx');
  assert.equal(lf('', '', 0).raw.length, 0);
  assert.equal(lf('', '\n', 0).raw.length, 0);
  // a value that is not a dictionary is never a stream, even when the word follows it
  const d = PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 9: '(x)\nstream\nabc\nendstream' }));
  assert.equal((d.get(new Ref(9, 0)) as PdfString).text, 'x');
  assert.throws(() => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: lat('<< /Length 3 >>\nstream\nabc') })).get(new Ref(5, 0)), /never ends/);
  assert.throws(() => PdfDocument.open(handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [] >>', 5: lat('<< /Length 3 >>\nstream\n') })).get(new Ref(5, 0)), PdfError);
});

test('an incremental update with a different trailer: the newest trailer is the one in force, and junk before the header shifts every offset', () => {
  const parts = ['%PDF-1.4\n', '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 60] >>\nendobj\n', '7 0 obj\n<< /Type /Catalog /Pages 8 0 R >>\nendobj\n', '8 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n'];
  const off: number[] = [];
  let at = 0;
  for (const p of parts) {
    off.push(at);
    at += p.length;
  }
  const first = `${parts.join('')}xref\n0 4\n${entry(0, 65535, 'f')}${entry(off[1]!, 0, 'n')}${entry(off[2]!, 0, 'n')}${entry(off[3]!, 0, 'n')}7 2\n${entry(off[4]!, 0, 'n')}${entry(off[5]!, 0, 'n')}trailer\n<< /Size 9 /Root 7 0 R >>\n`;
  const x1 = first.length;
  const upd = '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 70 80] >>\nendobj\n';
  const second = `${first}startxref\n${at}\n%%EOF\n${upd}xref\n3 1\n${entry(x1 + `startxref\n${at}\n%%EOF\n`.length, 0, 'n')}trailer\n<< /Size 9 /Root 1 0 R /Prev ${at} >>\n`;
  const x2 = second.length;
  const whole = `${second}startxref\n${x2 - `xref\n3 1\n${entry(0, 0, 'n')}trailer\n<< /Size 9 /Root 1 0 R /Prev ${at} >>\n`.length}\n%%EOF\n`;
  for (const junk of ['', 'JUNK\n', '%%\n\n\n 12345678\n']) {
    const d = PdfDocument.open(lat(junk + whole));
    assert.equal(d.rebuilt, false, JSON.stringify(junk));
    assert.equal(d.pageCount, 1, `the newer trailer's catalog, not the older one's (${JSON.stringify(junk)})`);
    assert.equal(d.pages()[0]!.width, 70, 'and the newer page');
  }
});

test('a hybrid file: entries in the stream named by /XRefStm are used, and junk before the header shifts it too', () => {
  const head = '%PDF-1.5\n';
  const o1 = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`;
  const o2 = `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`;
  const o3 = `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 33 44] >>\nendobj\n`;
  const at3 = head.length + o1.length + o2.length;
  const rows = Buffer.from([1, (at3 >> 8) & 255, at3 & 255, 0]);
  const st = Buffer.concat([lat(`4 0 obj\n<< /Type /XRef /Size 5 /Index [3 1] /W [1 2 1] /Length ${rows.length} >>\nstream\n`), rows, lat('\nendstream\nendobj\n')]);
  const stAt = head.length + o1.length + o2.length + o3.length;
  const xAt = stAt + st.length;
  const body = Buffer.concat([lat(head + o1 + o2 + o3), st, lat(`xref\n0 3\n${entry(0, 65535, 'f')}${entry(head.length, 0, 'n')}${entry(head.length + o1.length, 0, 'n')}trailer\n<< /Size 5 /Root 1 0 R /XRefStm ${stAt} >>\nstartxref\n${xAt}\n%%EOF\n`)]);
  for (const junk of ['', 'JUNKJUNK\n']) {
    const d = PdfDocument.open(Buffer.concat([lat(junk), body]));
    assert.equal(d.rebuilt, false, JSON.stringify(junk));
    assert.equal(d.pages()[0]!.width, 33, JSON.stringify(junk));
  }
});

test('a cross-reference stream: free entries stay free, compressed ones point into their stream, a gap of generation numbers is kept', () => {
  const head = '%PDF-1.5\n';
  const o1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const o2 = '2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n';
  const o5 = '5 0 obj\n(five)\nendobj\n';
  const a1 = head.length;
  const a2 = a1 + o1.length;
  const a5 = a2 + o2.length;
  const ax = a5 + o5.length;
  const rows = [[0, 0, 255], [1, a1, 0], [1, a2, 0], [0, 0, 7], [0, 0, 0], [1, a5, 0], [1, ax, 0]];
  const data = Buffer.from(rows.flatMap(([t, a, b]) => [t!, (a! >> 8) & 255, a! & 255, b!]));
  const file = Buffer.concat([lat(head + o1 + o2 + o5), lat(`6 0 obj\n<< /Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Length ${data.length} >>\nstream\n`), data, lat(`\nendstream\nendobj\nstartxref\n${ax}\n%%EOF\n`)]);
  const d = PdfDocument.open(file);
  assert.equal(d.rebuilt, false);
  assert.deepEqual(d.objectNumbers(), [1, 2, 5, 6]);
  assert.equal(d.get(new Ref(3, 0)), null);
  assert.equal(d.get(new Ref(4, 0)), null);
  assert.equal((d.get(new Ref(5, 0)) as PdfString).text, 'five');
  assert.equal(d.objectCount, 7);
  // the widths may leave the type column out: every entry is then in use
  const t0 = Buffer.from([0, a1 & 255, 0, a2 >> 8, a2 & 255]);
  void t0;
  const noType = Buffer.concat([lat(head + o1 + o2), lat(`3 0 obj\n<< /Type /XRef /Size 4 /Index [1 2] /W [0 2 0] /Root 1 0 R /Length 4 >>\nstream\n`), Buffer.from([a1 >> 8, a1 & 255, a2 >> 8, a2 & 255]), lat(`\nendstream\nendobj\nstartxref\n${a5}\n%%EOF\n`)]);
  const nt = PdfDocument.open(noType);
  assert.equal(nt.rebuilt, false);
  assert.deepEqual(nt.objectNumbers(), [1, 2]);
  assert.equal(nt.pageCount, 0);
});

test('a file with a damaged table is rebuilt: the trailer found by scanning wins over a stream dictionary, and a catalog needs no type when a trailer names it', () => {
  const good = handmade({ 1: '<< /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 30] >>' });
  const broken = Buffer.from(good.toString('latin1').replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1');
  const d = PdfDocument.open(broken);
  assert.equal(d.rebuilt, true);
  assert.equal(d.pages()[0]!.width, 20, 'the catalog has no /Type, and is known only from the trailer');
  const noTrailer = Buffer.from(good.toString('latin1').replace(/trailer\n<<[^\n]*>>\n/, ''), 'latin1');
  assert.throws(() => PdfDocument.open(Buffer.from(noTrailer.toString('latin1').replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1')), /no document catalog/);
  // an XRef stream dictionary with a Root is a trailer when there is no other
  const body = '%PDF-1.5\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n';
  const xs = (extra: string) => lat(`${body}3 0 obj\n<< /Type /XRef /Size 4 /W [1 1 1] ${extra} /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n0\n%%EOF\n`);
  assert.equal(PdfDocument.open(xs('/Root 1 0 R')).rebuilt, true);
  assert.equal(PdfDocument.open(xs('/Root 1 0 R')).pageCount, 0);
  assert.equal(PdfDocument.open(xs('')).pageCount, 0, 'with no Root in it the catalog is found by its type instead');
  const untyped = lat(`%PDF-1.5\n1 0 obj\n<< /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n3 0 obj\n<< /Type /XRef /Size 4 /W [1 1 1] /Root 1 0 R /Length 0 >>\nstream\n\nendstream\nendobj\nstartxref\n0\n%%EOF\n`);
  assert.equal(PdfDocument.open(untyped).pageCount, 0, 'a catalog with no type is known through the stream dictionary\'s Root');
  assert.throws(() => PdfDocument.open(Buffer.from(untyped.toString('latin1').replace('/Root 1 0 R ', ''), 'latin1')), /no document catalog/);
  // when a real trailer exists too, it is used
  const both = lat(`${body}4 0 obj\n<< /Type /Catalog /Pages 5 0 R >>\nendobj\n5 0 obj\n<< /Type /Pages /Kids [6 0 R] /Count 1 >>\nendobj\n6 0 obj\n<< /Type /Page >>\nendobj\n3 0 obj\n<< /Type /XRef /Size 7 /W [1 1 1] /Root 1 0 R /Length 0 >>\nstream\n\nendstream\nendobj\ntrailer\n<< /Root 4 0 R >>\nstartxref\n0\n%%EOF\n`);
  assert.equal(PdfDocument.open(both).pageCount, 1);
});

test('when the same object is both stored directly and inside an object stream, a damaged file is rebuilt with the direct one', () => {
  const inner = '<< /Type /Catalog /Pages 2 0 R >> << /Type /Pages /Kids [] /Count 0 >> (compressed)';
  const table = `1 0 2 ${'<< /Type /Catalog /Pages 2 0 R >> '.length} 5 ${'<< /Type /Catalog /Pages 2 0 R >> << /Type /Pages /Kids [] /Count 0 >> '.length} `;
  const data = table + inner;
  const file = lat(`%PDF-1.5\n7 0 obj\n<< /Type /ObjStm /N 3 /First ${table.length} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\n5 0 obj\n(direct)\nendobj\ntrailer\n<< /Root 1 0 R >>\n`);
  const d = PdfDocument.open(file);
  assert.equal(d.rebuilt, true);
  assert.equal((d.get(new Ref(5, 0)) as PdfString).text, 'direct');
  assert.equal(d.pageCount, 0);
  assert.deepEqual(d.objectNumbers(), [1, 2, 5, 7]);
  const cat = d.get(new Ref(1, 0)) as Dict;
  assert.equal((cat.get('Type') as Name).name, 'Catalog');
});

// ---------------------------------------------------------------- character maps, object streams, depth

test('a character map: what makes codes two bytes long, which ranges are skipped, and how long a range may be', () => {
  assert.equal(parseToUnicode('1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <41> <0058> endbfchar').twoByte, true, 'the code space says so');
  assert.equal(parseToUnicode('1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <0058> endbfchar').twoByte, false);
  assert.equal(parseToUnicode('1 beginbfchar <0041> <0058> endbfchar').twoByte, true, 'a four-digit code does too');
  assert.equal(parseToUnicode('1 beginbfchar <41> <0058> endbfchar').twoByte, false);
  assert.equal(parseToUnicode('1 beginbfrange <0010> <0012> <0061> endbfrange').twoByte, true);
  assert.equal(parseToUnicode('1 beginbfrange <10> <12> <0061> endbfrange').twoByte, false);
  assert.equal(parseToUnicode('1 beginbfrange <10> <12> [<0061> <0062> <0063>] endbfrange').twoByte, false);
  assert.equal(parseToUnicode('1 beginbfrange <0010> <0012> [<0061> <0062> <0063>] endbfrange').twoByte, true);
  assert.equal(parseToUnicode('').twoByte, false);
  assert.equal(parseToUnicode('1 beginbfrange <0010> <000F> <0041> endbfrange').map.size, 0, 'a range that runs backwards is skipped');
  assert.equal(parseToUnicode('1 beginbfrange <0010> <0010> <0041> endbfrange').map.size, 1, 'a range of one');
  assert.equal(parseToUnicode('1 beginbfrange <00000000> <00010000> <0041> endbfrange').map.size, 0, 'a range of more than 65536 codes is skipped');
  assert.equal(parseToUnicode('1 beginbfrange <00000000> <0000FFFF> <0041> endbfrange').map.size, 65536, 'exactly 65536 is allowed');
  assert.equal(parseToUnicode('1 beginbfrange <0000> <0001> <> endbfrange').map.size, 0, 'a range whose start is empty gives nothing');
  assert.deepEqual([...parseToUnicode('1 beginbfrange <0005> <0006> [<0041>] endbfrange').map], [[5, 'A']], 'an array shorter than the range maps what it has');
  assert.deepEqual([...parseToUnicode('1 beginbfrange <0005> <0006> [<0041> <0042> <0043>] endbfrange').map], [[5, 'A'], [6, 'B']], 'and one longer is cut at the end of the range');
  assert.deepEqual([...parseToUnicode('1 beginbfrange <0005> <0006> <00410042> endbfrange').map], [[5, 'AB'], [6, 'AC']], 'only the last character of a multi-character start counts up');
  assert.deepEqual([...parseToUnicode('1 beginbfchar <0001> <00410042> <0002> <D83DDE00> <3> <> endbfchar').map], [[1, 'AB'], [2, '\u{1f600}'], [3, '']]);
  assert.deepEqual([...parseToUnicode('2 beginbfchar <01> <0041> endbfchar beginbfchar <02> <0042> endbfchar').map], [[1, 'A'], [2, 'B']], 'several sections are all read');
});

test('an object stream that says how many objects it holds, or where they start, in a way that cannot be true, hides them', () => {
  const objs = '<< /Type /Catalog /Pages 2 0 R >> << /Type /Pages /Kids [] /Count 0 >>';
  const table = `1 0 2 ${'<< /Type /Catalog /Pages 2 0 R >> '.length} `;
  for (const bad of [`/N -1 /First ${table.length}`, `/N 500001 /First ${table.length}`, `/N (x) /First ${table.length}`, `/First ${table.length}`, `/N 2 /First -1`, `/N 2 /First (x)`, '/N 2']) {
    const file = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 7: stream(`/Type /ObjStm ${bad}`, table + objs) }, '/Root 1 0 R');
    const d = PdfDocument.open(Buffer.from(file.toString('latin1').replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1'));
    assert.equal(d.rebuilt, true, bad);
    assert.ok(!d.objectNumbers().includes(2), `${bad}: object 2 lives in the broken stream and is not found`);
  }
  const ok = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 7: stream(`/Type /ObjStm /N 2 /First ${table.length}`, table + objs) }, '/Root 1 0 R');
  const found = PdfDocument.open(Buffer.from(ok.toString('latin1').replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1'));
  assert.ok(found.objectNumbers().includes(2));
  const exact = handmade({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 7: stream('/Type /ObjStm /N 0 /First 0', '') }, '/Root 1 0 R');
  assert.ok(PdfDocument.open(Buffer.from(exact.toString('latin1').replace(/startxref\n\d+/, 'startxref\n999999'), 'latin1')).objectNumbers().includes(7), 'a stream of nothing is fine');
});

test('text of a whole document is its pages joined by a blank line, and two-byte text advances two bytes at a time', () => {
  const d = PdfDocument.open(threePages());
  assert.equal(d.text(), [0, 1, 2].map((i) => d.pageText(i)).join('\n\n'));
  assert.ok(d.text().includes('Beta page') && d.text().includes('\n\n'));
  const cmap = '1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0041> <0041> <0042> <0042> endbfchar';
  const doc = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 10 Tf 100 700 Td <00410042> Tj ET'),
    5: '<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /ToUnicode 6 0 R >>',
    6: stream('', cmap),
  }));
  const [it] = doc.pageItems(0);
  assert.equal(it!.text, 'AB');
  near(it!.x2, 100 + 2 * 5, 'each two-byte code is one glyph of the default width');
});

test('the page tree may go forty levels down and no further', () => {
  const tree = (levels: number) => {
    const o: Record<number, string> = { 1: '<< /Type /Catalog /Pages 2 0 R >>' };
    for (let i = 0; i < levels; i++) o[2 + i] = `<< /Type /Pages /Kids [${3 + i} 0 R] >>`;
    o[2 + levels] = '<< /Type /Page >>';
    return PdfDocument.open(handmade(o));
  };
  assert.equal(tree(39).pageCount, 1);
  assert.equal(tree(40).pageCount, 1);
  assert.throws(() => tree(41).pages(), /nested too deeply/);
});

test('a /Differences list passes over entries that are neither a code nor a name, without moving the code', () => {
  const doc = PdfDocument.open(handmade({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    4: stream('', 'BT /F1 12 Tf 10 700 Td (AB) Tj ET'),
    5: '<< /Type /Font /Subtype /Type1 /Encoding << /Differences [65 (junk) [1 2] null /bullet /endash] >> >>',
  }));
  assert.equal(doc.pageText(0), '•–');
});
