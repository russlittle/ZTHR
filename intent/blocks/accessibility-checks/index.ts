/**
 * Automated accessibility checks on generated markup, so a page that a machine can prove is broken never ships.
 * The markup is read with the html-parse block and checked against rules taken from WCAG 2.2 (A and AA, and AAA
 * contrast on request) and the ARIA in HTML rules: text alternatives for images and input images; accessible names
 * for links, buttons, form controls, frames and landmarks (aria-labelledby, aria-label, native labels, text, alt,
 * value and title, in that order, with hidden content left out); heading order and empty headings; landmarks (one
 * main, labelled duplicates, no nested banners); unique ids and references that point at something; valid roles and
 * aria-* names; no aria-hidden on anything a keyboard can reach; no positive tabindex; the page language and title;
 * captions on video; data tables with header cells; a zoomable viewport; and contrast, computed with the WCAG
 * relative-luminance formula from colours given inline (hex, rgb, hsl and common names), composited over their
 * backgrounds, with the large-text allowance.
 *
 * Each finding carries the rule, its impact (critical, serious, moderate, minor), the WCAG criterion, a plain message
 * saying what to change, and where the element is. `focusOrder` gives the tab sequence a keyboard user would get.
 *
 * Not here: anything that needs rendering (computed styles from stylesheets, overlap, focus visibility, target size),
 * speech or screen-reader behaviour, and colour names beyond the common set (an unknown name is not judged, never
 * guessed). Content that only a person can judge, such as whether alt text is accurate, is outside any machine check.
 */
import { attr, elements, parse, query, serialize, text as textOf } from '../html-parse/index.ts';
import type { Document, Element, Node } from '../html-parse/index.ts';

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';

export interface Finding {
  readonly rule: string;
  readonly impact: Impact;
  readonly wcag: string;
  readonly message: string;
  /** Where: a short path such as main > form > input:nth-child(2). */
  readonly where: string;
  /** The element's opening tag, for the report. */
  readonly html: string;
}

export interface Report {
  readonly findings: readonly Finding[];
  readonly counts: Readonly<Record<Impact, number>>;
  readonly elementsChecked: number;
  /** True when nothing critical or serious was found. */
  readonly ok: boolean;
}

export interface Options {
  /** Judge the markup as a whole page (needs one main, a title and a language). Default false for fragments. */
  readonly fullPage?: boolean;
  /** Contrast level: AA (4.5, large 3) or AAA (7, large 4.5). Default AA. */
  readonly level?: 'AA' | 'AAA';
  /** Colour of text and page with nothing declared. */
  readonly defaultColor?: string;
  readonly defaultBackground?: string;
  /** Rules to skip, by name. */
  readonly skip?: readonly string[];
}

// ---------------------------------------------------------------- colour

export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const NAMED: Readonly<Record<string, string>> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', gray: '#808080', grey: '#808080', silver: '#c0c0c0',
  maroon: '#800000', purple: '#800080', fuchsia: '#ff00ff', magenta: '#ff00ff', lime: '#00ff00', olive: '#808000', navy: '#000080', teal: '#008080', aqua: '#00ffff',
  cyan: '#00ffff', orange: '#ffa500', pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
  dimgray: '#696969', dimgrey: '#696969', darkblue: '#00008b', darkred: '#8b0000', darkgreen: '#006400', transparent: '#00000000',
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** A CSS colour as red, green, blue (0-255) and alpha (0-1); null when it is not one this block knows. */
export function parseColor(input: string): Rgba | null {
  const s = input.trim().toLowerCase();
  if (Object.hasOwn(NAMED, s)) return parseColor(NAMED[s]!);
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    const h = m[1]!;
    if (h.length === 3 || h.length === 4) {
      const [r, g, b, a] = [...h].map((c) => parseInt(c + c, 16));
      return { r: r!, g: g!, b: b!, a: a === undefined ? 1 : a / 255 };
    }
    if (h.length === 6 || h.length === 8) return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    return null;
  }
  m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)(%?)[\s,]+([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(s);
  if (m) {
    if ([m[1], m[3], m[5], m[7]].some((x) => x !== undefined && !Number.isFinite(Number(x)))) return null;
    const ch = (v: string, pct: string) => clamp(pct ? (Number(v) / 100) * 255 : Number(v), 0, 255);
    const a = m[7] === undefined ? 1 : clamp(m[8] ? Number(m[7]) / 100 : Number(m[7]), 0, 1);
    return { r: Math.round(ch(m[1]!, m[2]!)), g: Math.round(ch(m[3]!, m[4]!)), b: Math.round(ch(m[5]!, m[6]!)), a };
  }
  m = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(s);
  if (m) {
    if ([m[1], m[2], m[3], m[4]].some((x) => x !== undefined && !Number.isFinite(Number(x)))) return null;
    const h = (Number(m[1]) % 360) / 360;
    const sat = clamp(Number(m[2]) / 100, 0, 1);
    const l = clamp(Number(m[3]) / 100, 0, 1);
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
    const p = 2 * l - q;
    const f = (t0: number) => {
      const t = t0 < 0 ? t0 + 1 : t0 > 1 ? t0 - 1 : t0;
      return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    };
    const a = m[4] === undefined ? 1 : clamp(m[5] ? Number(m[4]) / 100 : Number(m[4]), 0, 1);
    return { r: Math.round(f(h + 1 / 3) * 255), g: Math.round(f(h) * 255), b: Math.round(f(h - 1 / 3) * 255), a };
  }
  return null;
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(c: { r: number; g: number; b: number }): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

/** The WCAG contrast ratio, 1 to 21, of two opaque colours. */
export function contrastRatio(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `top` laid over the opaque `under`. */
export function composite(top: Rgba, under: Rgba): Rgba {
  const a = top.a;
  return { r: Math.round(top.r * a + under.r * (1 - a)), g: Math.round(top.g * a + under.g * (1 - a)), b: Math.round(top.b * a + under.b * (1 - a)), a: 1 };
}

// ---------------------------------------------------------------- markup helpers

function styleOf(el: Element): Map<string, string> {
  const out = new Map<string, string>();
  const raw = attr(el, 'style');
  if (!raw || raw.length > 4000) return out;
  let depth = 0;
  let cur = '';
  const parts: string[] = [];
  for (const ch of raw) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ';' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i > 0) out.set(p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).replace(/!important/i, '').trim());
  }
  return out;
}

/** An ARIA true/false attribute that is set to true (the token is read without regard to case or surrounding space). */
const ariaTrue = (el: Element, name: string): boolean => (attr(el, name) ?? '').trim().toLowerCase() === 'true';

/** Hidden from everyone, not only from assistive technology: nothing can reach it. */
function isGone(el: Element): boolean {
  for (let n: Element | Document | null = el; n && n.type === 'element'; n = n.parent) {
    if (attr(n, 'hidden') !== undefined || attr(n, 'inert') !== undefined) return true;
    const st = styleOf(n);
    if (st.get('display') === 'none' || st.get('visibility') === 'hidden') return true;
  }
  return false;
}

const byId = (doc: Document, id: string): Element | undefined => elements(doc).find((e) => attr(e, 'id') === id);
const root = (el: Element): Document => {
  let n: Element | Document = el;
  while (n.type === 'element' && n.parent) n = n.parent;
  return n as Document;
};

function contentName(el: Element, seen: Set<Element>): string {
  let s = '';
  const visit = (n: Node) => {
    if (n.type === 'text') s += n.value;
    else if (n.type === 'element') {
      if (isHiddenHere(n)) return;
      const own = attr(n, 'aria-label')?.trim();
      if (n.tag === 'img') s += ` ${own || attr(n, 'alt') || ''} `;
      else if (own) s += ` ${own} `;
      else if (n.tag === 'svg') {
        const t = n.children.find((c): c is Element => c.type === 'element' && c.tag === 'title');
        s += t ? ` ${textOf(t)} ` : '';
      } else for (const c of n.children) visit(c);
    }
  };
  const isHiddenHere = (n: Element) => attr(n, 'hidden') !== undefined || ariaTrue(n, 'aria-hidden') || styleOf(n).get('display') === 'none';
  seen.add(el);
  for (const c of el.children) visit(c);
  return s.replace(/\s+/g, ' ').trim();
}

const ROLE_NAME_FROM_CONTENT = new Set(['button', 'link', 'heading', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'switch', 'cell', 'columnheader', 'rowheader', 'treeitem']);

/** The accessible name of an element, by a simplified accessible-name algorithm. Empty when it has none. */
export function accessibleName(el: Element, doc: Document = root(el)): string {
  const lb = attr(el, 'aria-labelledby');
  if (lb) {
    const t = lb.split(/\s+/).map((id) => byId(doc, id)).filter((e): e is Element => !!e).map((e) => (attr(e, 'aria-label') ?? '').trim() || (e.tag === 'img' ? (attr(e, 'alt') ?? '').trim() : '') || contentName(e, new Set())).join(' ').trim();
    if (t) return t;
  }
  const al = attr(el, 'aria-label')?.trim();
  if (al) return al;
  const type = (attr(el, 'type') ?? 'text').toLowerCase();
  if (el.tag === 'img') return (attr(el, 'alt') ?? '').trim() || (attr(el, 'title') ?? '').trim();
  if (el.tag === 'input' && type === 'image') return (attr(el, 'alt') ?? attr(el, 'value') ?? '').trim() || (attr(el, 'title') ?? '').trim();
  if (el.tag === 'input' && (type === 'submit' || type === 'reset' || type === 'button')) {
    const value = attr(el, 'value');
    return (value !== undefined ? value.trim() : type === 'submit' ? 'Submit' : type === 'reset' ? 'Reset' : '') || (attr(el, 'title') ?? '').trim();
  }
  if (el.tag === 'input' || el.tag === 'select' || el.tag === 'textarea' || el.tag === 'meter' || el.tag === 'progress') {
    const id = attr(el, 'id');
    const labels: Element[] = [];
    if (id) labels.push(...query(doc, 'label').filter((l) => attr(l, 'for') === id));
    for (let p = el.parent; p && p.type === 'element'; p = p.parent) if (p.tag === 'label') labels.push(p);
    const t = labels.map((l) => contentName(l, new Set())).join(' ').trim();
    return t || (attr(el, 'title') ?? '').trim();
  }
  if (el.tag === 'table') {
    const cap = el.children.find((c): c is Element => c.type === 'element' && c.tag === 'caption');
    if (cap) return contentName(cap, new Set());
  }
  if (el.tag === 'svg') {
    const t = el.children.find((c): c is Element => c.type === 'element' && c.tag === 'title');
    if (t) return textOf(t).trim();
  }
  const role = attr(el, 'role') ?? '';
  if (['a', 'button', 'summary', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'option', 'label', 'legend', 'caption'].includes(el.tag) || ROLE_NAME_FROM_CONTENT.has(role)) {
    const c = contentName(el, new Set());
    if (c) return c;
  }
  return (attr(el, 'title') ?? '').trim();
}

/** Digital Publishing roles (DPUB-ARIA 1.1) and the graphics roles (Graphics-ARIA): valid in HTML. */
const DPUB_ROLES = ['abstract', 'acknowledgments', 'afterword', 'appendix', 'backlink', 'biblioentry', 'bibliography', 'biblioref', 'chapter', 'colophon', 'conclusion', 'cover', 'credit', 'credits', 'dedication', 'endnote', 'endnotes', 'epigraph', 'epilogue', 'errata', 'example', 'footnote', 'foreword', 'glossary', 'glossref', 'index', 'introduction', 'noteref', 'notice', 'pagebreak', 'pagelist', 'part', 'preface', 'prologue', 'pullquote', 'qna', 'subtitle', 'tip', 'toc'].map((r) => `doc-${r}`);
const ARIA_ROLES = new Set(['alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox', 'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory', 'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img', 'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'mark', 'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note', 'option', 'paragraph', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem', 'comment', 'suggestion', 'graphics-document', 'graphics-object', 'graphics-symbol', ...DPUB_ROLES]);
const ARIA_ATTRS = new Set(['activedescendant', 'atomic', 'autocomplete', 'braillelabel', 'brailleroledescription', 'busy', 'checked', 'colcount', 'colindex', 'colindextext', 'colspan', 'controls', 'current', 'describedby', 'description', 'details', 'disabled', 'dropeffect', 'errormessage', 'expanded', 'flowto', 'grabbed', 'haspopup', 'hidden', 'invalid', 'keyshortcuts', 'label', 'labelledby', 'level', 'live', 'modal', 'multiline', 'multiselectable', 'orientation', 'owns', 'placeholder', 'posinset', 'pressed', 'readonly', 'relevant', 'required', 'roledescription', 'rowcount', 'rowindex', 'rowindextext', 'rowspan', 'selected', 'setsize', 'sort', 'valuemax', 'valuemin', 'valuenow', 'valuetext']);

/** A control inside a disabled fieldset is disabled too, unless it sits in that fieldset's first legend. */
function inDisabledFieldset(el: Element): boolean {
  for (let child: Element = el, p = el.parent; p && p.type === 'element'; child = p, p = p.parent) {
    if (p.tag !== 'fieldset' || attr(p, 'disabled') === undefined) continue;
    const legend = p.children.find((c): c is Element => c.type === 'element' && c.tag === 'legend');
    if (legend !== child) return true;
  }
  return false;
}

const tabIndexOf = (el: Element): number | undefined => {
  const ti = attr(el, 'tabindex');
  return ti !== undefined && /^\s*[+-]?\d+/.test(ti) ? Number.parseInt(ti, 10) : undefined;
};

/** States and properties a role cannot work without (ARIA 1.2), for elements that have no native equivalent. */
const REQUIRED_ARIA: Readonly<Record<string, readonly string[]>> = {
  checkbox: ['aria-checked'], radio: ['aria-checked'], switch: ['aria-checked'], menuitemcheckbox: ['aria-checked'], menuitemradio: ['aria-checked'],
  slider: ['aria-valuenow'], scrollbar: ['aria-valuenow', 'aria-controls'], heading: ['aria-level'], combobox: ['aria-expanded'],
};
/** An element whose own tag already gives the role its state: input, select, textarea, h1 to h6. */
const NATIVE_ROLE = (el: Element, role: string): boolean => ['input', 'select', 'textarea'].includes(el.tag) || (role === 'heading' && /^h[1-6]$/.test(el.tag));

const TOKENS: Readonly<Record<string, readonly string[]>> = {
  atomic: ['true', 'false'], busy: ['true', 'false'], disabled: ['true', 'false'], hidden: ['true', 'false', 'undefined'], modal: ['true', 'false'], multiline: ['true', 'false'], multiselectable: ['true', 'false'], readonly: ['true', 'false'], required: ['true', 'false'],
  expanded: ['true', 'false', 'undefined'], selected: ['true', 'false', 'undefined'], grabbed: ['true', 'false', 'undefined'], checked: ['true', 'false', 'mixed', 'undefined'], pressed: ['true', 'false', 'mixed', 'undefined'],
  invalid: ['true', 'false', 'grammar', 'spelling'], current: ['true', 'false', 'page', 'step', 'location', 'date', 'time'], live: ['off', 'polite', 'assertive'], orientation: ['horizontal', 'vertical', 'undefined'],
  autocomplete: ['inline', 'list', 'both', 'none'], haspopup: ['true', 'false', 'menu', 'listbox', 'tree', 'grid', 'dialog'], sort: ['ascending', 'descending', 'none', 'other'],
};
/** Why a value is not allowed for an aria-* attribute; undefined when it is fine or not judged. An empty value counts as unset. */
function badAriaValue(name: string, value: string): string | undefined {
  if (!name.startsWith('aria-')) return undefined;
  const key = name.slice(5);
  const v = value.trim().toLowerCase();
  if (v === '') return undefined;
  const tokens = Object.hasOwn(TOKENS, key) ? TOKENS[key] : undefined;
  if (tokens) return tokens.includes(v) ? undefined : `use ${tokens.filter((t) => t !== 'undefined').join(', ')}`;
  if (['valuenow', 'valuemin', 'valuemax'].includes(key)) return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/.test(v) ? undefined : 'use a number';
  if (key === 'level' || key === 'posinset') return /^\d+$/.test(v) && Number(v) >= 1 ? undefined : 'use a whole number of 1 or more';
  return undefined;
}

function focusable(el: Element): boolean {
  if (['button', 'input', 'select', 'textarea'].includes(el.tag) && (attr(el, 'disabled') !== undefined || inDisabledFieldset(el))) return false;
  if (el.tag === 'input' && (attr(el, 'type') ?? '').toLowerCase() === 'hidden') return false;
  if (tabIndexOf(el) !== undefined) return true;
  if (el.tag === 'a' || el.tag === 'area') return attr(el, 'href') !== undefined;
  if (el.tag === 'input' || el.tag === 'button' || el.tag === 'select' || el.tag === 'textarea' || el.tag === 'summary' || el.tag === 'iframe') return true;
  if (['audio', 'video'].includes(el.tag)) return attr(el, 'controls') !== undefined;
  return attr(el, 'contenteditable') !== undefined && attr(el, 'contenteditable')!.trim().toLowerCase() !== 'false';
}

/** The elements a keyboard user reaches with Tab, in order: positive tabindex first (lowest first), then the rest in document order. */
export function focusOrder(doc: Document): Element[] {
  const all = elements(doc).filter((e) => focusable(e) && !isGone(e) && !((tabIndexOf(e) ?? 0) < 0));
  const idx = (e: Element) => tabIndexOf(e) ?? 0;
  const pos = all.filter((e) => idx(e) > 0).sort((a, b) => idx(a) - idx(b)); // the sort is stable, so equal tabindex keeps document order
  return [...pos, ...all.filter((e) => idx(e) <= 0)];
}

function where(el: Element): string {
  const parts: string[] = [];
  for (let n: Element | Document | null = el; n && n.type === 'element' && parts.length < 6; n = n.parent) {
    const id = attr(n, 'id');
    if (id && /^[\w-]+$/.test(id)) {
      parts.unshift(`${n.tag}#${id}`);
      break;
    }
    const sibs = (n.parent?.children ?? []).filter((c): c is Element => c.type === 'element' && c.tag === n!.tag);
    parts.unshift(sibs.length > 1 ? `${n.tag}:nth-of-type(${sibs.indexOf(n) + 1})` : n.tag);
  }
  return parts.join(' > ');
}

function openTag(el: Element): string {
  const full = serialize({ ...el, children: [] } as Element);
  const tag = full.slice(0, full.indexOf('>') + 1);
  return tag.length > 160 ? tag.slice(0, 157) + '...' : tag;
}

// ---------------------------------------------------------------- rules

type Report1 = (el: Element, rule: string, impact: Impact, wcag: string, message: string) => void;

const IMPACT_ORDER: Impact[] = ['critical', 'serious', 'moderate', 'minor'];
const VAGUE_LINK = /^(click here|here|read more|more|link|this|learn more|details|continue)$/i;
const FILE_ALT = /^\S*\.(?:jpe?g|png|gif|webp|svg|avif|apng|bmp|tiff?|ico|heic)$|^(?:image|photo|picture|graphic|img)$/i;
const LANG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;

/** Checks markup and returns every finding. */
export function check(html: string, o: Options = {}): Report {
  const doc = parse(html);
  const skip = new Set(o.skip ?? []);
  const findings: Finding[] = [];
  const add: Report1 = (el, rule, impact, wcag, message) => {
    if (!skip.has(rule)) findings.push({ rule, impact, wcag, message, where: where(el), html: openTag(el) });
  };
  const all = elements(doc);
  const role = (e: Element) => (attr(e, 'role') ?? '').trim().toLowerCase().split(/\s+/)[0] ?? '';

  // Text alternatives
  for (const el of all) {
    if (el.tag === 'img' && !isGone(el)) {
      const alt = attr(el, 'alt');
      const r = role(el);
      if (alt === undefined && r !== 'presentation' && r !== 'none' && !accessibleName(el, doc)) add(el, 'image-alt', 'critical', '1.1.1', 'Give the image an alt attribute describing it, or alt="" if it is decorative.');
      else if (alt !== undefined && alt.trim() !== '' && FILE_ALT.test(alt.trim())) add(el, 'image-alt-filename', 'moderate', '1.1.1', `The alt text "${alt.trim()}" reads like a file name; say what the image shows.`);
      else if (alt === '' && (attr(el, 'aria-label') || attr(el, 'aria-labelledby'))) add(el, 'image-alt-conflict', 'minor', '1.1.1', 'An empty alt marks the image as decorative, but it also has a label.');
    }
    if (el.tag === 'input' && (attr(el, 'type') ?? '').toLowerCase() === 'image' && !accessibleName(el, doc)) add(el, 'input-image-alt', 'critical', '1.1.1', 'Give the image button an alt attribute naming what it does.');
    if (el.tag === 'svg' && role(el) === 'img' && !accessibleName(el, doc)) add(el, 'svg-img-alt', 'serious', '1.1.1', 'An svg with role="img" needs a title or aria-label.');
    else if (el.tag !== 'svg' && el.tag !== 'img' && role(el) === 'img' && !isGone(el) && !accessibleName(el, doc)) add(el, 'role-img-alt', 'serious', '1.1.1', `An element with role="img" needs an aria-label or aria-labelledby.`);
    if (el.tag === 'area' && attr(el, 'href') !== undefined && !(attr(el, 'alt') ?? '').trim()) add(el, 'area-alt', 'critical', '1.1.1', 'Give the image map area an alt attribute.');
  }

  // Names
  for (const el of all) {
    if (isGone(el)) continue;
    if (el.tag === 'a' && attr(el, 'href') !== undefined) {
      const n = accessibleName(el, doc);
      if (!n) add(el, 'link-name', 'serious', '2.4.4', 'This link has no text, image alt or label; say where it goes.');
      else if (VAGUE_LINK.test(n)) add(el, 'link-purpose', 'minor', '2.4.4', `The link text "${n}" does not say where it goes.`);
    }
    const inputType = (attr(el, 'type') ?? 'text').toLowerCase();
    if ((el.tag === 'button' || role(el) === 'button' || (el.tag === 'input' && ['submit', 'reset', 'button'].includes(inputType))) && !accessibleName(el, doc)) add(el, 'button-name', 'critical', '4.1.2', 'This button has no text or label; say what it does.');
    if (el.tag === 'iframe' && !accessibleName(el, doc)) add(el, 'frame-title', 'serious', '4.1.2', 'Give the iframe a title.');
    if (el.tag === 'select' || el.tag === 'textarea' || (el.tag === 'input' && !['hidden', 'submit', 'reset', 'button', 'image'].includes(inputType))) {
      if (!accessibleName(el, doc)) add(el, 'label', 'critical', '1.3.1', attr(el, 'placeholder') ? 'A placeholder disappears when typing and is not a label; add a visible label.' : 'This form field has no label; connect a label with for/id, wrap it, or add aria-label.');
    }
    if (role(el) && ['checkbox', 'radio', 'switch', 'textbox', 'combobox', 'slider', 'spinbutton', 'searchbox', 'tab', 'menuitem', 'link', 'option', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'progressbar', 'meter', 'scrollbar', 'listbox', 'tree', 'grid', 'treegrid', 'dialog', 'alertdialog'].includes(role(el)) && !['input', 'select', 'textarea', 'button', 'a'].includes(el.tag) && !accessibleName(el, doc))
      add(el, 'aria-name', 'serious', '4.1.2', `An element with role="${role(el)}" needs an accessible name.`);
  }

  // References and ids
  const ids = new Map<string, Element[]>();
  for (const el of all) {
    const id = attr(el, 'id');
    if (id) ids.set(id, [...(ids.get(id) ?? []), el]);
  }
  for (const [id, list] of ids) for (const el of list.slice(1)) add(el, 'duplicate-id', 'moderate', '4.1.1', `The id "${id}" is used more than once; ids must be unique.`);
  for (const el of all) {
    for (const a of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant']) {
      const v = attr(el, a);
      if (v === undefined) continue;
      const missing = v.split(/\s+/).filter((id) => id && !ids.has(id));
      if (missing.length) add(el, 'aria-reference', 'serious', '1.3.1', `${a} points at ${missing.map((m) => `"${m}"`).join(', ')}, which ${missing.length > 1 ? 'do' : 'does'} not exist.`);
    }
    if (el.tag === 'label' && attr(el, 'for') && !ids.has(attr(el, 'for')!)) add(el, 'label-for', 'serious', '1.3.1', `The label's for="${attr(el, 'for')}" matches no element.`);
  }

  // ARIA validity
  for (const el of all) {
    for (const a of el.attrs) {
      if (a.name.startsWith('aria-') && !ARIA_ATTRS.has(a.name.slice(5))) add(el, 'aria-attr', 'serious', '4.1.2', `${a.name} is not an ARIA attribute.`);
    }
    const r = attr(el, 'role');
    if (r !== undefined) {
      const first = r.trim().toLowerCase().split(/\s+/);
      if (!first.some((x) => ARIA_ROLES.has(x))) add(el, 'aria-role', 'serious', '4.1.2', `role="${r}" is not a valid role.`);
    }
    if (ariaTrue(el, 'aria-hidden') && !isGone(el) && [el, ...elements(el)].some((d) => focusable(d) && !isGone(d) && (tabIndexOf(d) ?? 0) >= 0))
      add(el, 'aria-hidden-focus', 'serious', '4.1.2', 'aria-hidden hides this from screen readers but a keyboard can still reach something inside; remove it or add tabindex="-1".');
    const needed = Object.hasOwn(REQUIRED_ARIA, role(el)) ? REQUIRED_ARIA[role(el)] : undefined;
    if (needed && !isGone(el) && !NATIVE_ROLE(el, role(el))) {
      const missing = needed.filter((n) => attr(el, n) === undefined);
      if (missing.length) add(el, 'aria-required-attr', 'critical', '4.1.2', `role="${role(el)}" needs ${missing.join(' and ')}.`);
    }
    for (const a of el.attrs) {
      const bad = badAriaValue(a.name, a.value);
      if (bad) add(el, 'aria-attr-value', 'serious', '4.1.2', `${a.name}="${a.value}" is not valid: ${bad}.`);
    }
    if (['presentation', 'none'].includes(role(el)) && focusable(el)) add(el, 'presentation-focusable', 'serious', '4.1.2', 'A focusable element cannot be presentational; remove the role.');
    const ti = tabIndexOf(el);
    if (ti !== undefined && ti > 0) add(el, 'tabindex-positive', 'serious', '2.4.3', 'A tabindex above 0 changes the tab order away from the reading order; use 0 or -1.');
    if (el.tag === 'a' && query(el, 'a, button, input, select, textarea').length) add(el, 'nested-interactive', 'serious', '4.1.2', 'Interactive controls must not be nested inside a link.');
    if (el.tag === 'button' && query(el, 'a[href], button, input, select, textarea').length) add(el, 'nested-interactive', 'serious', '4.1.2', 'Interactive controls must not be nested inside a button.');
  }
  const autofocus = all.filter((e) => attr(e, 'autofocus') !== undefined);
  for (const el of autofocus.slice(1)) add(el, 'autofocus-many', 'minor', '3.2.1', 'Only one element should take focus on load.');

  // Headings
  let prev = 0;
  const h1s = all.filter((e) => e.tag === 'h1');
  for (const el of all) {
    const m = /^h([1-6])$/.exec(el.tag);
    const lvl = m ? Number(m[1]) : role(el) === 'heading' ? Number(attr(el, 'aria-level') ?? 2) : 0;
    if (!lvl || isGone(el)) continue;
    if (!accessibleName(el, doc)) add(el, 'empty-heading', 'serious', '2.4.6', 'This heading is empty; give it text or remove it.');
    if (prev && lvl > prev + 1) add(el, 'heading-order', 'moderate', '1.3.1', `The heading level jumps from h${prev} to h${lvl}; do not skip levels.`);
    prev = lvl;
  }
  for (const el of h1s.slice(1)) add(el, 'multiple-h1', 'minor', '1.3.1', 'There is more than one h1; a page has one main heading.');

  // Landmarks
  const banner = (e: Element) => e.tag === 'header' ? !isInside(e, ['article', 'aside', 'main', 'nav', 'section']) : role(e) === 'banner';
  const mains = all.filter((e) => e.tag === 'main' || role(e) === 'main');
  const navs = all.filter((e) => e.tag === 'nav' || role(e) === 'navigation');
  const labelOf = (e: Element) => (attr(e, 'aria-label') || attr(e, 'aria-labelledby') ? accessibleName(e, doc) : '').toLowerCase();
  if (navs.length > 1) {
    for (const n of navs) {
      const name = labelOf(n);
      if (!name) add(n, 'landmark-unique', 'moderate', '1.3.1', 'There is more than one navigation landmark; give each its own aria-label.');
      else if (navs.filter((x) => labelOf(x) === name).length > 1) add(n, 'landmark-unique', 'moderate', '1.3.1', `Two navigation landmarks are both called "${name}"; give each its own aria-label.`);
    }
  }
  for (const m of mains.slice(1)) add(m, 'landmark-one-main', 'moderate', '1.3.1', 'A page has one main landmark.');
  if (o.fullPage && mains.length === 0 && !skip.has('landmark-one-main')) findings.push({ rule: 'landmark-one-main', impact: 'moderate', wcag: '1.3.1', message: 'The page has no main landmark.', where: '(page)', html: '' });
  const banners = all.filter(banner);
  for (const b of banners.slice(1)) add(b, 'landmark-banner', 'moderate', '1.3.1', 'There is more than one top-level banner (header).');
  const forms = all.filter((e) => e.tag === 'form' && role(e) === '');
  if (forms.length > 1) {
    for (const f of forms) {
      const name = labelOf(f);
      if (!name) add(f, 'landmark-unique', 'moderate', '1.3.1', 'There is more than one form; give each an aria-label.');
      else if (forms.filter((x) => labelOf(x) === name).length > 1) add(f, 'landmark-unique', 'moderate', '1.3.1', `Two forms are both called "${name}"; give each an aria-label.`);
    }
  }

  // Page
  const htmlEl = all.find((e) => e.tag === 'html');
  if (htmlEl || o.fullPage) {
    const lang = htmlEl ? attr(htmlEl, 'lang') ?? attr(htmlEl, 'xml:lang') : undefined;
    if (lang === undefined || lang.trim() === '') {
      if (!skip.has('html-lang')) findings.push({ rule: 'html-lang', impact: 'serious', wcag: '3.1.1', message: 'The html element needs a lang attribute.', where: 'html', html: htmlEl ? openTag(htmlEl) : '' });
    } else if (!LANG.test(lang.trim())) add(htmlEl!, 'html-lang-valid', 'serious', '3.1.1', `lang="${lang}" is not a language tag.`);
    const title = query(doc, 'title').find((t) => !isInside(t, ['svg']));
    if ((!title || !textOf(title).trim()) && !skip.has('document-title')) findings.push({ rule: 'document-title', impact: 'serious', wcag: '2.4.2', message: 'The page needs a non-empty title.', where: 'head', html: '' });
  }
  for (const m of query(doc, 'meta')) {
    const name = (attr(m, 'name') ?? '').toLowerCase();
    const content = (attr(m, 'content') ?? '').toLowerCase();
    if (name === 'viewport') {
      const scale = /(?:^|[,;\s])maximum-scale\s*=\s*([\d.]+)/.exec(content);
      if (/user-scalable\s*=\s*(no|0)/.test(content) || (scale && Number(scale[1]) < 2)) add(m, 'viewport-zoom', 'critical', '1.4.4', 'The viewport stops people zooming; remove user-scalable=no and keep maximum-scale at 2 or more.');
    }
    if ((attr(m, 'http-equiv') ?? '').toLowerCase() === 'refresh' && Number(/^\s*\+?(\d+)/.exec(content)?.[1] ?? 0) > 0) add(m, 'meta-refresh', 'critical', '2.2.1', 'A timed refresh or redirect takes control from the reader.');
  }

  // Media and tables
  for (const v of all.filter((e) => e.tag === 'video')) if (!query(v, 'track').some((t) => ['captions', 'subtitles'].includes((attr(t, 'kind') ?? '').toLowerCase())) && (attr(v, 'muted') === undefined || attr(v, 'controls') !== undefined)) add(v, 'video-captions', 'critical', '1.2.2', 'Add a captions track to this video.');
  for (const a of all.filter((e) => e.tag === 'audio' || e.tag === 'video')) if (attr(a, 'autoplay') !== undefined && attr(a, 'muted') === undefined && attr(a, 'controls') === undefined) add(a, 'media-autoplay', 'serious', '1.4.2', 'Media that plays by itself for more than three seconds needs a way to pause it.');
  for (const t of all.filter((e) => e.tag === 'table' && !['presentation', 'none'].includes(role(e)))) {
    const cells = query(t, 'td').length;
    if (cells && !query(t, 'th').length) add(t, 'table-headers', 'serious', '1.3.1', 'A data table needs header cells (th); use role="presentation" if it is only layout.');
    for (const th of query(t, 'th')) if (!accessibleName(th, doc) && !query(th, 'input, select, textarea, button, svg, canvas').length) add(th, 'empty-th', 'moderate', '1.3.1', 'This header cell is empty.');
  }
  for (const l of all.filter((e) => e.tag === 'ul' || e.tag === 'ol')) if (l.children.some((c) => c.type === 'element' && !['li', 'script', 'template'].includes(c.tag))) add(l, 'list-children', 'minor', '1.3.1', 'A list may contain only li elements directly.');
  for (const li of all.filter((e) => e.tag === 'li')) if (li.parent?.type === 'element' && !['ul', 'ol', 'menu'].includes(li.parent.tag) && role(li.parent) !== 'list') add(li, 'li-parent', 'minor', '1.3.1', 'A list item belongs inside a ul or ol.');

  // Contrast
  const level = o.level ?? 'AA';
  const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const defFg = parseColor(o.defaultColor ?? '#000000') ?? { r: 0, g: 0, b: 0, a: 1 };
  const defBg = composite(parseColor(o.defaultBackground ?? '#ffffff') ?? white, white);
  const judgeDefaults = o.defaultColor !== undefined || o.defaultBackground !== undefined;
  for (const el of all) {
    // text that is only hidden from assistive technology is still seen, so aria-hidden does not exempt it; a disabled control is exempt (WCAG 1.4.3)
    if (isGone(el) || !el.children.some((c) => c.type === 'text' && c.value.trim() !== '') || isInactive(el)) continue;
    if (['script', 'style', 'title'].includes(el.tag)) continue;
    const verdict = textContrast(el, defFg, defBg, judgeDefaults);
    if (!verdict) continue;
    const need = verdict.large ? (level === 'AAA' ? 4.5 : 3) : level === 'AAA' ? 7 : 4.5;
    // a ratio that fails must not print as the threshold it missed (4.499 is not "4.50")
    let shown = verdict.ratio.toFixed(2);
    if (verdict.ratio + 1e-9 < need && Number(shown) >= need) shown = (Math.floor(verdict.ratio * 1000) / 1000).toFixed(3);
    if (verdict.ratio + 1e-9 < need) add(el, 'color-contrast', level === 'AAA' ? 'moderate' : 'serious', level === 'AAA' ? '1.4.6' : '1.4.3', `The contrast ratio is ${shown}:1; ${need}:1 is needed for ${verdict.large ? 'large ' : ''}text.`);
  }

  const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for (const f of findings) counts[f.impact]++;
  findings.sort((a, b) => IMPACT_ORDER.indexOf(a.impact) - IMPACT_ORDER.indexOf(b.impact));
  return { findings, counts, elementsChecked: all.length, ok: counts.critical + counts.serious === 0 };
}

function isInside(e: Element, tags: string[]): boolean {
  for (let p = e.parent; p && p.type === 'element'; p = p.parent) if (tags.includes(p.tag)) return true;
  return false;
}

/** Default font size as a multiple of the parent's, for the elements the browser makes bigger or smaller. */
const DEFAULT_SCALE: Readonly<Record<string, number>> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67, small: 0.8333, big: 1.2 };
const SIZE_WORDS: Readonly<Record<string, number>> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };

/** A font-size value in px given the parent's size; undefined when it cannot be worked out from the markup (calc, var, vw ...). */
function fontSizePx(value: string, parent: number): number | undefined {
  const v = value.trim().toLowerCase();
  if (Object.hasOwn(SIZE_WORDS, v)) return SIZE_WORDS[v];
  if (v === 'larger') return parent * 1.2;
  if (v === 'smaller') return parent / 1.2;
  const m = /^([\d.]+)(px|pt|em|rem|%)$/.exec(v);
  if (!m || !Number.isFinite(Number(m[1]))) return undefined;
  const n = Number(m[1]);
  return m[2] === 'px' ? n : m[2] === 'pt' ? (n * 4) / 3 : m[2] === 'rem' ? n * 16 : m[2] === 'em' ? n * parent : (n / 100) * parent;
}

/** A disabled control, or one inside a disabled fieldset or marked aria-disabled, is exempt from the contrast rules. */
function isInactive(el: Element): boolean {
  for (let n: Element | Document | null = el; n && n.type === 'element'; n = n.parent) {
    if (ariaTrue(n, 'aria-disabled')) return true;
    if (['button', 'input', 'select', 'textarea', 'fieldset'].includes(n.tag) && attr(n, 'disabled') !== undefined) return true;
  }
  return false;
}

/** The contrast of the text in one element from inline colours; null when it cannot be judged. */
function textContrast(el: Element, defFg: Rgba, defBg: Rgba, judgeDefaults = false): { ratio: number; large: boolean } | null {
  let fg: Rgba | undefined;
  let weightKnown = false;
  let bold = false;
  let anyColor = false;
  let opaque = false;
  let opacity = 1;
  const layers: Rgba[] = [];
  const chain: Element[] = [];
  for (let n: Element | Document | null = el; n && n.type === 'element'; n = n.parent) chain.push(n);
  for (const n of chain) {
    const st = styleOf(n);
    const color = st.get('color')?.trim().toLowerCase();
    if (fg === undefined && color !== undefined && color !== 'inherit' && color !== 'unset') {
      const parsed = parseColor(color);
      if (!parsed) return null;
      fg = parsed;
      anyColor = true;
    }
    // everything above an opaque background is behind it, but its colour, size and weight still reach the text
    if (!opaque) {
      const bgImage = st.get('background-image') ?? (/gradient|url\(/i.test(st.get('background') ?? '') ? 'x' : undefined);
      if (bgImage && bgImage !== 'none') return null;
      const bgv = st.get('background-color') ?? (st.has('background') ? st.get('background')!.split(/\s+(?![^(]*\))/)[0] : undefined);
      if (bgv !== undefined) {
        const c = parseColor(bgv);
        if (!c) return null;
        anyColor = true;
        layers.push(c);
        if (c.a >= 1) opaque = true;
      }
    }
    const op = st.get('opacity');
    if (op !== undefined) {
      const o = op.endsWith('%') ? Number(op.slice(0, -1)) / 100 : Number(op);
      if (!Number.isFinite(o)) return null;
      opacity *= clamp(o, 0, 1);
    }
    if (!weightKnown) {
      const fw = st.get('font-weight')?.trim().toLowerCase();
      if (fw !== undefined && fw !== 'inherit') {
        weightKnown = true;
        bold = fw === 'bold' || fw === 'bolder' || Number(fw) >= 700;
      } else if (/^(?:b|strong|th|h[1-6])$/.test(n.tag)) {
        weightKnown = true;
        bold = true;
      }
    }
  }
  if (!anyColor && !judgeDefaults) return null;
  let px = 16;
  for (let i = chain.length - 1; i >= 0; i--) {
    const n = chain[i]!;
    const fs = styleOf(n).get('font-size');
    if (fs !== undefined && fs.trim().toLowerCase() !== 'inherit') {
      const v = fontSizePx(fs, px);
      if (v === undefined) return null;
      px = v;
    } else if (Object.hasOwn(DEFAULT_SCALE, n.tag)) px *= DEFAULT_SCALE[n.tag]!;
  }
  let bg = defBg;
  for (let i = layers.length - 1; i >= 0; i--) bg = composite(layers[i]!, bg);
  let top = composite(fg ?? defFg, bg);
  if (opacity < 1) {
    // the text and what is behind it are both faded toward the page
    top = composite({ ...top, a: opacity }, defBg);
    bg = composite({ ...bg, a: opacity }, defBg);
  }
  // 18 point, or 14 point and bold (the small tolerance is for 14 pt being 18.667 px)
  const pt = px * 0.75;
  return { ratio: contrastRatio(top, bg), large: pt >= 18 - 1e-9 || (bold && pt >= 14 - 1e-9) };
}

/** One line per finding, most serious first, for a log or a pull request comment. */
export function formatReport(r: Report): string {
  if (!r.findings.length) return `No accessibility problems found in ${r.elementsChecked} elements.`;
  const head = `${r.findings.length} problem${r.findings.length === 1 ? '' : 's'}: ${IMPACT_ORDER.filter((i) => r.counts[i]).map((i) => `${r.counts[i]} ${i}`).join(', ')}`;
  return [head, ...r.findings.map((f) => `[${f.impact}] ${f.rule} (WCAG ${f.wcag}) ${f.where}: ${f.message}`)].join('\n');
}

