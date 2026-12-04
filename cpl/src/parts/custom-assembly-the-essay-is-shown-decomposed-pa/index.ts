/**
 * The essay decomposed: identity removed by the deidentify block (names, ids, emails, employers, places and any
 * pattern that looks like one), split into numbered passages, leak-checked, and each passage placed as learning
 * (what the student knows and can do), experience (what they did, where, for how long) or both, with the cues that
 * placed it. Every passage is placed; none is left out. Plain rules, the same answer every time.
 *
 * ```mermaid
 * flowchart LR
 *   E[essay as received] --> D[deidentify: known identity + patterns]
 *   D --> L{leak check}
 *   L -- leak --> X[refused: nothing goes on]
 *   L -- clean --> P[numbered passages]
 *   P --> T[tag: learning / experience / both, with cues]
 * ```
 */
import { deidentify, type Known } from '../../../../intent/blocks/deidentify/index.ts';

export type Tag = 'learning' | 'experience' | 'both';
export type Facet = 'knowledge' | 'skill' | 'ability';

export interface TaggedPassage {
  readonly n: number;
  readonly text: string;
  readonly tag: Tag;
  readonly facets: readonly Facet[];
  /** The words that placed it. */
  readonly cues: readonly string[];
}

export interface Decomposition {
  readonly passages: readonly TaggedPassage[];
  readonly removed: Readonly<Record<string, number>>;
  readonly leakOk: boolean;
}

const LEARNING: readonly [RegExp, Facet][] = [
  [/\bI (?:learned|learnt) (?:to|how|that)\b/i, 'skill'],
  [/\bI (?:know|understand|understood|recogni[sz]e)\b/i, 'knowledge'],
  [/\bI can\b/i, 'ability'],
  [/\b(?:how to|the reason|because|which means|so that)\b/i, 'knowledge'],
  [/\b(?:diagnos|analy[sz]|evaluat|compar|weigh|decid|chose|choos|prioriti[sz]|design|plann?ed|plan\b|test|adapt|explain|wrote|taught|train|measur|assess)\w*/i, 'skill'],
  [/\b(?:method|principle|theory|framework|model|trade-?off|risk|budget)\w*/i, 'knowledge'],
  [/\b(?:I (?:would|now) |next time|if I did it again|what I would teach)\b/i, 'ability'],
];

const EXPERIENCE: readonly RegExp[] = [
  /\bfor (?:\w+ ){0,2}(?:years?|months?|weeks?)\b/i,
  /\b(?:since|from) (?:19|20)\d\d\b/i,
  /\bI (?:have )?(?:worked|work|run|ran|was (?:hired|promoted|responsible)|served|volunteered|held)\b/i,
  /\b(?:my (?:job|role|title|position|employer|boss|supervisor)|\[EMPLOYER\])\b/i,
  /\b\d{2,}[- ](?:person|people|staff|employees|bed|seat)\b/i,
];

/** Places one passage, with the cues that placed it. Experience cues alone make experience; learning cues make learning; both make both. */
export function tag(text: string): Omit<TaggedPassage, 'n' | 'text'> {
  const cues: string[] = [];
  const facets = new Set<Facet>();
  for (const [re, f] of LEARNING) {
    const m = re.exec(text);
    if (m) {
      cues.push(m[0].trim());
      facets.add(f);
    }
  }
  const learned = cues.length > 0;
  let did = false;
  for (const re of EXPERIENCE) {
    const m = re.exec(text);
    if (m) {
      cues.push(m[0].trim());
      did = true;
    }
  }
  // A passage with no cue either way says what happened, not what was learned: context, not credit.
  const t: Tag = learned && did ? 'both' : learned ? 'learning' : 'experience';
  return { tag: t, facets: t === 'experience' ? [] : [...facets], cues };
}

/** De-identifies, splits and places the essay. A leak of any known identifier refuses the whole result. */
export function decompose(text: string, known: Known): Decomposition {
  const d = deidentify(text, { known, maxPassage: 400 });
  if (!d.leak.ok) throw new Error(`identity survived de-identification (${d.leak.leaks.map((l) => l.category).join(', ')}); nothing goes on`);
  return { passages: d.passages.map((p) => ({ n: p.n, text: p.text, ...tag(p.text) })), removed: d.removed, leakOk: d.leak.ok };
}

export const creditable = (p: TaggedPassage): boolean => p.tag !== 'experience';
