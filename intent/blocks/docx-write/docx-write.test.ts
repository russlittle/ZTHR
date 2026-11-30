import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { docx, unzip } from '../docparse/index.ts';
import { docxWrite, xml, type Block, type DocxOptions } from './index.ts';

const opts: DocxOptions = { title: 'CPL Form', language: 'en-US', created: new Date('2026-11-29T10:00:00.123Z') };
const parts = (blocks: readonly Block[], o: Partial<DocxOptions> = {}) => {
  const z = unzip(docxWrite(blocks, { ...opts, ...o }));
  return (name: string) => z.get(name)?.toString('utf8') ?? '';
};
const doc = (blocks: readonly Block[]) => parts(blocks)('word/document.xml');

const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
/** A valid PNG of the given size. */
const png = (w: number, h: number) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.alloc(h * (1 + 3 * w)))), chunk('IEND', Buffer.alloc(0))]);
};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 10, 0, 20, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([4, 0, 2, 0, 0, 0, 0]), Buffer.from(';')]);

test('reads back through docparse: headings, paragraphs, lists, tables and fields', () => {
  const file = docxWrite(
    [
      { h: 'Credit for Prior Learning' },
      { p: 'An essay paragraph.' },
      { h: 'Learning', level: 2 },
      { list: ['one', { text: 'two', items: ['two-a'] }] },
      { list: ['first'], ordered: true },
      { table: [['Course', 'Credits'], ['ACC 101', '3']] },
      { field: 'Student name' },
      { field: 'Program', value: 'Business' },
      { pageBreak: true },
      { h: 'Six', level: 6 },
    ],
    opts,
  );
  assert.deepEqual(docx(file), [
    { text: 'Credit for Prior Learning', heading: 1 },
    { text: 'An essay paragraph.' },
    { text: 'Learning', heading: 2 },
    { text: 'one', list: true },
    { text: 'two', list: true },
    { text: 'two-a', list: true },
    { text: 'first', list: true },
    { text: 'Course' },
    { text: 'Credits' },
    { text: 'ACC 101' },
    { text: '3' },
    { text: 'Student name:' },
    { text: 'Program: Business' },
    { text: 'Six', heading: 6 },
  ]);
  assert.deepEqual(docxWrite([{ p: 'same' }], opts), docxWrite([{ p: 'same' }], opts), 'the same input gives the same bytes');
});

test('the package: content types, relationships and every part', () => {
  const get = parts([{ p: 'x' }]);
  const types = get('[Content_Types].xml');
  for (const part of ['/word/document.xml', '/word/styles.xml', '/word/numbering.xml', '/word/settings.xml', '/docProps/core.xml', '/docProps/app.xml']) assert.match(types, new RegExp(`PartName="${part}"`));
  assert.match(types, /wordprocessingml\.document\.main\+xml/);
  assert.match(types, /Extension="png" ContentType="image\/png".*Extension="jpeg" ContentType="image\/jpeg".*Extension="gif" ContentType="image\/gif"/);
  const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  assert.equal(get('_rels/.rels'), `${head}<Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${OD}/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  assert.equal(get('word/_rels/document.xml.rels'), `${head}<Relationship Id="rId1" Type="${OD}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${OD}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${OD}/settings" Target="settings.xml"/></Relationships>`);
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  assert.match(get('word/document.xml'), new RegExp(`<w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp=`));
  for (const p of ['word/styles.xml', 'word/numbering.xml', 'word/settings.xml']) assert.ok(get(p).includes(W), p);
  assert.match(get('docProps/app.xml'), /<Application>zthr docx-write<\/Application>/);
  assert.match(get('word/settings.xml'), /<w:themeFontLang w:val="en-US"\/>.*compatibilityMode.*w:val="15"/);
  for (const p of ['word/document.xml', 'word/styles.xml', 'docProps/core.xml', '[Content_Types].xml']) assert.ok(get(p).startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'), p);
  assert.match(get('word/document.xml'), /<w:sectPr><w:pgSz w:w="11906" w:h="16838"\/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/);
  assert.match(parts([{ p: 'x' }], { size: 'Letter' })('word/document.xml'), /<w:pgSz w:w="12240" w:h="15840"\/>/);
});

test('document properties, including language, with only what was given', () => {
  const full = parts([], { author: 'Registrar & Co', subject: 'Prior learning', keywords: ['cpl', 'form'], description: 'A <form>', modified: new Date('2026-12-01T00:00:00Z') })('docProps/core.xml');
  assert.match(full, /<dc:title>CPL Form<\/dc:title><dc:subject>Prior learning<\/dc:subject><dc:creator>Registrar &amp; Co<\/dc:creator><cp:keywords>cpl, form<\/cp:keywords><dc:description>A &lt;form&gt;<\/dc:description><dc:language>en-US<\/dc:language>/);
  assert.match(full, /<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-29T10:00:00Z<\/dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-12-01T00:00:00Z<\/dcterms:modified>/);
  assert.equal(
    parts([], { keywords: [] })('docProps/core.xml'),
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>CPL Form</dc:title><dc:language>en-US</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">2026-11-29T10:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-11-29T10:00:00Z</dcterms:modified></cp:coreProperties>',
  );
  assert.match(parts([])('word/styles.xml'), /<w:lang w:val="en-US" w:eastAsia="en-US" w:bidi="en-US"\/>/);
  assert.throws(() => docxWrite([], { ...opts, title: '  ' }), /needs a title/);
  assert.throws(() => docxWrite([], { ...opts, language: 'english!' }), (e: Error) => e instanceof TypeError && /english! is not a BCP 47 language tag/.test(e.message));
  for (const ok of ['en', 'haw', 'zh-Hant-TW', 'es-419']) assert.doesNotThrow(() => docxWrite([], { ...opts, language: ok }));
  for (const bad of ['e', 'engl', 'en-', 'en-abcdefghi', 'x en']) assert.throws(() => docxWrite([], { ...opts, language: bad }), TypeError);
});

test('headings use the built-in styles with outline levels; levels outside 1 to 6 are refused', () => {
  const styles = parts([])('word/styles.xml');
  const style = (id: string) => new RegExp(`<w:style [^>]*w:styleId="${id}">.*?</w:style>`).exec(styles)?.[0];
  for (let n = 1; n <= 6; n++) {
    const size = [32, 28, 26, 24, 22, 22][n - 1];
    assert.equal(style(`Heading${n}`), `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:style>`);
  }
  assert.equal(style('ListParagraph'), '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="40"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>');
  assert.equal(style('Caption'), '<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="35"/><w:qFormat/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>');
  assert.match(style('TableGrid')!, /<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="000000"\/><w:left [^>]*\/><w:bottom [^>]*\/><w:right [^>]*\/><w:insideH [^>]*\/><w:insideV [^>]*\/><\/w:tblBorders>/);
  for (const part of [styles, parts([{ list: ['a'], ordered: true }])('word/numbering.xml')]) assert.doesNotMatch(part.slice(part.indexOf('\n')), />[^<]+</, 'no stray text between elements');
  assert.match(styles, /<w:style w:type="paragraph" w:default="1" w:styleId="Normal">/);
  assert.match(styles, /w:styleId="TableGrid">.*<w:top w:val="single".*<w:insideV w:val="single"/);
  assert.match(doc([{ h: 'T', level: 3, lang: 'fr-FR' }]), /<w:p><w:pPr><w:pStyle w:val="Heading3"\/><\/w:pPr><w:r><w:rPr><w:lang w:val="fr-FR"\/><\/w:rPr><w:t xml:space="preserve">T<\/w:t><\/w:r><\/w:p>/);
  for (const level of [0, 7, 1.5, Number.NaN]) assert.throws(() => docxWrite([{ h: 'x', level }], opts), (e: Error) => e instanceof TypeError && /a heading level is 1 to 6/.test(e.message));
});

test('runs: bold, italic, other languages, tabs, line breaks, escaping and characters XML cannot hold', () => {
  const d = doc([{ p: ['a ', { text: 'b', bold: true }, { text: 'i', italic: true, lang: 'es' }, { text: 'n' }], lang: 'de' }, { p: 'x\ty\nz\t\t<&>"\u0001￾\uD800' }]);
  assert.match(d, /<w:r><w:rPr><w:lang w:val="de"\/><\/w:rPr><w:t xml:space="preserve">a <\/w:t><\/w:r><w:r><w:rPr><w:b\/><w:lang w:val="de"\/><\/w:rPr><w:t xml:space="preserve">b<\/w:t><\/w:r><w:r><w:rPr><w:i\/><w:lang w:val="es"\/><\/w:rPr>/);
  assert.match(d, /<w:p><w:r><w:t xml:space="preserve">x<\/w:t><w:tab\/><w:t xml:space="preserve">y<\/w:t><w:br\/><w:t xml:space="preserve">z<\/w:t><w:tab\/><w:tab\/><w:t xml:space="preserve">&lt;&amp;&gt;&quot;���<\/w:t><\/w:r><\/w:p>/);
  assert.equal(xml('ok \t\n\r é 😀 �'), 'ok \t\n\r é 😀 �');
  assert.equal(xml('\u001f\u007f￿'), '�\u007f�');
  assert.match(doc([{ p: '' }]), /<w:body><w:p><w:r><\/w:r><\/w:p><w:sectPr>/);
  assert.throws(() => docxWrite([{ p: [{ text: 'x', lang: 'bad lang' }] }], opts), TypeError);
});

test('lists: bullets share one numbering, each numbered list restarts, nesting to nine levels', () => {
  const get = parts([{ list: ['a', { text: 'b', items: [{ text: 'c', items: ['d'] }] }] }, { list: ['1'], ordered: true }, { list: ['x'] }, { list: ['2'], ordered: true }]);
  const d = get('word/document.xml');
  const ids = [...d.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"\/>/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(ids, ['0:1', '0:1', '1:1', '2:1', '0:2', '0:1', '0:3']);
  assert.match(d, /<w:pPr><w:pStyle w:val="ListParagraph"\/><w:numPr>/);
  const n = get('word/numbering.xml');
  assert.match(n, /<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"\/><w:lvl w:ilvl="0"><w:start w:val="1"\/><w:numFmt w:val="bullet"\/><w:lvlText w:val="•"\/><w:lvlJc w:val="left"\/><w:pPr><w:ind w:left="720" w:hanging="360"\/>/);
  assert.match(n, /<w:lvl w:ilvl="1"><w:start w:val="1"\/><w:numFmt w:val="bullet"\/><w:lvlText w:val="◦"\/>.*?w:left="1440"/);
  assert.match(n, /<w:lvl w:ilvl="2"><w:start w:val="1"\/><w:numFmt w:val="bullet"\/><w:lvlText w:val="▪"\/>/);
  assert.match(n, /<w:lvl w:ilvl="3"><w:start w:val="1"\/><w:numFmt w:val="bullet"\/><w:lvlText w:val="•"\/>/);
  assert.match(n, /<w:abstractNum w:abstractNumId="1">.*?<w:lvl w:ilvl="0"><w:start w:val="1"\/><w:numFmt w:val="decimal"\/><w:lvlText w:val="%1\."\/>.*?<w:lvl w:ilvl="1"><w:start w:val="1"\/><w:numFmt w:val="lowerLetter"\/><w:lvlText w:val="%2\."\/>.*?<w:numFmt w:val="lowerRoman"\/><w:lvlText w:val="%3\."\/>.*?<w:lvl w:ilvl="8">.*?w:left="6480"/);
  assert.equal((n.match(/<w:lvl /g) ?? []).length, 18);
  assert.match(n, /<\/w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"\/><\/w:num><w:num w:numId="2"><w:abstractNumId w:val="1"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"\/><\/w:lvlOverride><\/w:num><w:num w:numId="3"><w:abstractNumId w:val="1"\/>.*<\/w:num><\/w:numbering>$/);
  const deep = (n: number): string | { text: string; items: unknown[] } => (n ? { text: `l${n}`, items: [deep(n - 1)] } : 'leaf');
  assert.doesNotThrow(() => docxWrite([{ list: [deep(8) as never] }], opts));
  assert.throws(() => docxWrite([{ list: [deep(9) as never] }], opts), /at most nine levels/);
});

test('tables: a repeating header row, a caption, equal columns and padded rows', () => {
  const d = doc([{ table: [['Course', 'Credits'], ['ACC 101']], caption: 'Requested <credit>' }, { p: 'after' }]);
  assert.match(d, /<w:body><w:p><w:pPr><w:pStyle w:val="Caption"\/><w:keepNext\/><\/w:pPr><w:r><w:t xml:space="preserve">Requested &lt;credit&gt;<\/w:t><\/w:r><\/w:p><w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"\/><w:tblW w:w="9026" w:type="dxa"\/><w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"\/><w:tblCaption w:val="Requested &lt;credit&gt;"\/><\/w:tblPr><w:tblGrid><w:gridCol w:w="4513"\/><w:gridCol w:w="4513"\/><\/w:tblGrid>/);
  assert.match(d, /<w:tr><w:trPr><w:cantSplit\/><w:tblHeader\/><\/w:trPr><w:tc><w:tcPr><w:tcW w:w="4513" w:type="dxa"\/><\/w:tcPr><w:p><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Course<\/w:t>/);
  assert.match(d, /<\/w:tr><w:tr><w:tc><w:tcPr><w:tcW w:w="4513" w:type="dxa"\/><\/w:tcPr><w:p><w:r><w:t xml:space="preserve">ACC 101<\/w:t><\/w:r><\/w:p><\/w:tc><w:tc><w:tcPr><w:tcW w:w="4513" w:type="dxa"\/><\/w:tcPr><w:p><\/w:p><\/w:tc><\/w:tr><\/w:tbl><w:p><\/w:p><w:p><w:r><w:t xml:space="preserve">after/);
  assert.equal((d.match(/<w:tblHeader\/>/g) ?? []).length, 1);
  const plain = doc([{ table: [['a', 'b', 'c']], header: false }]);
  assert.match(plain, /<w:body><w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"\/><w:tblW w:w="9024" w:type="dxa"\/><w:tblLook w:firstRow="0" w:lastRow="0"[^>]*\/><\/w:tblPr><w:tblGrid>(?:<w:gridCol w:w="3008"\/>){3}<\/w:tblGrid><w:tr><w:tc>/);
  assert.doesNotMatch(plain, /tblHeader|<w:b\/>|tblCaption|Caption/);
  assert.throws(() => docxWrite([{ table: [] }], opts), /at least one cell/);
  assert.throws(() => docxWrite([{ table: [[]] }], opts), /at least one cell/);
});

test('fields: a label with its value, or ruled blank lines to write on', () => {
  assert.match(doc([{ field: 'Program', value: 'Business' }]), /<w:body><w:p><w:pPr><w:keepNext\/><\/w:pPr><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Program:<\/w:t><\/w:r><w:r><w:t xml:space="preserve"> Business<\/w:t><\/w:r><\/w:p><w:sectPr>/);
  const blank = doc([{ field: 'Notes', lines: 3 }]);
  assert.equal((blank.match(/<w:p><w:pPr><w:pStyle w:val="FieldLine"\/><\/w:pPr><\/w:p>/g) ?? []).length, 3);
  assert.match(doc([{ field: 'Name' }]), /<w:body><w:p><w:pPr><w:keepNext\/><\/w:pPr><w:r><w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Name:<\/w:t><\/w:r><\/w:p><w:p><w:pPr><w:pStyle w:val="FieldLine"\/><\/w:pPr><\/w:p><w:sectPr>/);
  assert.equal((doc([{ field: 'Name', lines: 0 }]).match(/FieldLine/g) ?? []).length, 0);
  assert.match(parts([])('word/styles.xml'), /w:styleId="FieldLine">.*?<w:pBdr><w:bottom w:val="single"/);
});

test('images: alternative text required, sized from the pixels or the width asked for, kept as media', () => {
  const get = parts([{ image: png(96, 48), alt: 'Chart of "credits"' }, { image: jpeg, alt: 'Photo', width: 72 }, { image: gif, alt: 'Logo' }, { image: png(4000, 1000), alt: 'Wide' }]);
  const d = get('word/document.xml');
  assert.match(d, /<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="914400" cy="457200"\/><wp:docPr id="1" name="Picture 1" descr="Chart of &quot;credits&quot;"\/>/);
  assert.match(d, /<pic:cNvPr id="1" name="Picture 1" descr="Chart of &quot;credits&quot;"\/>.*?<a:blip r:embed="rIdImage1"\/>.*?<a:ext cx="914400" cy="457200"\/>/);
  assert.match(d, /<wp:extent cx="914400" cy="457200"\/><wp:docPr id="2" name="Picture 2" descr="Photo"\/>/, 'one inch asked for, ten by twenty pixels');
  assert.match(d, /<wp:extent cx="38100" cy="19050"\/><wp:docPr id="3"/, 'four by two pixels');
  assert.match(d, /<wp:extent cx="5731510" cy="1432878"\/><wp:docPr id="4"/, 'never wider than the text');
  assert.match(d, /xmlns:wp="http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/wordprocessingDrawing" xmlns:a="http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/main" xmlns:pic="http:\/\/schemas\.openxmlformats\.org\/drawingml\/2006\/picture"/);
  assert.match(get('word/_rels/document.xml.rels'), /<Relationship Id="rIdImage1" Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/image" Target="media\/image1\.png"\/><Relationship Id="rIdImage2" [^>]*Target="media\/image2\.jpeg"\/><Relationship Id="rIdImage3" [^>]*Target="media\/image3\.gif"\/>/);
  assert.deepEqual(Buffer.from(get('word/media/image2.jpeg'), 'utf8').length > 0, true);
  const z = unzip(docxWrite([{ image: gif, alt: 'Logo' }], opts));
  assert.deepEqual(z.get('word/media/image1.gif'), gif);
  assert.throws(() => docxWrite([{ image: gif, alt: ' ' }], opts), /needs alternative text/);
  assert.throws(() => docxWrite([{ image: gif } as never], opts), /needs alternative text/);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([30, 0, 0, 0]), Buffer.from('WEBPVP8X'), Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 1, 0, 0])]);
  assert.throws(() => docxWrite([{ image: webp, alt: 'x' }], opts), /cannot show WebP/);
  assert.throws(() => docxWrite([{ image: Buffer.from('not an image'), alt: 'x' }], opts), /not a PNG, JPEG, GIF or WebP/);
});

test('a page break is a break of type page', () => {
  assert.match(doc([{ pageBreak: true }]), /<w:body><w:p><w:r><w:br w:type="page"\/><\/w:r><\/w:p><w:sectPr>/);
});
