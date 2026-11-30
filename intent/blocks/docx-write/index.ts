/**
 * Word documents (.docx, WordprocessingML in a zip) from a simple model: headings, paragraphs with bold, italic and
 * other-language runs, bulleted and numbered lists nested up to nine levels, tables with a header row, form fields as
 * a label with a value or ruled blank lines, images, and page breaks. Written to be accessible as well as valid:
 * headings use Word's built-in Heading 1 to 6 styles (so they form the navigation pane and a PDF's outline), lists use
 * real numbering, a table's first row repeats as a header row and the table can carry a caption, every image must
 * have alternative text, the document has a title, and the language is set for the document and for any paragraph
 * or run in another language. Document properties (title, author, subject, keywords, description, language, created
 * and modified) go in the core properties. The creation time is an argument, so the same input gives the same bytes.
 */
import { inspect } from '../imagemeta/index.ts';
import { zip } from '../tabular/index.ts';

export interface Run {
  readonly text: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  /** BCP 47 language of this run, when it differs from the paragraph's. */
  readonly lang?: string;
}

export type ListItem = string | { readonly text: string; readonly items?: readonly ListItem[] };

export type Block =
  | { readonly h: string; readonly level?: number; readonly lang?: string }
  | { readonly p: string | readonly (string | Run)[]; readonly lang?: string }
  | { readonly list: readonly ListItem[]; readonly ordered?: boolean }
  | { readonly table: readonly (readonly string[])[]; readonly header?: boolean; readonly caption?: string }
  | { readonly field: string; readonly value?: string; readonly lines?: number }
  | { readonly image: Uint8Array; readonly alt: string; readonly width?: number }
  | { readonly pageBreak: true };

export interface DocxOptions {
  readonly title: string;
  /** BCP 47 language of the document, such as en-US. */
  readonly language: string;
  readonly created: Date;
  readonly modified?: Date;
  readonly author?: string;
  readonly subject?: string;
  readonly keywords?: readonly string[];
  readonly description?: string;
  readonly size?: 'A4' | 'Letter';
}

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Text for XML: escaped, and characters XML cannot hold (controls, lone surrogates, U+FFFE/F) replaced with U+FFFD. */
export const xml = (s: string) =>
  s
    .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, '�')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const lang = (l: string) => {
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(l)) throw new TypeError(`${l} is not a BCP 47 language tag`);
  return l;
};

/** A run: tabs and line breaks become Word's own, and the text keeps its spaces. */
function run(r: Run, paraLang?: string): string {
  const l = r.lang ?? paraLang;
  const props = `${r.bold ? '<w:b/>' : ''}${r.italic ? '<w:i/>' : ''}${l ? `<w:lang w:val="${lang(l)}"/>` : ''}`;
  const body = r.text
    .split('\n')
    .map((line) => line.split('\t').map((t) => (t ? `<w:t xml:space="preserve">${xml(t)}</w:t>` : '')).join('<w:tab/>'))
    .join('<w:br/>');
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${body}</w:r>`;
}

const para = (runs: string, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs}</w:p>`;
const runs = (p: string | readonly (string | Run)[], l?: string) => (typeof p === 'string' ? [p] : p).map((r) => run(typeof r === 'string' ? { text: r } : r, l)).join('');

const PAGE = { A4: { w: 11906, h: 16838 }, Letter: { w: 12240, h: 15840 } };
const MARGIN = 1440;
const EMU_PER_TWIP = 635;

/** The .docx file. */
export function docxWrite(blocks: readonly Block[], o: DocxOptions): Buffer {
  if (!o.title.trim()) throw new TypeError('a document needs a title');
  const docLang = lang(o.language);
  const page = PAGE[o.size ?? 'A4'];
  const textWidth = page.w - 2 * MARGIN;
  const body: string[] = [];
  const media: { name: string; data: Uint8Array; id: string }[] = [];
  const ordered: number[] = [];
  for (const b of blocks) {
    if ('h' in b) {
      const level = b.level ?? 1;
      if (!Number.isInteger(level) || level < 1 || level > 6) throw new TypeError(`a heading level is 1 to 6, not ${level}`);
      body.push(para(runs(b.h, b.lang), `<w:pStyle w:val="Heading${level}"/>`));
    } else if ('p' in b) body.push(para(runs(b.p, b.lang)));
    else if ('list' in b) {
      // Each numbered list restarts at 1: its own numbering instance over the shared numbered definition.
      const num = b.ordered ? ordered.length + 2 : 1;
      if (b.ordered) ordered.push(num);
      const items = (list: readonly ListItem[], level: number): void => {
        for (const item of list) {
          if (level > 8) throw new TypeError('lists nest at most nine levels deep');
          const it = typeof item === 'string' ? { text: item } : item;
          body.push(para(runs(it.text), `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${num}"/></w:numPr>`));
          items(it.items ?? [], level + 1);
        }
      };
      items(b.list, 0);
    } else if ('table' in b) {
      const cols = b.table.reduce((m, r) => Math.max(m, r.length), 0);
      if (!cols) throw new TypeError('a table needs at least one cell');
      const width = Math.floor(textWidth / cols);
      const header = b.header ?? true;
      if (b.caption) body.push(para(runs(b.caption), '<w:pStyle w:val="Caption"/><w:keepNext/>'));
      const rows = b.table.map((r, i) => {
        const head = header && i === 0;
        const cells = Array.from({ length: cols }, (_, c) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${para(r[c] ? run({ text: r[c]!, bold: head }) : '')}</w:tc>`);
        return `<w:tr>${head ? '<w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>' : ''}${cells.join('')}</w:tr>`;
      });
      const caption = b.caption ? `<w:tblCaption w:val="${xml(b.caption)}"/>` : '';
      body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${width * cols}" w:type="dxa"/><w:tblLook w:firstRow="${header ? 1 : 0}" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>${caption}</w:tblPr><w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(cols)}</w:tblGrid>${rows.join('')}</w:tbl>`);
      // Word needs a paragraph between a table and whatever follows it.
      body.push(para(''));
    } else if ('field' in b) {
      body.push(para(run({ text: `${b.field}:`, bold: true }) + (b.value ? run({ text: ` ${b.value}` }) : ''), '<w:keepNext/>'));
      if (!b.value) for (let i = 0; i < (b.lines ?? 1); i++) body.push(para('', '<w:pStyle w:val="FieldLine"/>'));
    } else if ('image' in b) {
      if (!b.alt?.trim()) throw new TypeError('every image needs alternative text');
      const info = inspect(Buffer.from(b.image));
      if (info.kind === 'webp') throw new TypeError('Word cannot show WebP images: use PNG, JPEG or GIF');
      const n = media.length + 1;
      const id = `rIdImage${n}`;
      media.push({ name: `image${n}.${info.kind}`, data: b.image, id });
      // Pixels at 96 per inch, or the width asked for in points, never wider than the text.
      const twips = Math.min(textWidth, b.width !== undefined ? b.width * 20 : info.width * 15);
      const cx = twips * EMU_PER_TWIP;
      const cy = Math.round((cx * info.height) / info.width);
      const alt = xml(b.alt);
      body.push(
        para(
          `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${alt}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
            `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
            `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
        ),
      );
    } else body.push(para('<w:r><w:br w:type="page"/></w:r>'));
  }
  const document = `${HEAD}<w:document xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${WP}" xmlns:a="${A}" xmlns:pic="${PIC}"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="${page.w}" w:h="${page.h}"/><w:pgMar w:top="${MARGIN}" w:right="${MARGIN}" w:bottom="${MARGIN}" w:left="${MARGIN}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const date = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;
  const core =
    `${HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${xml(o.title)}</dc:title>${o.subject ? `<dc:subject>${xml(o.subject)}</dc:subject>` : ''}${o.author ? `<dc:creator>${xml(o.author)}</dc:creator>` : ''}${o.keywords?.length ? `<cp:keywords>${xml(o.keywords.join(', '))}</cp:keywords>` : ''}${o.description ? `<dc:description>${xml(o.description)}</dc:description>` : ''}` +
    `<dc:language>${docLang}</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">${date(o.created)}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${date(o.modified ?? o.created)}</dcterms:modified></cp:coreProperties>`;
  const rels = (list: readonly (readonly [string, string, string])[]) => `${HEAD}<Relationships xmlns="${PKG}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`).join('')}</Relationships>`;
  const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zip([
    {
      name: '[Content_Types].xml',
      data:
        `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="gif" ContentType="image/gif"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
        `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    },
    { name: '_rels/.rels', data: rels([['rId1', `${OD}/officeDocument`, 'word/document.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'], ['rId3', `${OD}/extended-properties`, 'docProps/app.xml']]) },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: `${HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>zthr docx-write</Application></Properties>` },
    { name: 'word/document.xml', data: document },
    { name: 'word/_rels/document.xml.rels', data: rels([['rId1', `${OD}/styles`, 'styles.xml'], ['rId2', `${OD}/numbering`, 'numbering.xml'], ['rId3', `${OD}/settings`, 'settings.xml'], ...media.map((m) => [m.id, `${OD}/image`, `media/${m.name}`] as const)]) },
    { name: 'word/styles.xml', data: styles(docLang) },
    { name: 'word/numbering.xml', data: numbering(ordered) },
    { name: 'word/settings.xml', data: `${HEAD}<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:themeFontLang w:val="${docLang}"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>` },
    ...media.map((m) => ({ name: `word/media/${m.name}`, data: m.data })),
  ]);
}

/** Heading sizes in half-points, Heading 1 to 6. */
const SIZES = [32, 28, 26, 24, 22, 22];

function styles(l: string): string {
  const heading = (n: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${SIZES[n - 1]}"/><w:szCs w:val="${SIZES[n - 1]}"/></w:rPr></w:style>`;
  return (
    `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="${l}" w:eastAsia="${l}" w:bidi="${l}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    [1, 2, 3, 4, 5, 6].map(heading).join('') +
    `<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="40"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="35"/><w:qFormat/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:customStyle="1" w:styleId="FieldLine"><w:name w:val="Field Line"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="000000"/></w:pBdr><w:spacing w:before="240" w:after="120"/></w:pPr></w:style>` +
    `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:uiPriority w:val="39"/><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`).join('')}</w:tblBorders><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`
  );
}

const BULLETS = ['•', '◦', '▪'];

/** A bulleted definition (numbering 1) and a numbered one, with one numbering instance per numbered list. */
function numbering(ordered: readonly number[]): string {
  const levels = (bullet: boolean) =>
    Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${bullet ? 'bullet' : ['decimal', 'lowerLetter', 'lowerRoman'][i % 3]}"/><w:lvlText w:val="${bullet ? BULLETS[i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
  return (
    `${HEAD}<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels(true)}</w:abstractNum><w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels(false)}</w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${ordered.map((n) => `<w:num w:numId="${n}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`
  );
}
