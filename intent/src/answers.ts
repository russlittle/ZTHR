/**
 * What the library answers. Every block in the catalogue declares the plain-language needs it answers, and the words
 * an intent may use to call for it. A need on the schematic is searched against the whole library by meaning: the
 * search block's BM25 ranking over each block's purpose, answers and asks finds the blocks worth looking at, and each
 * of those is judged by how much of one of its answers the need actually says, weighted so rare words count more
 * than common ones. The words people use for the same need, from the needs lexicon, widen the search.
 *
 * Everything here is by rule over data shipped with the factory, so the same need always finds the same blocks.
 */
import catalogData from '../catalog/catalog.json' with { type: 'json' };
import needsData from '../lexicon/needs.json' with { type: 'json' };
import { Index, fold, stem, words } from '../blocks/search/index.ts';

export interface LibraryBlock {
  readonly name: string;
  readonly purpose: string;
  readonly requires: readonly string[];
  readonly tests: number;
  readonly mutationFloor?: number | null;
  readonly home?: string;
  /** The plain-language needs this block answers. */
  readonly answers: readonly string[];
  /** Words or short phrases in an intent that call for this block. */
  readonly asks?: readonly string[];
  /** Why no need calls for this block directly: it serves other blocks or the factory itself. */
  readonly infrastructure?: string;
}

export interface Match {
  readonly block: string;
  /** The answer of the block the need says most of. */
  readonly answer: string;
  /** How much of that answer the need says, 0 to 1, rare words weighted over common ones. */
  readonly confidence: number;
}

/** At or above this a block answers the need as it is. */
export const STOCK = 0.8;
/** At or above this a block answers part of the need and is extended. */
export const MODIFY = 0.6;
/** At or above this a block is worth a person's look, and is listed, never added. */
export const CANDIDATE = 0.4;
/** How many blocks the search hands on to be judged. */
const SHORTLIST = 30;

export const LIBRARY = (catalogData as { blocks: LibraryBlock[] }).blocks;
export const NEEDS = needsData as { version: string; groups: string[][] };

/** Words that carry no need of their own, on top of the search block's stop words. */
const FILLER = new Set(
  'about after again all also always never without any anyone are able be before can cannot could do does done each either else ever every everyone everything from has have how its it into just may might more most must need needs no nobody none not nothing now once one only other our out over own same should so some such than their them then there these they this those through too under until up use used uses using very what when where which while who whom why would yes yet you your new way ways part parts kept keep make makes made get gets got set sets give gives let lets per via thing things'.split(' '),
);

/** The content stems of a text: folded, split, stop words and filler dropped, stemmed. */
export const stems = (text: string): string[] => [...new Set(words(text).filter((w) => w.length > 1 && !FILLER.has(w)).map(stem))];

const has = (all: ReadonlySet<string>, phrase: string) => {
  const s = stems(phrase);
  return s.length > 0 && s.every((x) => all.has(x));
};

/** A need's stems, and the stems of every synonym group the need uses one member of. */
export function expand(text: string): { said: Set<string>; widened: Set<string>; words: string[] } {
  const said = new Set(stems(text));
  const widened = new Set(said);
  const extra: string[] = [];
  for (const g of NEEDS.groups) {
    if (!g.some((m) => has(said, m))) continue;
    for (const m of g) for (const w of words(m)) if (!FILLER.has(w)) {
      widened.add(stem(w));
      extra.push(w);
    }
  }
  const own = words(text).filter((w) => w.length > 1 && !FILLER.has(w));
  return { said, widened, words: [...new Set([...own, ...extra])] };
}

interface Built {
  readonly index: Index;
  readonly idf: (s: string) => number;
  readonly answerStems: readonly (readonly { answer: string; stems: readonly string[] }[])[];
  readonly askStems: readonly (readonly string[][])[];
}

const cache = new WeakMap<readonly LibraryBlock[], Built>();

function build(lib: readonly LibraryBlock[]): Built {
  const hit = cache.get(lib);
  if (hit) return hit;
  const index = new Index({ weights: { asks: 3, answers: 2, purpose: 1 } });
  const df = new Map<string, number>();
  // Indexed by place in the catalogue, so two blocks that share a name are both found.
  lib.forEach((b, i) => {
    index.add({ id: String(i), fields: { purpose: b.purpose, answers: b.answers.join('. '), asks: (b.asks ?? []).join('. ') } });
    for (const s of new Set([...stems(b.purpose), ...b.answers.flatMap(stems), ...(b.asks ?? []).flatMap(stems)])) df.set(s, (df.get(s) ?? 0) + 1);
  });
  const n = lib.length || 1;
  const idf = (s: string) => Math.log(1 + (n - (df.get(s) ?? 0) + 0.5) / ((df.get(s) ?? 0) + 0.5));
  const built: Built = {
    index,
    idf,
    answerStems: lib.map((b) => b.answers.map((a) => ({ answer: a, stems: stems(a) }))),
    askStems: lib.map((b) => (b.asks ?? []).map(sequence).filter((s) => s.length > 0)),
  };
  cache.set(lib, built);
  return built;
}

/**
 * How much of an answer a need says: the share of the answer's weight, by rare words, that the need carries. A word
 * the need only reaches through a synonym counts half. Fewer than two of the answer's words said outright is a
 * coincidence, not an answer.
 */
function coverage(b: Built, answer: readonly string[], q: { said: ReadonlySet<string>; widened: ReadonlySet<string> }): number {
  const total = answer.reduce((a, s) => a + b.idf(s), 0);
  if (!total || answer.filter((s) => q.said.has(s)).length < 2) return 0;
  return answer.reduce((a, s) => a + (q.said.has(s) ? b.idf(s) : q.widened.has(s) ? b.idf(s) / 2 : 0), 0) / total;
}

/** The need's words in order, stemmed, so an ask is found only as the phrase it is. */
const sequence = (text: string) => (fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);
const contains = (seq: readonly string[], phrase: readonly string[]) => phrase.length > 0 && seq.some((_, i) => phrase.every((p, j) => seq[i + j] === p));

/**
 * The blocks that answer a need, best first, each with the answer the need says most of. Only blocks at or above
 * the candidate line are returned; ties fall to the block's name, so the order never changes for the same need.
 */
export function answering(need: string, lib: readonly LibraryBlock[] = LIBRARY): Match[] {
  const b = build(lib);
  const q = expand(need);
  if (!q.said.size) return [];
  const seq = sequence(need);
  // The search block ranks: one search per word, so a block need not hold every word of a long need to be found.
  const scores = new Map<string, number>();
  const seen = new Set<string>();
  for (const w of q.words) {
    const s = stem(w);
    if (seen.has(s)) continue;
    seen.add(s);
    const weight = q.said.has(s) ? 1 : 0.5;
    for (const h of b.index.search(`${w} `, { canSee: () => true, limit: lib.length }).hits) scores.set(h.id, (scores.get(h.id) ?? 0) + weight * h.score);
  }
  const shortlist = [...scores.entries()].sort((x, y) => y[1] - x[1] || Number(x[0]) - Number(y[0])).slice(0, SHORTLIST);
  const out: Match[] = [];
  for (const [id] of shortlist) {
    const at = Number(id);
    const block = lib[at]!;
    // An ask is a phrase the person would use for exactly this block: said as written, it is a full answer.
    const asked = b.askStems[at]!.some((a) => contains(seq, a));
    let best = { answer: block.answers[0] ?? block.purpose, confidence: 0 };
    for (const a of b.answerStems[at]!) {
      const c = coverage(b, a.stems, q);
      if (c > best.confidence) best = { answer: a.answer, confidence: c };
    }
    const confidence = Math.round((asked ? Math.max(best.confidence, STOCK) : best.confidence) * 100) / 100;
    if (confidence >= CANDIDATE) out.push({ block: block.name, answer: best.answer, confidence });
  }
  return out.sort((x, y) => y.confidence - x.confidence || x.block.localeCompare(y.block));
}

/**
 * Whether a block can be found by a need: some answer of its own, put as a need, finds it first, at the line where it
 * is added to a manifest. A block no need can reach is a block no intent will ever be built from; one whose every
 * answer another block answers as well is found only behind it.
 */
export function reachable(block: LibraryBlock, lib: readonly LibraryBlock[] = LIBRARY): string | null {
  for (const a of block.answers) {
    const first = answering(a, lib)[0];
    if (first && first.block === block.name && first.answer === a && first.confidence >= MODIFY) return a;
  }
  return null;
}

/** The sentences of a statement, each searched on its own so a long statement does not answer everything by chance. */
export const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.;!?])\s+|\s+\((?=[^)]{20,}\))/)
    .map((s) => s.replace(/[()]/g, ' ').trim())
    .filter((s) => stems(s).length > 0);
