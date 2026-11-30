import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { pdf as makePdf } from '../pdf/index.ts';
import { zip } from '../tabular/index.ts';
import { Refused, decode, detect, odt, plain, read, received, rtf } from './index.ts';

/** RTF source with § for each backslash, so no escape in it is read by the TypeScript loader. */
const R = (s: string) => s.replaceAll('§', '\\');
const ODT = 'application/vnd.oasis.opendocument.text';
const odtFile = (body: string, mimetype = ODT) =>
  zip([
    { name: 'mimetype', data: mimetype },
    { name: 'content.xml', data: `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>${body}</office:text></office:body></office:document-content>` },
  ]);
const docxFile = (body: string) => zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'word/document.xml', data: `<w:document><w:body>${body}</w:body></w:document>` }]);

test('the kind comes from the bytes, not the name', () => {
  assert.equal(detect(Buffer.from('%PDF-1.7\n')), 'pdf');
  assert.equal(detect(Buffer.concat([Buffer.from('junk before the header '), Buffer.from('%PDF-1.4')])), 'pdf');
  assert.equal(detect(Buffer.concat([Buffer.alloc(1020, 32), Buffer.from('%PDF-1.4')])), 'text', 'only the first kilobyte');
  assert.equal(detect(Buffer.from('{\\rtf1\\ansi hello}')), 'rtf');
  assert.equal(detect(Buffer.from('﻿ \n{\\rtf1 x}')), 'rtf');
  assert.equal(detect(Buffer.from('x{\\rtf1 x}')), 'text');
  assert.equal(detect(odtFile('')), 'odt');
  assert.equal(detect(odtFile('', ` ${ODT}\n`)), 'odt');
  assert.equal(detect(docxFile('')), 'docx');
  assert.throws(() => detect(odtFile('', 'application/vnd.oasis.opendocument.spreadsheet')), /not a Word or OpenDocument text/);
  assert.throws(() => detect(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), (e: Error) => e instanceof Refused && /legacy Office 97-2003 file \(\.doc\)/.test(e.message));
  assert.equal(detect(Buffer.from('ab')), 'text');
  assert.equal(detect(new Uint8Array(Buffer.from('xx%PDF-1.7')).subarray(2)), 'pdf', 'a view into a larger buffer');
});

test('plain text: encodings by byte-order mark, UTF-8 when valid, else Windows-1252; binary refused', () => {
  assert.deepEqual(decode(Buffer.from('héllo')), { text: 'héllo', encoding: 'utf-8' });
  assert.deepEqual(decode(Buffer.from('﻿hé', 'utf8')), { text: 'hé', encoding: 'utf-8' });
  assert.deepEqual(decode(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hé', 'utf16le')])), { text: 'hé', encoding: 'utf-16le' });
  assert.deepEqual(decode(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('hé', 'utf16le').swap16()])), { text: 'hé', encoding: 'utf-16be' });
  assert.deepEqual(decode(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x93, 0x71, 0x94])), { text: 'café “q”', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0xef, 0xbb, 0x41])), { text: 'ï»A', encoding: 'windows-1252' }, 'half a byte-order mark is not one');
  assert.deepEqual(decode(Buffer.from([0xff, 0x41])), { text: 'ÿA', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0xfe, 0x41])), { text: 'þA', encoding: 'windows-1252' });
  assert.throws(() => decode(Buffer.from([0x41, 0, 0x42])), /binary data/);
});

test('plain text and Markdown become paragraphs, headings and list items', () => {
  assert.deepEqual(plain('# Title #\r\n\r\nFirst line\nsecond line\n\n  \n## Sub\n- one\n* two\n+ three\n12. four\n3) five\n   - six\ncontinued\n\n#nospace\n####### seven\n-nospace'), [
    { text: 'Title', heading: 1 },
    { text: 'First line\nsecond line' },
    { text: 'Sub', heading: 2 },
    { text: 'one', list: true },
    { text: 'two', list: true },
    { text: 'three', list: true },
    { text: 'four', list: true },
    { text: 'five', list: true },
    { text: 'six\ncontinued', list: true },
    { text: '#nospace\n####### seven\n-nospace' },
  ]);
  assert.deepEqual(plain('a\rb'), [{ text: 'a\nb' }]);
  assert.deepEqual(plain('###### Six  '), [{ text: 'Six', heading: 6 }]);
  assert.deepEqual(plain(''), []);
});

test('read: plain text verbatim as received, with its hash, size and encoding', () => {
  const bytes = Buffer.from('Essay <b>&\r\n\r\nSecond  para "q"\n');
  const r = read(bytes);
  assert.equal(r.kind, 'text');
  assert.equal(r.encoding, 'utf-8');
  assert.equal(r.text, 'Essay <b>&\n\nSecond  para "q"');
  assert.equal(r.received, '<pre class="received">Essay &lt;b&gt;&amp;\r\n\r\nSecond  para &quot;q&quot;\n</pre>');
  assert.equal(r.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(r.bytes, bytes.length);
  assert.deepEqual(r.warnings, []);
  assert.throws(() => read(Buffer.alloc(11, 65), { maxBytes: 10 }), /over 10 bytes/);
  assert.equal(read(Buffer.alloc(10, 65), { maxBytes: 10 }).text, 'AAAAAAAAAA');
  assert.throws(() => read(Buffer.alloc(50 * 1024 * 1024 + 1, 65)), /over 52428800 bytes/);
  assert.equal(read(Buffer.from('')).text, '');
});

test('received: escaped paragraphs, headings capped at h6, and runs of list items as one list', () => {
  assert.equal(
    received([{ text: 'T <x>', heading: 1 }, { text: 'a', list: true }, { text: 'b', list: true }, { text: 'p  "q"' }, { text: 'c', list: true }, { text: 'deep', heading: 9 }]),
    '<div class="received" style="white-space:pre-wrap"><h1>T &lt;x&gt;</h1><ul><li>a</li><li>b</li></ul><p>p  &quot;q&quot;</p><ul><li>c</li></ul><h6>deep</h6></div>',
  );
  assert.equal(received([]), '<div class="received" style="white-space:pre-wrap"></div>');
});

test('Word documents go through docparse', () => {
  const r = read(docxFile('<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p><w:p><w:r><w:t>Body &amp; more</w:t></w:r></w:p>'));
  assert.equal(r.kind, 'docx');
  assert.deepEqual(r.paragraphs, [{ text: 'Plan', heading: 2 }, { text: 'Body & more' }]);
  assert.equal(r.text, 'Plan\n\nBody & more');
  assert.equal(r.received, '<div class="received" style="white-space:pre-wrap"><h2>Plan</h2><p>Body &amp; more</p></div>');
  assert.equal(r.encoding, undefined);
});

test('OpenDocument text: headings, paragraphs, lists, spaces, tabs, breaks, notes and entities', () => {
  const body =
    '<text:sequence-decls><text:sequence-decl text:name="Table"/></text:sequence-decls>' +
    '<text:h text:style-name="H" text:outline-level="2">Prior <text:span>learning</text:span></text:h>' +
    '<text:h>Plain heading</text:h><text:h text:outline-level="3"/>' +
    '<text:p>A<text:s/>B<text:s text:c="3"/>C<text:tab/>D<text:line-break/>E   collapsed\n  here &amp; &lt;&gt; &quot;&apos; &#233; &#x263A;</text:p>' +
    '<text:p/><text:p>  </text:p>' +
    '<text:list><text:list-item><text:p>one</text:p><text:list><text:list-item><text:p>nested</text:p></text:list-item></text:list></text:list-item><text:list-item/></text:list>' +
    '<text:p>after<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>the note</text:p></text:note-body></text:note> list</text:p>' +
    '<text:p>kept<office:annotation><text:p>a comment</text:p></office:annotation><!-- <text:p>hidden</text:p> --> too</text:p>' +
    '<text:tracked-changes><text:changed-region><text:p>deleted</text:p></text:changed-region></text:tracked-changes>' +
    '<text:p><text:s text:c="5000"/>x</text:p><text:soft-page-break/>stray text<text:p>end<!-- unclosed';
  const r = read(odtFile(body));
  assert.equal(r.kind, 'odt');
  assert.deepEqual(r.paragraphs, [
    { text: 'Prior learning', heading: 2 },
    { text: 'Plain heading', heading: 1 },
    { text: '', heading: 3 },
    { text: 'A B   C\tD\nE collapsed here & <> "\' é ☺' },
    { text: 'one', list: true },
    { text: 'nested', list: true },
    { text: 'after list' },
    { text: 'the note' },
    { text: 'kept too' },
    { text: `${' '.repeat(1000)}x` },
  ]);
  assert.throws(() => odt(zip([{ name: 'mimetype', data: ODT }])), /no content.xml/);
  assert.throws(() => odt(odtFile('<text:p>&#x110000;</text:p>')), (e: Error) => e instanceof Refused && /&#x110000; is not a character/.test(e.message));
  assert.deepEqual(odt(odtFile('<text:p>&#1114111;&unknown;</text:p>')), [{ text: '\u{10ffff}&unknown;' }]);
  assert.deepEqual(odt(odtFile('<text:p>a<!-- x -->b<!-- y -->c</text:p>')), [{ text: 'abc' }]);
});

test('RTF: code pages, Unicode with fallbacks, paragraphs, breaks, tables, symbols', () => {
  const src = R(`{§rtf1§ansi§ansicpg1252§deff0{§fonttbl{§f0 Arial;}}{§colortbl;§red0§green0§blue0;}{§info{§title Secret title}}`) +
    R(`{§*§generator Word;}§pard Caf§'e9 na§u239?ve §uc2§u8364 XYZ§uc1  end§par `) +
    R(`Line§line two§tab tabbed §{braces§} back§§slash§~nb§_hy§-phen§emdash§endash§lquote q§rquote§ldblquote d§rdblquote§bullet§emspace§enspace§qmspace§par`) +
    R(`{§header Page header}{§footnote a note}{§field{§*§fldinst HYPERLINK "x"}{§fldrslt link text}}§par`) +
    R(`§trowd§cellx1000§cellx2000 A1§cell B1§cell§row`) + '\r\nafter\\\nnext' + R(`{§pict 0123abcd}§page last§sect sect}`);
  assert.deepEqual(rtf(src), [
    { text: 'Café naïve €Z end' },
    { text: 'Line\ntwo\ttabbed {braces} back\\slash nb‑hyphen—–‘q’“d”•   ' },
    { text: 'link text' },
    { text: 'A1\tB1' },
    { text: 'after' },
    { text: 'next' },
    { text: 'last' },
    { text: 'sect' },
  ]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg1251 §'cf§'f0§'e8§par}`)), [{ text: 'При' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg932 §'82§'a0§par}`)), [{ text: 'あ' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg65001 §'c3§'a9§par}`)), [{ text: 'é' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg10000 §'8e§par}`)), [{ text: 'é' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg99999 §'e9§par}`)), [{ text: 'é' }], 'an unknown code page falls back to Windows-1252');
  assert.deepEqual(rtf(R(`{§rtf1 §u-3913?§u-8956?§u55357§'3f§u56832 ?x§par}`)), [{ text: '\udd04😀x' }]);
  assert.deepEqual(rtf(R(`{§rtf1 §uc0§u233 x§par}`)), [{ text: 'éx' }]);
  assert.deepEqual(rtf(R(`{§rtf1 {§uc3 §u233 abcd}§u233 xy§par}`)), [{ text: 'édéy' }], 'the fallback count belongs to its group');
  assert.deepEqual(rtf(R(`{§rtf1 a§bin3 }}}b§par}`)), [{ text: 'ab' }]);
  assert.deepEqual(rtf(R(`{§rtf1 no par at the end}`)), [{ text: 'no par at the end' }]);
  assert.deepEqual(rtf(R(`{§rtf1 §par§par   §par x}}}`)), [{ text: 'x' }]);
  assert.deepEqual(rtf(R(`{§rtf1 a§'e9§'e8b c§u233§'e9 d§par}`)), [{ text: 'aéèb cé d' }], 'the \\u fallback is skipped once');
});

test('RTF: headings from outline levels and heading styles, list items, and the depth limit', () => {
  const src = R(`{§rtf1{§stylesheet{§s0 Normal;}{§s1§sbasedon0 §b heading 1;}{§s2 Heading  3;}{§*§cs10 heading 4;}{§s5 Not a heading;}}`) +
    R(`§pard§s1 By style§par§pard§s2 Third§par§pard§s5 Normal one§par§pard§outlinelevel1 Outline two§par still two§par§pard§outlinelevel9 nine§par`) +
    R(`§pard§s10 none§par§pard§s1§par§pard{§listtext§'b7§tab}§ls1 item§par§pard{§pntext 1.}second§par§pard§ilvl0 third§par§pard plain§par}`);
  assert.deepEqual(rtf(src), [
    { text: 'By style', heading: 1 },
    { text: 'Third', heading: 3 },
    { text: 'Normal one' },
    { text: 'Outline two', heading: 2 },
    { text: 'still two', heading: 2 },
    { text: 'nine' },
    { text: 'none' },
    { text: '', heading: 1 },
    { text: 'item', list: true },
    { text: 'second', list: true },
    { text: 'third', list: true },
    { text: 'plain' },
  ]);
  assert.throws(() => rtf('{'.repeat(201)), (e: Error) => e instanceof Refused && /nested more than 200 groups deep/.test(e.message));
  assert.deepEqual(rtf(`${'{'.repeat(200)}x`), [{ text: 'x' }]);
  assert.throws(() => rtf('{{{x', 2), /more than 2 groups/);
  const r = read(Buffer.from(src));
  assert.equal(r.kind, 'rtf');
  assert.match(r.received, /^<div class="received" style="white-space:pre-wrap"><h1>By style<\/h1><h3>Third<\/h3>/);
});

test('PDF: paragraphs from line spacing, page text as received, scans warned about, damage and encryption refused', () => {
  const file = makePdf([{ h: 'Prior learning' }, { p: 'I managed the budget for a team of twelve people and learned to forecast spending over many months of the year.' }, { p: 'Second paragraph.' }], { title: 'Essay' });
  const r = read(file);
  assert.equal(r.kind, 'pdf');
  assert.deepEqual(r.paragraphs, [
    { text: 'Prior learning' },
    { text: 'I managed the budget for a team of twelve people and learned to forecast spending over many months of the year.' },
    { text: 'Second paragraph.' },
    { text: '1 of 1' },
  ]);
  assert.equal(r.text.split('\n\n').length, 4);
  assert.deepEqual(r.warnings, []);
  assert.match(r.received, /^<div class="received"><section data-page="1"><pre>Prior learning\nI managed the budget for a team of twelve people and learned to forecast spending over many\nmonths of the year\.\nSecond paragraph\.\n1 of 1<\/pre><\/section><\/div>$/);
  const two = read(makePdf([{ p: 'Page one.' }, { space: 2000 }, { p: 'Page <two>.' }], { title: 'T', footer: () => '' }));
  assert.deepEqual(two.paragraphs, [{ text: 'Page one.' }, { text: 'Page <two>.' }]);
  assert.equal(two.received, '<div class="received"><section data-page="1"><pre>Page one.</pre></section><section data-page="2"><pre>Page &lt;two&gt;.</pre></section></div>');
  assert.deepEqual(two.warnings, [], 'a page with an empty item and text has a text layer');
  const blank = read(makePdf([{ space: 10 }], { title: 'Scan', footer: () => ' ' }));
  assert.deepEqual([blank.paragraphs, blank.warnings], [[], ['page 1 has no text layer (a scan needs OCR)']]);
  assert.deepEqual(read(makePdf([{ p: 'x' }], { title: 'T', footer: () => ' ' })).warnings, [], 'one blank item among text is still a text layer');
  assert.throws(() => read(Buffer.from('%PDF-1.7\nnothing else')), (e: Error) => e instanceof Refused && /^this PDF cannot be read: /.test(e.message));
  const enc = Buffer.from(file.toString('latin1').replace('/Root', '/Encrypt << /Filter /Standard /V 2 /R 3 /O <00> /U <00> /P -4 >> /Root'), 'latin1');
  assert.throws(() => read(enc), /this PDF cannot be read: .*encrypted/);
});

test('PDF: a change of font size starts a paragraph, close lines join', () => {
  const page = (ops: string) => {
    const content = `BT ${ops} ET`;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
    let out = '%PDF-1.7\n';
    const offs: number[] = [];
    objs.forEach((o, i) => {
      offs.push(out.length);
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const x = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };
  const at = (size: number, y: number, s: string) => `/F1 ${size} Tf 1 0 0 1 50 ${y} Tm (${s}) Tj`;
  assert.deepEqual(read(page([at(10, 700, 'a'), at(10, 684, 'b'), at(10, 667.9, 'c'), at(10, 652, 'd'), at(10.4, 640, 'e'), at(11, 628, 'f')].join(' '))).paragraphs, [{ text: 'a b' }, { text: 'c d e' }, { text: 'f' }]);
  assert.deepEqual(read(page([at(10, 700, 'x'), at(10, 700, 'y')].join(' '))).paragraphs, [{ text: 'xy' }]);
  assert.deepEqual(read(page([at(10, 700, 'x'), at(10, 695, 'z'), at(10, 694.5, 'w')].join(' '))).paragraphs, [{ text: 'xz w' }], 'within half a size is one line');
});

test('zip limits and refusals reach the zip reader', () => {
  assert.throws(() => read(odtFile('<text:p>x</text:p>'), { maxEntries: 1 }), /too many entries/);
  assert.throws(() => detect(docxFile(''), { maxEntries: 1 }), /too many entries/);
  assert.throws(() => read(Buffer.from('PK\x03\x04 damaged', 'latin1')), Refused);
});

test('edge cases of detection, decoding, Markdown and the rendering', () => {
  assert.throws(() => detect(Buffer.from([0x50, 0x4b, 3, 4])), /not a zip file/);
  assert.deepEqual(decode(Buffer.from([0x41, 0xfe])), { text: 'Aþ', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0x41, 0xff])), { text: 'Aÿ', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0xef, 0xbb, 0xbf, 0xe9])), { text: 'é', encoding: 'windows-1252' }, 'the mark is dropped even when the rest is not UTF-8');
  assert.deepEqual(decode(Buffer.from([0x41, 0xbb, 0xbf, 0xe9])), { text: 'A»¿é', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0xef, 0x41, 0xbf, 0xe9])), { text: 'ïA¿é', encoding: 'windows-1252' });
  assert.deepEqual(decode(Buffer.from([0x41, 0x41, 0xbf, 0xe9])), { text: 'AA¿é', encoding: 'windows-1252' });
  assert.deepEqual(plain('#  Two\n-  two\nsee - this\n1.  x'), [{ text: 'Two', heading: 1 }, { text: 'two\nsee - this', list: true }, { text: 'x', list: true }]);
  assert.equal(received([{ text: 'a', list: true }]), '<div class="received" style="white-space:pre-wrap"><ul><li>a</li></ul></div>');
});

test('OpenDocument edge cases: empty and stray skip elements, nested skips, high outline levels, stray closes', () => {
  assert.deepEqual(odt(odtFile('<text:p>a<office:annotation/>b</text:p>')), [{ text: 'ab' }]);
  assert.deepEqual(odt(odtFile('<text:p>a</office:annotation>b</text:p>')), [{ text: 'ab' }]);
  assert.deepEqual(odt(odtFile('<text:p>a<office:annotation><text:s/><text:h>x</text:h></office:annotation>b</text:p>')), [{ text: 'ab' }]);
  assert.deepEqual(odt(odtFile('<office:annotation><office:annotation>x</office:annotation>y</office:annotation><text:p>z</text:p>')), [{ text: 'z' }]);
  assert.deepEqual(odt(odtFile('<text:h text:outline-level="10">Deep</text:h>')), [{ text: 'Deep', heading: 10 }]);
  assert.deepEqual(odt(odtFile('</text:p><text:p>x</text:p>')), [{ text: 'x' }]);
  assert.deepEqual(odt(odtFile('<text:p>&#0;</text:p>')), [{ text: '\u0000' }]);
  assert.deepEqual(odt(odtFile('<text:p>a<!-- x</text:p>')), [], 'an unclosed comment runs to the end');
});

test('RTF edge cases: style names, skipped groups, control words without numbers, raw 8-bit text and more code pages', () => {
  assert.deepEqual(rtf(R(`{§rtf1{§stylesheet{§s1 heading 1;}}§s1 T§par}`)), [{ text: 'T', heading: 1 }]);
  assert.deepEqual(rtf(R(`{§rtf1{§stylesheet{§s1 h§'65ading 2;}{§s2§b  heading 3;}{§s3 subheading 1;}{§s4 heading 1 Char;}}§s1 A§par§pard§s2 B§par§pard§s3 C§par§pard§s4 D§par}`)), [{ text: 'A', heading: 2 }, { text: 'B', heading: 3 }, { text: 'C' }, { text: 'D' }]);
  assert.deepEqual(rtf(R(`{§rtf1{§fonttbl{§f0 Ar§'e9al;}}{§stylesheet{§s1 heading 1;}}§s1 T§par}`)), [{ text: 'T', heading: 1 }], 'skipped text does not reach the style names');
  assert.deepEqual(rtf(R(`{§rtf1{§*§unknowndest hidden}shown§par}`)), [{ text: 'shown' }]);
  assert.deepEqual(rtf(`{\\rtf1 a\\\rb}`), [{ text: 'a' }, { text: 'b' }]);
  assert.deepEqual(rtf(R(`{§rtf1 a§u b§par}`)), [{ text: 'ab' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg1251§ansicpg §'cf§par}`)), [{ text: 'П' }]);
  assert.deepEqual(rtf(R(`{§rtf1§uc§u233?x§par}`)), [{ text: 'éx' }]);
  assert.deepEqual(rtf(R(`{§rtf1{§stylesheet{§s heading 2;}}§pard§s x§par}`)), [{ text: 'x' }]);
  assert.deepEqual(rtf(R(`{§rtf1§pard§outlinelevel1§s10 x§par§pard§outlinelevel y§par}`)), [{ text: 'x', heading: 2 }, { text: 'y' }]);
  assert.deepEqual(rtf(R(`{§rtf1§pard§ls1 item§par}`)), [{ text: 'item', list: true }]);
  assert.deepEqual(rtf(R(`{§rtf1 a§bin3 xyzb§bin c§par}`)), [{ text: 'abc' }]);
  assert.deepEqual(rtf('{\\rtf1 café \u0093q\u0094\\par}'), [{ text: 'café “q”' }], 'raw 8-bit text is in the code page');
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg936 §'c4§'e3§par}`)), [{ text: '你' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg949 §'b0§'a1§par}`)), [{ text: '가' }]);
  assert.deepEqual(rtf(R(`{§rtf1§ansicpg950 §'a4§'a4§par}`)), [{ text: '中' }]);
  assert.deepEqual(rtf(R(`{§rtf1§outlinelevel0 x§par  }`)), [{ text: 'x', heading: 1 }]);
  assert.deepEqual(rtf(R(`{§rtf1 §u233 \r\n?x§par}`)), [{ text: 'éx' }], 'a line break is not a fallback character');
});

test('PDF edge cases: lines drawn out of order, mixed sizes on a line, a size change of exactly half a point', () => {
  const page = (ops: string) => {
    const content = `BT ${ops} ET`;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
    let out = '%PDF-1.7\n';
    const offs: number[] = [];
    objs.forEach((o, i) => {
      offs.push(out.length);
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const x = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };
  const at = (size: number, y: number, s: string, x = 50) => `/F1 ${size} Tf 1 0 0 1 ${x} ${y} Tm (${s}) Tj`;
  assert.deepEqual(read(page([at(10, 600, 'b'), at(10, 700, 'a')].join(' '))).paragraphs, [{ text: 'a' }, { text: 'b' }]);
  assert.deepEqual(read(page([at(10, 700, 'a'), at(10, 684, 'b'), at(12, 684, 'c', 300)].join(' '))).paragraphs, [{ text: 'a' }, { text: 'b c' }], 'the largest size on a line counts');
  assert.deepEqual(read(page([at(10, 700, 'a'), at(10.5, 690, 'b')].join(' '))).paragraphs, [{ text: 'a' }, { text: 'b' }]);
});
