/**
 * Document chunking for retrieval: split a document by its structure first and by tokens second, with overlap,
 * and give every chunk an anchor back to the exact place in the source so an answer can cite it.
 *
 * How it cuts (markdown input, parsed with the markdown block; `format: 'text'` splits plain text on blank lines):
 *  1. A heading of depth `splitDepth` or shallower (default 3) starts a new section; a chunk never spans two
 *     sections unless the earlier one is under `minTokens`, in which case the small section is merged forward.
 *  2. Whole blocks (paragraphs, lists, tables, code blocks) are packed into a chunk until `maxTokens` is reached.
 *  3. A block too big for one chunk is cut at sentence ends (code blocks at line ends), then at words, then at
 *     characters as a last resort, never inside a UTF-16 pair.
 *  4. When a chunk ends because it is full (not because a section ended) the next chunk begins `overlapTokens`
 *     earlier, at a sentence start, so a fact on the seam appears whole in one of them.
 * Every chunk's text is a verbatim slice of the source, so `verifyAnchor` can prove an anchor still points at what
 * it cites, and `locateQuote` finds where a quoted passage lives. The token counter is an argument; the default
 * counts a token per four UTF-8 bytes, an approximation to replace with a real tokenizer for hard limits.
 *
 * Out of scope: embedding, storing, and splitting by meaning. YAML front matter is skipped, not chunked.
 */
import { createHash } from 'node:crypto';
import { headingIds, parse, type Node } from '../markdown/index.ts';

export class ChunkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkError';
  }
}

export type Counter = (text: string) => number;

/** A token per four UTF-8 bytes, rounded up. */
export const defaultCounter: Counter = (t) => Math.ceil(new TextEncoder().encode(t).length / 4);

export interface ChunkOptions {
  /** Most tokens in a chunk's text. */
  readonly maxTokens: number;
  /** Tokens repeated at the start of a chunk that continues a full one. Default 0. */
  readonly overlapTokens?: number;
  /** A section shorter than this is merged into the next one. Default 0. */
  readonly minTokens?: number;
  /** Headings of this depth or shallower start a new section. Default 3. */
  readonly splitDepth?: number;
  readonly format?: 'markdown' | 'text';
  readonly count?: Counter;
  /** Mixed into chunk ids so the same text in two documents has two ids. */
  readonly docId?: string;
  /** Longest document accepted, in characters. Default 5,000,000. */
  readonly maxChars?: number;
  /** Most chunks one document may produce; more is refused rather than returned. Default 100,000. */
  readonly maxChunks?: number;
}

export interface Chunk {
  readonly index: number;
  /** A stable id from the document id, the range and the text. */
  readonly id: string;
  /** Verbatim slice of the source, overlap included. */
  readonly text: string;
  readonly tokens: number;
  /** Source offsets: start inclusive, end exclusive. */
  readonly start: number;
  readonly end: number;
  /** Where this chunk's own text begins; before it, up to `start`, is overlap repeated from the previous chunk. */
  readonly coreStart: number;
  /** 1-based lines of start and of the last character. */
  readonly startLine: number;
  readonly endLine: number;
  /** Headings above the chunk's start, outermost first. */
  readonly headingPath: readonly string[];
  /** The slug of the nearest heading, for a `#fragment` link; undefined before the first heading. */
  readonly headingId: string | undefined;
}

interface Atom {
  readonly start: number;
  readonly end: number;
  readonly headingDepth: number | undefined;
  readonly path: readonly string[];
  readonly headingId: string | undefined;
  /** A whole code block that fits in one piece: an overlap must not begin inside it, or a chunk would open mid-fence. */
  readonly fenced: boolean;
}

// a Western stop needs white space after it; a CJK stop (。！？) ends a sentence with or without white space
const SENTENCE_END = /(?<=[.!?]["'”’)\]]*)\s+(?=\S)|(?<=[。！？]["'”’)\]」』）]*)\s*(?=\S)|\n+/g;

/** Offsets where a new sentence (or line) starts inside text, always beginning with 0. */
function boundaries(text: string, mode: 'prose' | 'code'): number[] {
  const out = [0];
  if (mode === 'code') {
    for (let i = 0; i < text.length; i++) if (text[i] === '\n' && i + 1 < text.length) out.push(i + 1);
    return out;
  }
  for (const m of text.matchAll(SENTENCE_END)) {
    const at = m.index + m[0].length;
    if (at < text.length) out.push(at);
  }
  return out;
}

const cpSafe = (s: string, i: number): number => (i > 0 && i < s.length && /[\uDC00-\uDFFF]/.test(s[i]!) && /[\uD800-\uDBFF]/.test(s[i - 1]!) ? i - 1 : i);

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The start of the user-perceived character (an accented letter, an emoji sequence) that holds offset `at` of `s`,
 * looking back no further than `from`, which must itself be the start of one. Undefined when that character began
 * at `from`, so the caller has no earlier place to cut. Only a window around `at` is segmented.
 */
function graphemeStartBefore(s: string, from: number, at: number): number | undefined {
  let start = from;
  for (const g of graphemes.segment(s.slice(from, Math.min(s.length, at + 16)))) {
    if (from + g.index > at) break;
    start = from + g.index;
  }
  return start > from ? start : undefined;
}

/** Cut a range that is too big for one chunk into pieces that each fit, by sentence, then word, then character. */
function cutBig(src: string, start: number, end: number, max: number, count: Counter, mode: 'prose' | 'code', budget: { left: number }): [number, number][] {
  const out: [number, number][] = [];
  const push = (a: number, b: number) => {
    if (--budget.left < 0) throw new ChunkError('the document would make more chunks than maxChunks allows');
    out.push([a, b]);
  };
  const text = src.slice(start, end);
  const marks = [...boundaries(text, mode), text.length];
  let from = 0;
  const flushTo = (to: number) => {
    const trimmed = text.slice(from, to).replace(/\s+$/, '').length;
    if (trimmed > 0) push(start + from, start + from + trimmed);
    from = to;
  };
  let i = 0;
  while (i < marks.length - 1) {
    // The farthest sentence start from which everything since `from` still fits. Probes double in distance and then
    // bisect, so none looks at much more than one piece of text, however long the paragraph is.
    // white space at the end of a piece is dropped when it is cut off, so it does not count against the budget
    const fitsTo = (k: number) => count(text.slice(from, marks[k]!).replace(/\s+$/, '')) <= max;
    let lo = i;
    let hi = marks.length - 1;
    for (let step = 1; ; step *= 2) {
      const probe = lo + step;
      if (probe >= hi) break;
      if (fitsTo(probe)) lo = probe;
      else {
        hi = probe - 1;
        break;
      }
    }
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fitsTo(mid)) lo = mid;
      else hi = mid - 1;
    }
    if (lo === marks.length - 1) break;
    if (marks[lo]! > from) {
      flushTo(marks[lo]!);
      i = lo;
      continue;
    }
    // a single unit is too big: cut it by words, then characters, never inside a grapheme unless one alone is too big
    const unitEnd = marks[i + 1]!;
    const unit = text.slice(from, unitEnd).replace(/\s+$/, '');
    const safe = (off: number, at: number): number => {
      const c = cpSafe(unit, at);
      if (c <= off || c >= unit.length) return c;
      return graphemeStartBefore(unit, off, c) ?? c;
    };
    let off = 0;
    while (off < unit.length) {
      const room = unit.length - off;
      const fits = (len: number) => count(unit.slice(off, safe(off, off + len))) <= max;
      let lo2 = 1;
      let hi2 = room;
      for (let probe = 2; ; probe *= 2) {
        if (probe >= hi2) break;
        if (fits(probe)) lo2 = probe;
        else {
          hi2 = probe - 1;
          break;
        }
      }
      while (lo2 < hi2) {
        const mid = Math.ceil((lo2 + hi2) / 2);
        if (fits(mid)) lo2 = mid;
        else hi2 = mid - 1;
      }
      let cut = safe(off, off + lo2);
      if (cut <= off) cut = Math.min(unit.length, off + 2);
      if (cut < unit.length) {
        const sp = unit.lastIndexOf(' ', cut - 1);
        if (sp > off + (cut - off) / 2) cut = sp + 1;
      }
      push(start + from + off, start + from + cut);
      off = cut;
    }
    from = unitEnd;
    i++;
  }
  flushTo(text.length);
  return out;
}

function frontMatterEnd(src: string): number {
  const m = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(src);
  return m ? m[0].length : 0;
}

function atomsOf(src: string, o: Required<Pick<ChunkOptions, 'maxTokens' | 'format'>> & { count: Counter; budget: { left: number } }): Atom[] {
  const fm = o.format === 'markdown' ? frontMatterEnd(src) : 0;
  const body = src.slice(fm);
  const lineStart: number[] = [0];
  for (let i = 0; i < body.length; i++) if (body[i] === '\n') lineStart.push(i + 1);
  const atoms: Atom[] = [];
  const split = (start: number, end: number, mode: 'prose' | 'code'): [number, number][] => (o.count(src.slice(start, end)) <= o.maxTokens ? [[start, end]] : cutBig(src, start, end, o.maxTokens, o.count, mode, o.budget));
  if (o.format === 'text') {
    for (const m of body.matchAll(/\S[\s\S]*?(?=\r?\n[ \t]*\r?\n|\s*$)/g)) {
      for (const [s, e] of split(fm + m.index, fm + m.index + m[0].replace(/\s+$/, '').length, 'prose')) atoms.push({ start: s, end: e, headingDepth: undefined, path: [], headingId: undefined, fenced: false });
    }
    return atoms;
  }
  const tree = parse(body, { gfm: true, maxLength: Math.max(body.length, 1) });
  const heads = headingIds(tree);
  const stack: { depth: number; text: string }[] = [];
  let hi = 0;
  const headIdOf = new Map<Node, string>(heads.map((h) => [h, h.id!]));
  let currentId: string | undefined;
  // the parser may hand back a definition (a footnote) after the blocks that follow it in the source; keep source order
  const kids = (tree.children ?? []).filter((n) => n.position).sort((a, b) => a.position!.start.line - b.position!.start.line);
  for (const n of kids) {
    if (!n.position) continue;
    let start = fm + lineStart[n.position.start.line - 1]!;
    let end = fm + (lineStart[n.position.end.line] ?? body.length + 1) - 1;
    if (end > src.length) end = src.length;
    while (end > start && /\s/.test(src[end - 1]!)) end--;
    if (end <= start) continue;
    let depth: number | undefined;
    if (n.type === 'heading') {
      depth = n.depth ?? 1;
      const text = src.slice(start, end).replace(/^#{1,6}(?:[ \t]+|$)/, '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').split('\n')[0]!.trim();
      while (stack.length && stack[stack.length - 1]!.depth >= depth) stack.pop();
      stack.push({ depth, text });
      currentId = headIdOf.get(n) ?? heads[hi]?.id;
      hi++;
    }
    const path = stack.map((s) => s.text);
    const pieces = split(start, end, n.type === 'code' ? 'code' : 'prose');
    for (const [s, e] of pieces) {
      atoms.push({ start: s, end: e, headingDepth: s === start ? depth : undefined, path, headingId: currentId, fenced: n.type === 'code' && pieces.length === 1 });
      start = e;
    }
  }
  return atoms;
}

/** Split a document into chunks. */
export function chunk(source: string, o: ChunkOptions): Chunk[] {
  const max = o.maxTokens;
  if (!Number.isInteger(max) || max < 1) throw new ChunkError('maxTokens must be a whole number from 1');
  const overlap = o.overlapTokens ?? 0;
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= max) throw new ChunkError('overlapTokens must be a whole number from 0 and less than maxTokens');
  const minTokens = o.minTokens ?? 0;
  if (!Number.isInteger(minTokens) || minTokens < 0 || minTokens >= max) throw new ChunkError('minTokens must be a whole number from 0 and less than maxTokens');
  if (source.length > (o.maxChars ?? 5_000_000)) throw new ChunkError(`a document over ${o.maxChars ?? 5_000_000} characters`);
  const count = o.count ?? defaultCounter;
  const splitDepth = o.splitDepth ?? 3;
  const maxChunks = o.maxChunks ?? 100_000;
  if (!Number.isInteger(maxChunks) || maxChunks < 1) throw new ChunkError('maxChunks must be a whole number from 1');
  const atoms = atomsOf(source, { maxTokens: max, format: o.format ?? 'markdown', count, budget: { left: maxChunks } });
  const newlines: number[] = [];
  for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) newlines.push(i);
  /** 1-based line of an offset: one more than the number of newlines before it (binary search). */
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = newlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newlines[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
  const out: Chunk[] = [];
  const emit = (start: number, end: number, coreStart: number, first: Atom) => {
    if (out.length >= maxChunks) throw new ChunkError(`the document would make more than ${maxChunks} chunks`);
    const text = source.slice(start, end);
    const id = createHash('sha256').update(`${o.docId ?? ''}\0${start}\0${end}\0${text}`).digest('hex').slice(0, 16);
    out.push({
      index: out.length,
      id,
      text,
      tokens: count(text),
      start,
      end,
      coreStart,
      startLine: lineAt(start),
      endLine: lineAt(Math.max(start, end - 1)),
      headingPath: first.path,
      headingId: first.headingId,
    });
  };
  const overlapStart = (from: number, to: number): number | undefined => {
    if (overlap === 0) return undefined;
    const cands = new Set<number>();
    for (const b of boundaries(source.slice(from, to), 'prose')) cands.add(from + b);
    // atoms are in source order and do not overlap: find the first one starting after `from`
    let lo = 0;
    let hi = atoms.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (atoms[mid]!.start <= from) lo = mid + 1;
      else hi = mid;
    }
    const fenced: Atom[] = [];
    if (lo > 0 && atoms[lo - 1]!.fenced && atoms[lo - 1]!.end > from) fenced.push(atoms[lo - 1]!);
    for (let k = lo; k < atoms.length && atoms[k]!.start < to; k++) {
      cands.add(atoms[k]!.start);
      if (atoms[k]!.fenced) fenced.push(atoms[k]!);
    }
    const insideFence = (c: number) => fenced.some((a) => c > a.start && c < a.end);
    return [...cands].filter((c) => c > from && !insideFence(c) && count(source.slice(c, to)) <= overlap).sort((a, b) => a - b)[0];
  };
  let i = 0;
  while (i < atoms.length) {
    const first = atoms[i]!;
    let start = first.start;
    let coreStart = first.start;
    const prev = out[out.length - 1];
    const sameSection = prev !== undefined && !(first.headingDepth !== undefined && first.headingDepth <= splitDepth);
    if (sameSection && prev.end <= first.start) {
      let os = overlapStart(prev.coreStart, prev.end);
      while (os !== undefined && count(source.slice(os, first.end)) > max) os = overlapStart(os, prev.end);
      if (os !== undefined) start = os;
    }
    let end = first.end;
    i++;
    while (i < atoms.length) {
      const a = atoms[i]!;
      const startsSection = a.headingDepth !== undefined && a.headingDepth <= splitDepth;
      if (startsSection && count(source.slice(coreStart, end)) >= minTokens) break;
      if (count(source.slice(start, a.end)) > max) break;
      end = a.end;
      i++;
    }
    emit(start, end, coreStart, first);
  }
  return out;
}

export interface Citation {
  readonly docId: string | undefined;
  readonly chunkId: string;
  /** `doc#heading-slug:L12-L30`, a stable reference to put next to an answer. */
  readonly ref: string;
  readonly headingPath: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly startLine: number;
  readonly endLine: number;
  /** The first 120 characters, so a reader can recognise the place. */
  readonly quote: string;
}

export function cite(c: Chunk, docId?: string): Citation {
  return {
    docId,
    chunkId: c.id,
    ref: `${docId ?? ''}${c.headingId ? `#${c.headingId}` : ''}:L${c.startLine}-L${c.endLine}`,
    headingPath: c.headingPath,
    start: c.start,
    end: c.end,
    startLine: c.startLine,
    endLine: c.endLine,
    quote: c.text.replace(/\s+/g, ' ').trim().slice(0, 120),
  };
}

/** True when the chunk's anchor still points at exactly the text it holds; false once the source has changed. */
export function verifyAnchor(source: string, c: Pick<Chunk, 'start' | 'end' | 'text'>): boolean {
  return c.start >= 0 && c.end <= source.length && source.slice(c.start, c.end) === c.text;
}

/** Where a quoted passage sits in the source: exact first, then ignoring differences in white space. */
export function locateQuote(source: string, quote: string): { start: number; end: number; line: number } | undefined {
  const q = quote.trim();
  if (q === '') return undefined;
  const lineOf = (off: number) => source.slice(0, off).split('\n').length;
  const at = source.indexOf(q);
  if (at >= 0) return { start: at, end: at + q.length, line: lineOf(at) };
  const words = q.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (words.length > 2000) return undefined;
  const m = new RegExp(words.join('\\s+')).exec(source);
  return m ? { start: m.index, end: m.index + m[0].length, line: lineOf(m.index) } : undefined;
}

/** The chunk that holds an offset's own text (not just overlap). */
export function chunkAt(chunks: readonly Chunk[], offset: number): Chunk | undefined {
  return chunks.find((c) => offset >= c.coreStart && offset < c.end);
}
