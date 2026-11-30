/**
 * De-identification of free text, such as an essay, before a reviewer or a model reads it. Two kinds of input say
 * what to remove: the identifiers already known about the person (names, emails, phones, student and other ids,
 * addresses, employers, URLs, and any further category the caller names), and pattern rules for identifiers nobody
 * listed (any email, URL, handle, phone, ID-like number, street address, titled name or stated age). Each removal is
 * replaced by its category in brackets, such as [NAME], and counted by category; the values themselves are never
 * returned, so the result is safe to log.
 *
 * Known identifiers are matched through their variants: any letter case; accents and other diacritics, and letters
 * such as ø, ł and ß, folded to their base letters; any spacing, hyphens or punctuation between their letters (up to
 * three characters, never a line break), so "Mary Ann", "MaryAnn" and "Mary-Ann" are one; possessives ("Lopez's");
 * each part of a name on its own; initials written as "M.L." or "MEL", or a single initial beside a removed name
 * ("M. Lopez"); digits of phones and ids however they are grouped, inside longer numbers too; the local part of an
 * email; an employer without "Inc" or "LLC"; each line of an address; a URL without its scheme. A name part that is
 * also a common word ("Will", "Rose") is matched only when written with a capital, so ordinary prose survives.
 *
 * The cleaned text is then split into numbered passages (paragraphs, long ones at sentence ends), and a leak check,
 * written independently of the removal (it walks the words and digit runs of the output rather than running the
 * removal's patterns), proves that no variant of any known identifier survives. Everything is deterministic.
 */

/** Identifiers known about the person, by category. name, email, phone, id, address, employer and url have variants. */
export type Known = Readonly<Record<string, readonly string[] | undefined>>;

/** A pattern for identifiers nobody listed. The pattern must be global; `accept` can veto a match. */
export interface Rule {
  readonly category: string;
  readonly pattern: RegExp;
  readonly accept?: (match: string) => boolean;
}

export interface Passage {
  readonly n: number;
  readonly text: string;
}

export interface Leak {
  readonly category: string;
  /** value: the words of a known identifier; digits: its digits in a number; initials: the person's initials. */
  readonly check: 'value' | 'digits' | 'initials';
  /** Where in the checked text, in UTF-16 units. */
  readonly at: number;
}

export interface LeakCheck {
  readonly ok: boolean;
  readonly leaks: readonly Leak[];
}

export interface Deidentified {
  readonly text: string;
  readonly passages: readonly Passage[];
  /** How many stretches of text were removed, by category. Never the values. */
  readonly removed: Readonly<Record<string, number>>;
  readonly leak: LeakCheck;
}

export interface Options {
  readonly known?: Known;
  /** Defaults to `defaultRules`; pass `[]` to remove only known identifiers. */
  readonly rules?: readonly Rule[];
  /** Longest passage in characters before a paragraph is split at sentence ends (default 800). */
  readonly maxPassage?: number;
}

const NANP = /(?<![\p{L}\p{N}+])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?![\p{L}\p{N}])/gu;
const INTL = /(?<![\p{L}\p{N}+])\+\d{1,3}(?:[\s.-]?\(?\d{1,4}\)?){2,5}(?![\p{L}\p{N}])/gu;
/** Street types and their usual abbreviations. */
const STREET_ABBR: readonly (readonly [string, string])[] = [['Street', 'St'], ['Avenue', 'Ave'], ['Road', 'Rd'], ['Boulevard', 'Blvd'], ['Lane', 'Ln'], ['Drive', 'Dr'], ['Court', 'Ct'], ['Place', 'Pl'], ['Circle', 'Cir'], ['Highway', 'Hwy'], ['Parkway', 'Pkwy'], ['Terrace', 'Ter']];
const STREET = [...STREET_ABBR.flat(), 'Way'].join('|');

/** The rules used when none are given, in priority order. */
export const defaultRules: readonly Rule[] = [
  { category: 'url', pattern: /(?:https?:\/\/|www\.)[^\s<>"]*[^\s<>".,;:!?)\]'’"]/giu },
  { category: 'email', pattern: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu },
  { category: 'handle', pattern: /(?<![\p{L}\p{N}._@])@[A-Za-z0-9_]{2,30}(?![\p{L}\p{N}_])/gu },
  { category: 'phone', pattern: NANP },
  { category: 'phone', pattern: INTL, accept: (m) => m.replace(/\D/g, '').length >= 8 },
  { category: 'id', pattern: /(?<![\p{L}\p{N}])\d{3}-\d{2}-\d{4}(?![\p{L}\p{N}])/gu },
  { category: 'id', pattern: /(?<![\p{L}\p{N}$€£¥])[A-Z]{0,3}-?\d{5,}(?![\p{L}\p{N}])/gu },
  { category: 'address', pattern: new RegExp(`(?<![\\p{L}\\p{N}])\\d{1,6}(?:\\s+[\\p{Lu}\\d][\\p{L}\\d.'’-]*){1,4}\\s+(?:${STREET})\\.?(?![\\p{L}\\p{N}])(?:,?\\s+(?:Apt|Apartment|Suite|Ste|Unit|#)\\.?\\s*[\\p{L}\\p{N}-]+)?`, 'gu') },
  { category: 'name', pattern: /(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Mx|Dr|Prof|Professor)\.?\s+\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?/gu },
  { category: 'age', pattern: /(?<![\p{L}\p{N}])(?:\d{1,3}[- ]?(?:years?|yrs?)[- ]old|aged?\s+\d{1,3})(?![\p{L}\p{N}])/giu },
];

const SPECIAL: Readonly<Record<string, string>> = { ø: 'o', ł: 'l', đ: 'd', ħ: 'h', ı: 'i', æ: 'ae', œ: 'oe', ß: 'ss', þ: 'th', ð: 'd' };

/** One character folded: lower case, compatibility forms and diacritics removed, special letters spelled out. */
const foldChar = (ch: string) => [...ch.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')].map((c) => SPECIAL[c] ?? c).join('');

/** Text folded for matching, with each folded unit's span in the original. */
interface Folded {
  readonly s: string;
  readonly from: readonly number[];
  readonly to: readonly number[];
}

function fold(text: string): Folded {
  let s = '';
  const from: number[] = [];
  const to: number[] = [];
  let i = 0;
  for (const ch of text) {
    const f = foldChar(ch);
    for (let k = 0; k < f.length; k++) from.push(i), to.push(i + ch.length);
    s += f;
    i += ch.length;
  }
  return { s, from, to };
}

const words = (s: string) => [...s.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => m[0]);

/** Name parts that are also everyday words: matched only when they start with a capital. */
const COMMON = new Set('will may mark rose hope grace faith joy june april august bill pat sue rob art dawn guy ray frank earl max rich page young white brown black green long king hall wood bell ford chase lane hunter major mason miles price rice sage sky star summer violet win cash dean gay grant hill holly ivy lee love moss north park ruby west'.split(' '));

const SUFFIXES = '(?:[\\s,]+(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|group|holdings)(?![\\p{L}\\p{N}])\\.?)+';
const SUFFIX = new RegExp(`${SUFFIXES}$`, 'iu');
const SUFFIX_AFTER = new RegExp(`^${SUFFIXES}`, 'iu');

interface Variant {
  readonly category: string;
  /** The identifier's letters and digits, folded. */
  readonly key: string;
  /** Digits only, found inside longer numbers too. */
  readonly digits: boolean;
  /** A name that is also an everyday word: only with a capital first letter. */
  readonly capital: boolean;
}

/** Every variant of every known identifier, without duplicates. */
function variants(known: Known): Variant[] {
  const out = new Map<string, Variant>();
  const add = (category: string, value: string, digits = false) => {
    const key = digits ? value : words(fold(value).s).join('');
    if (key.length < 2) return;
    out.set(`${category}|${key}|${digits}`, { category, key, digits, capital: category === 'name' && COMMON.has(key) });
  };
  for (const [category, values] of Object.entries(known)) {
    for (const v of values ?? []) {
      add(category, v);
      const digits = v.replace(/\D/g, '');
      if (category === 'name') for (const w of words(fold(v).s)) add(category, w);
      if (category === 'email') add(category, v.split('@')[0]!);
      if (category === 'phone' && digits.length >= 7) for (const d of [digits, digits.slice(-10), digits.slice(-7)]) add(category, d, true);
      if (category === 'id' && digits.length >= 5) add(category, digits, true);
      if (category === 'employer') add(category, v.replace(SUFFIX, ''));
      if (category === 'url') for (const bare of [v.replace(/^[a-z]+:\/\//i, ''), v.replace(/^(?:[a-z]+:\/\/)?www\./i, '')]) add(category, bare);
      if (category === 'address')
        for (const line of v.split(/[,\n]/)) {
          add(category, line);
          for (const [full, abbr] of STREET_ABBR) add(category, line.replace(new RegExp(`\\b(?:${full}|${abbr}\\b\\.?)`, 'i'), (m) => (m.length > abbr.length + 1 ? abbr : full)));
        }
    }
  }
  return [...out.values()];
}

/** The folded first letters of the person's names, and the initials of every name of two or more words. */
function initials(known: Known): { letters: Set<string>; sequences: string[][] } {
  const letters = new Set<string>();
  const sequences: string[][] = [];
  for (const v of known.name ?? []) {
    const first = words(fold(v).s).map((w) => w[0]!);
    for (const l of first) letters.add(l);
    if (first.length >= 2) sequences.push(first);
    if (first.length >= 3) sequences.push([first[0]!, first.at(-1)!]);
  }
  return { letters, sequences };
}

const isUpper = (c: string | undefined) => !!c && c !== c.toLowerCase();
const ALNUM = /[\p{L}\p{N}]/u;

interface Span {
  start: number;
  end: number;
  readonly category: string;
}

/** Text with every known identifier and every rule's match removed, split into passages, and leak-checked. */
export function deidentify(text: string, o: Options = {}): Deidentified {
  const known = o.known ?? {};
  const f = fold(text);
  const spans: Span[] = [];
  /** The original span of a folded match, with any combining marks that follow it. */
  const span = (m: RegExpMatchArray, category: string): Span => {
    let end = f.to[m.index! + m[0].length - 1]!;
    while (/\p{M}/u.test(text.charAt(end))) end++;
    return { start: f.from[m.index!]!, end, category };
  };
  // The folded text with each character other than a letter, digit or line break as \x01, so the patterns below need
  // no Unicode classes: one is compiled per variant, and a class per character would make that slow.
  const shape = f.s.replace(/[^\p{L}\p{N}\n]/gu, (c) => '\x01'.repeat(c.length));
  for (const v of variants(known)) {
    const body = [...v.key].join('\x01{0,3}');
    for (const m of shape.matchAll(new RegExp(v.digits ? body : `(?<![^\x01\n])${body}(?![^\x01\n])`, 'g'))) {
      const s = span(m, v.category);
      if (v.capital && !isUpper(text[s.start])) continue;
      // Digits inside a longer number or code take the whole of it.
      while (v.digits && ALNUM.test(text.charAt(s.start - 1))) s.start--;
      while (v.digits && ALNUM.test(text.charAt(s.end))) s.end++;
      // An employer takes the company suffix written after it: "Acme Inc.".
      if (v.category === 'employer') s.end += SUFFIX_AFTER.exec(text.slice(s.end))?.[0].length ?? 0;
      spans.push(s);
    }
  }
  const { letters, sequences } = initials(known);
  for (const seq of sequences) {
    const solid = seq.length >= 3 ? `|${seq.join('')}` : '';
    for (const m of f.s.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${seq.join('\\.\\s?')}\\.?${solid})(?![\\p{L}\\p{N}])`, 'gu'))) {
      const s = span(m, 'name');
      if (!/\p{Ll}/u.test(text.slice(s.start, s.end))) spans.push(s);
    }
  }
  for (const r of o.rules ?? defaultRules) {
    if (!r.pattern.global) throw new TypeError(`the ${r.category} rule's pattern must be global (the g flag)`);
    for (const m of text.matchAll(r.pattern)) if (m[0] && (!r.accept || r.accept(m[0]))) spans.push({ start: m.index, end: m.index + m[0].length, category: r.category });
  }
  // A single initial of the person's beside a removed name goes with it: "M. Lopez", "Lopez, M.".
  for (const s of spans) {
    if (s.category !== 'name') continue;
    const before = /(?<![\p{L}\p{N}])(\p{Lu})\.?\s{1,2}$/u.exec(text.slice(0, s.start));
    if (before && letters.has(foldChar(before[1]!))) s.start = before.index;
    const after = /^,?\s{1,2}(\p{Lu})\.(?![\p{L}\p{N}])/u.exec(text.slice(s.end));
    if (after && letters.has(foldChar(after[1]!))) s.end += after[0].length;
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let at = 0;
  const removed: Record<string, number> = {};
  for (const s of spans) {
    // Overlapping stretches are removed as one, under the category of the one that starts first (the longest there).
    if (s.start < at) {
      at = Math.max(at, s.end);
      continue;
    }
    out += `${text.slice(at, s.start)}[${s.category.toUpperCase()}]`;
    removed[s.category] = (removed[s.category] ?? 0) + 1;
    at = s.end;
  }
  out += text.slice(at);
  return { text: out, passages: passages(out, o.maxPassage ?? 800), removed, leak: leakCheck(out, known) };
}

/** Paragraphs (split at blank lines, whitespace collapsed), numbered from 1; one longer than `max` is split at sentence ends. */
export function passages(text: string, max = 800): Passage[] {
  const out: Passage[] = [];
  for (const para of text.split(/\n[^\S\n]*\n/)) {
    const p = para.replace(/\s+/g, ' ').trim();
    if (!p) continue;
    let chunk = '';
    for (const sentence of p.split(/(?<=[.!?]["'”’)\]]?) /)) {
      if (chunk && chunk.length + 1 + sentence.length > max) {
        out.push({ n: out.length + 1, text: chunk });
        chunk = sentence;
      } else chunk = chunk ? `${chunk} ${sentence}` : sentence;
    }
    out.push({ n: out.length + 1, text: chunk });
  }
  return out;
}

/**
 * Proves no variant of a known identifier is in `text`. It walks the words of the folded text, joining neighbours
 * separated by at most three characters other than a line break, looking for each identifier's letters and digits;
 * walks runs of digits for the digits of phones and ids; and looks for the person's initials, alone or beside [NAME].
 */
export function leakCheck(text: string, known: Known): LeakCheck {
  const f = fold(text);
  const at = (i: number) => f.from[i]!;
  const toks = [...f.s.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length }));
  const capital = (t: { at: number }) => isUpper(text[at(t.at)]);
  const leaks: Leak[] = [];
  const runs = [...f.s.matchAll(/\d(?:[^\p{L}\p{N}\n]{0,3}\d)*/gu)].map((m) => ({ digits: m[0].replace(/\D/g, ''), at: m.index }));
  for (const v of variants(known)) {
    if (v.digits) {
      for (const r of runs) if (r.digits.includes(v.key)) leaks.push({ category: v.category, check: 'digits', at: at(r.at) });
      continue;
    }
    for (let i = 0; i < toks.length; i++) {
      let joined = toks[i]!.w;
      for (let j = i + 1; j < toks.length && joined.length < v.key.length; j++) {
        const gap = f.s.slice(toks[j - 1]!.end, toks[j]!.at);
        if (gap.length > 3 || gap.includes('\n')) break;
        joined += toks[j]!.w;
      }
      if (joined === v.key && (!v.capital || capital(toks[i]!))) leaks.push({ category: v.category, check: 'value', at: at(toks[i]!.at) });
    }
  }
  const { letters, sequences } = initials(known);
  for (const seq of sequences) {
    const joined = seq.join('');
    toks.forEach((t, i) => {
      const run = toks.slice(i, i + seq.length);
      const dotted = run.length === seq.length && run.every((u, k) => u.w === seq[k] && capital(u) && (k === seq.length - 1 || /^\.\s?$/.test(f.s.slice(u.end, run[k + 1]!.at))));
      const solid = seq.length >= 3 && t.w === joined && !/\p{Ll}/u.test(text.slice(at(t.at), f.to[t.end - 1]));
      if (dotted || solid) leaks.push({ category: 'name', check: 'initials', at: at(t.at) });
    });
  }
  for (const m of text.matchAll(/(?<![\p{L}\p{N}])(\p{Lu})\.?\s{1,2}\[NAME\]|\[NAME\],?\s{1,2}(\p{Lu})\.(?![\p{L}\p{N}])/gu))
    if (letters.has(foldChar(m[1] ?? m[2]!))) leaks.push({ category: 'name', check: 'initials', at: m.index });
  leaks.sort((a, b) => a.at - b.at);
  return { ok: leaks.length === 0, leaks };
}
