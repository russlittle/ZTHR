/**
 * Any standard text file in one call: Word (.docx), OpenDocument text (.odt), rich text (.rtf), PDF with a text layer,
 * and plain text or Markdown in UTF-8, UTF-16 or Windows-1252. The type is read from the bytes, never from the name.
 * Each comes back three ways: paragraphs (with headings and list items marked), plain text with a blank line between
 * paragraphs, and `received`, an escaped HTML rendering of the file as it came in (its own line breaks, spacing and
 * characters, untouched), with the SHA-256 of the bytes so the copy shown can be tied to the file kept.
 *
 * Zip-based files go through docparse's zip reader (bombs, unsafe paths and damaged archives are refused), PDFs
 * through pdf-parse. Everything that cannot be read is a Refused error saying why: a legacy .doc, an encrypted PDF,
 * a zip that is not a text document, binary data, a file over the size limit, or RTF nested past a depth limit.
 */
import { createHash } from 'node:crypto';
import { Refused, docx, unzip, type Para, type ZipLimits } from '../docparse/index.ts';
import { PdfDocument, itemsToText, type TextItem } from '../pdf-parse/index.ts';

export { Refused, type Para };

export type Kind = 'docx' | 'odt' | 'rtf' | 'pdf' | 'text';

export interface TextFile {
  readonly kind: Kind;
  /** For plain text: utf-8, utf-16le, utf-16be or windows-1252. */
  readonly encoding?: string;
  readonly paragraphs: readonly Para[];
  /** The paragraphs' text, a blank line between each. */
  readonly text: string;
  /** Escaped HTML of the file as received: plain text verbatim in <pre>, documents paragraph by paragraph, PDFs page by page. */
  readonly received: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Things a reader should know, such as PDF pages without a text layer. */
  readonly warnings: readonly string[];
}

export interface ReadOptions extends ZipLimits {
  /** Largest file accepted, in bytes (default 50 MB). */
  readonly maxBytes?: number;
}

const ODT = 'application/vnd.oasis.opendocument.text';

/** The kind of file, from its first bytes (and for a zip, its contents). */
export function detect(b: Uint8Array, o: ZipLimits = {}): Kind {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (buf.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  if (/^(?:﻿)?\s*\{\\rtf/.test(buf.subarray(0, 64).toString('utf8'))) return 'rtf';
  const sig = buf.length >= 4 ? buf.readUInt32LE(0) : 0;
  if (sig === 0xe011cfd0) throw new Refused('this is a legacy Office 97-2003 file (.doc): save it as .docx, .odt, .rtf or PDF');
  if (sig === 0x04034b50) {
    const z = unzip(buf, o);
    if (z.get('mimetype')?.toString('latin1').trim() === ODT) return 'odt';
    if (z.has('word/document.xml')) return 'docx';
    throw new Refused('this zip archive is not a Word or OpenDocument text document');
  }
  return 'text';
}

/** Reads any supported file into paragraphs, plain text and a faithful rendering. */
export function read(b: Uint8Array, o: ReadOptions = {}): TextFile {
  const max = o.maxBytes ?? 50 * 1024 * 1024;
  if (b.byteLength > max) throw new Refused(`the file is over ${max} bytes`);
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const kind = detect(buf, o);
  const base = { kind, sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  const done = (paragraphs: Para[], received: string, more: { encoding?: string; warnings?: string[] } = {}): TextFile => ({ ...base, ...more, paragraphs, text: paragraphs.map((p) => p.text).join('\n\n'), received, warnings: more.warnings ?? [] });
  if (kind === 'pdf') {
    const { paragraphs, pages, warnings } = pdf(buf);
    return done(paragraphs, `<div class="received">${pages.map((t, i) => `<section data-page="${i + 1}"><pre>${esc(t)}</pre></section>`).join('')}</div>`, { warnings });
  }
  if (kind === 'text') {
    const { text, encoding } = decode(buf);
    return done(plain(text), `<pre class="received">${esc(text)}</pre>`, { encoding });
  }
  const paragraphs = kind === 'docx' ? docx(buf, o) : kind === 'odt' ? odt(buf, o) : rtf(buf.toString('latin1'));
  return done(paragraphs, received(paragraphs));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Paragraphs as HTML, spacing kept: headings as h1 to h6, runs of list items as one list. */
export function received(paras: readonly Para[]): string {
  let out = '<div class="received" style="white-space:pre-wrap">';
  paras.forEach((p, i) => {
    if (p.list && !paras[i - 1]?.list) out += '<ul>';
    const tag = p.heading ? `h${Math.min(6, p.heading)}` : p.list ? 'li' : 'p';
    out += `<${tag}>${esc(p.text)}</${tag}>`;
    if (p.list && !paras[i + 1]?.list) out += '</ul>';
  });
  return `${out}</div>`;
}

// ---------------------------------------------------------------- plain text

/** UTF-8 or UTF-16 by byte-order mark, UTF-8 if it is valid, else Windows-1252; binary data is refused. */
export function decode(buf: Buffer): { text: string; encoding: string } {
  const bom = buf.subarray(0, 3);
  if (bom[0] === 0xff && bom[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  if (bom[0] === 0xfe && bom[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  const body = bom[0] === 0xef && bom[1] === 0xbb && bom[2] === 0xbf ? buf.subarray(3) : buf;
  if (body.includes(0)) throw new Refused('this is binary data, not a text file');
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(body), encoding: 'windows-1252' };
  }
}

/**
 * Plain text or Markdown as paragraphs: a blank line ends one; a line starting "#" to "######" and a space is a
 * heading, and one starting "-", "*", "+" or a number with "." or ")" and a space is a list item, each its own
 * paragraph. Other lines join the paragraph they follow, their line breaks kept.
 */
export function plain(text: string): Para[] {
  const out: Para[] = [];
  let cur: { text: string; heading?: number; list?: boolean } | undefined;
  const end = () => {
    if (cur) out.push(cur);
    cur = undefined;
  };
  for (const line of text.split(/\r\n|\r|\n/)) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    const li = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(.*)/.exec(line);
    if (!line.trim()) end();
    else if (h) end(), out.push({ text: h[2]!, heading: h[1]!.length });
    else if (li) end(), (cur = { text: li[1]!, list: true });
    else if (cur) cur.text += `\n${line}`;
    else cur = { text: line };
  }
  end();
  return out;
}

// ---------------------------------------------------------------- OpenDocument

const unxml = (s: string) =>
  s.replace(/&(?:(lt)|(gt)|(quot)|(apos)|#x([0-9a-f]{1,6})|#(\d{1,7})|(amp));/gi, (m, lt, gt, quot, apos, hex, dec) => {
    const n = hex ? parseInt(hex, 16) : dec ? Number(dec) : -1;
    if (n > 0x10ffff) throw new Refused(`${m} is not a character`);
    return lt ? '<' : gt ? '>' : quot ? '"' : apos ? "'" : n >= 0 ? String.fromCodePoint(n) : '&';
  });

/** Elements whose content is not part of the text: comments, tracked changes and note numbers. */
const ODT_SKIP = new Set(['office:annotation', 'text:tracked-changes', 'text:note-citation']);

/**
 * The paragraphs and headings of an OpenDocument text, in document order. A paragraph inside another (a note, a
 * frame) is its own paragraph after the one holding it. Whitespace is collapsed as ODF requires; text:s, text:tab
 * and text:line-break give spaces, tabs and line breaks.
 */
export function odt(buf: Buffer, o: ZipLimits = {}): Para[] {
  const raw = unzip(buf, o).get('content.xml')?.toString('utf8');
  if (raw === undefined) throw new Refused('not an OpenDocument text: there is no content.xml');
  // An unclosed comment runs to the end, so one pass removes every comment in linear time.
  const xml = raw.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const done: { order: number; p: Para }[] = [];
  const open: { order: number; text: string; heading?: number; list: boolean }[] = [];
  let order = 0;
  let lists = 0;
  let skip = 0;
  for (const m of xml.matchAll(/<(\/?)([\w.-]+:[\w.-]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, close, name, attrs, empty, chars] = m;
    const top = open.at(-1);
    if (chars !== undefined) {
      if (top && !skip) top.text += unxml(chars.replace(/[ \t\r\n]+/g, ' '));
      continue;
    }
    if (ODT_SKIP.has(name!)) {
      if (!empty) skip = Math.max(0, skip + (close ? -1 : 1));
      continue;
    }
    if (skip) continue;
    if (name === 'text:list-item') lists += close ? -1 : empty ? 0 : 1;
    else if (name === 'text:p' || name === 'text:h') {
      const level = name === 'text:h' ? Number(/text:outline-level="(\d+)"/.exec(attrs!)?.[1] ?? 1) : 0;
      if (!close) open.push({ order: order++, text: '', ...(level ? { heading: level } : {}), list: lists > 0 });
      if (close || empty) {
        const p = open.pop();
        if (p) done.push({ order: p.order, p: { text: p.text, ...(p.heading ? { heading: p.heading } : {}), ...(p.list ? { list: true } : {}) } });
      }
    } else if (top && name === 'text:s') top.text += ' '.repeat(Math.min(1000, Number(/text:c="(\d+)"/.exec(attrs!)?.[1] ?? 1)));
    else if (top && name === 'text:tab') top.text += '\t';
    else if (top && name === 'text:line-break') top.text += '\n';
  }
  return done
    .sort((a, b) => a.order - b.order)
    .map((d) => d.p)
    .filter((p) => p.text.trim() || p.heading);
}

// ---------------------------------------------------------------- RTF

/** Destinations whose content is not body text. */
const RTF_SKIP = new Set('fonttbl colortbl info pict object header headerl headerr headerf footer footerl footerr footerf footnote annotation atnid atnauthor fldinst listtable listoverridetable revtbl rsidtbl generator themedata colorschememapping datastore latentstyles xmlnstbl filetbl bkmkstart bkmkend nonshppict shp shpinst pnseclvl mmathPr wgrffmtfilter userprops docvar'.split(' '));
const RTF_CHAR: Readonly<Record<string, string>> = { line: '\n', tab: '\t', cell: '\t', emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: ' ', enspace: ' ', qmspace: ' ', '~': ' ', _: '‑', '{': '{', '}': '}', '\\': '\\' };

interface RtfState {
  /** Inside a destination that is not body text. */
  skip: boolean;
  /** Inside the style sheet. */
  styles: boolean;
  uc: number;
  style: number;
}

/**
 * The paragraphs of an RTF document: text in the document's code page (\ansicpg, Windows-1252 by default) and Unicode
 * (\u with its \uc fallback skipped), \par and \row ending paragraphs, \line, \tab and table cells, and headings from
 * \outlinelevel or a style named "heading N". Font tables, pictures, headers, footers, field codes and every \*
 * destination are left out. Groups nested deeper than `maxDepth` (default 200) are refused.
 */
export function rtf(src: string, maxDepth = 200): Para[] {
  const out: Para[] = [];
  const headings = new Map<number, number>();
  let decoder = new TextDecoder('windows-1252');
  let state: RtfState = { skip: false, styles: false, uc: 1, style: 0 };
  const stack: RtfState[] = [];
  let text = '';
  let heading = 0;
  let list = false;
  let styleName = '';
  let skipChars = 0;
  let bytes: number[] = [];
  const emit = (s: string) => {
    if (state.skip) return;
    if (state.styles) styleName += s;
    else text += s;
  };
  const flush = () => {
    emit(decoder.decode(Uint8Array.from(bytes)));
    bytes = [];
  };
  const para = () => {
    const t = text.replace(/\t$/, '');
    if (t.trim() || heading) out.push({ text: t, ...(heading ? { heading } : {}), ...(list ? { list: true } : {}) });
    text = '';
  };
  /** Text between control words: raw line breaks are not text; a style sheet entry ends at ";". */
  const chars = (raw: string) => {
    const all = raw.replace(/[\r\n]/g, '');
    const n = Math.min(skipChars, all.length);
    skipChars -= n;
    const s = all.slice(n);
    if (!state.styles) {
      bytes = [...Buffer.from(s, 'latin1')];
      return;
    }
    for (const ch of s)
      if (ch !== ';') styleName += ch;
      else {
        const h = /^heading\s*(\d)$/i.exec(styleName.trim());
        if (h) headings.set(state.style, Number(h[1]));
        styleName = '';
      }
  };
  const re = /\\([a-zA-Z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\([^a-zA-Z'])|([{}])/g;
  let from = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(src)); from = re.lastIndex) {
    const [, word, param, hex, symbol, brace] = m;
    if (m.index > from) {
      flush();
      chars(src.slice(from, m.index));
    }
    if (hex !== undefined) {
      if (skipChars > 0) skipChars--;
      else bytes.push(parseInt(hex, 16));
      continue;
    }
    flush();
    if (brace === '{') {
      if (stack.length >= maxDepth) throw new Refused(`the RTF is nested more than ${maxDepth} groups deep`);
      stack.push(state);
      state = { ...state };
    } else if (brace === '}') state = stack.pop() ?? state;
    else if (symbol !== undefined) {
      if (symbol === '*') state.skip = true;
      else if (symbol === '\n' || symbol === '\r') para();
      else if (RTF_CHAR[symbol]) emit(RTF_CHAR[symbol]!);
    } else {
      const n = param === undefined ? undefined : Number(param);
      if (RTF_SKIP.has(word!)) state.skip = true;
      else if (word === 'stylesheet') state.styles = true;
      else if (word === 'listtext' || word === 'pntext') (state.skip = true), (list = true);
      else if (word === 'par' || word === 'row' || word === 'sect' || word === 'page') para();
      else if (word === 'pard') (heading = 0), (list = false);
      else if (word === 'ansicpg' && n !== undefined) decoder = codepage(n);
      else if (word === 'uc' && n !== undefined) state.uc = n;
      // fromCharCode takes the code modulo 65536, so the negative values RTF writes above 32767 come out right.
      else if (word === 'u' && n !== undefined) emit(String.fromCharCode(n)), (skipChars = state.uc);
      else if (word === 's' && n !== undefined) {
        if (state.styles) state.style = n;
        else if (headings.has(n)) heading = headings.get(n)!;
      } else if (word === 'outlinelevel' && (n ?? 9) < 9) heading = n! + 1;
      else if (word === 'ls' || word === 'ilvl') list = true;
      else if (word === 'bin' && n !== undefined) re.lastIndex += n;
      else if (RTF_CHAR[word!]) emit(RTF_CHAR[word!]!);
    }
  }
  flush();
  chars(src.slice(from));
  flush();
  // Text after the last \par is a paragraph; the formatting left over after it is not.
  if (text.trim()) para();
  return out;
}

const CODEPAGES: Readonly<Record<number, string>> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh', 65001: 'utf-8' };

/** A decoder for a Windows code page, or Windows-1252 when the runtime has none for it. */
function codepage(n: number): TextDecoder {
  try {
    return new TextDecoder(CODEPAGES[n] ?? `windows-${n}`);
  } catch {
    return new TextDecoder('windows-1252');
  }
}

// ---------------------------------------------------------------- PDF

/**
 * A PDF's text as paragraphs: lines are grouped by baseline as pdf-parse does, and a new paragraph starts where the
 * gap to the line above is over 1.6 times the font size, where the size changes, and on each page.
 */
function pdf(buf: Buffer): { paragraphs: Para[]; pages: string[]; warnings: string[] } {
  let doc: PdfDocument;
  const paragraphs: Para[] = [];
  const pages: string[] = [];
  const warnings: string[] = [];
  try {
    doc = PdfDocument.open(buf);
    for (let i = 0; i < doc.pageCount; i++) {
      const items = doc.pageItems(i);
      pages.push(itemsToText(items));
      if (!items.some((t) => t.text.trim())) warnings.push(`page ${i + 1} has no text layer (a scan needs OCR)`);
      let prev: { y: number; size: number } | undefined;
      for (const line of lines(items)) {
        const y = line[0]!.y;
        const size = Math.max(...line.map((t) => t.size));
        const t = itemsToText(line);
        if (!t) continue;
        if (prev && prev.y - y <= size * 1.6 && Math.abs(prev.size - size) < 0.5) paragraphs[paragraphs.length - 1] = { text: `${paragraphs.at(-1)!.text} ${t}` };
        else paragraphs.push({ text: t });
        prev = { y, size };
      }
    }
  } catch (e) {
    throw new Refused(`this PDF cannot be read: ${(e as Error).message}`);
  }
  return { paragraphs, pages, warnings };
}

/** Items in lines, top to bottom: baselines within half a font size are one line (pdf-parse's rule). */
function lines(items: readonly TextItem[]): TextItem[][] {
  const out: TextItem[][] = [];
  for (const it of [...items].sort((a, b) => b.y - a.y)) {
    const line = out.find((l) => Math.abs(l[0]!.y - it.y) <= Math.max(1, it.size * 0.5));
    if (line) line.push(it);
    else out.push([it]);
  }
  return out;
}
