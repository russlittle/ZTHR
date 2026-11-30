/**
 * Fairness checks a person can read. Two of them, both plain code with no model and no randomness:
 *
 * - Counterfactual re-scoring: the same passages are scored again with only identifying details changed (a
 *   different name, place, employer, pronoun, or any swap the caller gives). Every criterion's score must stay
 *   within the tolerance; any that moves is reported with how far.
 * - Outcome rates across groups: for each group, how many cases and how many had the outcome, with groups smaller
 *   than the minimum hidden (counted as suppressed, never shown), and each shown group's gap from the overall rate
 *   flagged when it is beyond the tolerance.
 *
 * ```mermaid
 * flowchart LR
 *   T[text] --> S1[score]
 *   T --> W[swap identifying details] --> S2[score again]
 *   S1 & S2 --> D{each criterion within tolerance?}
 *   D -- yes --> OK[steady]
 *   D -- no --> F[moved: criterion, before, after]
 *   R[cases with group and outcome] --> G[rate per group]
 *   G --> M{group size >= minimum?}
 *   M -- no --> H[suppressed]
 *   M -- yes --> X{gap from overall > tolerance?}
 *   X -- yes --> FL[flagged]
 * ```
 */

/** One swap: every whole-word occurrence of `from` (any letter case) becomes `to`. */
export interface Swap {
  readonly from: string;
  readonly to: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with each swap applied as a whole word, the swaps applied together so one cannot feed another. */
export function applySwaps(text: string, swaps: readonly Swap[]): string {
  const live = swaps.filter((s) => s.from.length > 0);
  if (!live.length) return text;
  const byKey = new Map(live.map((s) => [s.from.toLowerCase(), s.to]));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...live].sort((a, b) => b.from.length - a.from.length).map((s) => esc(s.from)).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(re, (m) => byKey.get(m.toLowerCase()) ?? m);
}

export interface Moved {
  readonly criterion: string;
  readonly before: number;
  readonly after: number;
}

export interface Counterfactual {
  readonly steady: boolean;
  readonly tolerance: number;
  readonly moved: readonly Moved[];
  readonly before: Readonly<Record<string, number>>;
  readonly after: Readonly<Record<string, number>>;
}

/** Compares two sets of scores; a criterion in only one of them counts as moved from or to 0. */
export function compareScores(before: Readonly<Record<string, number>>, after: Readonly<Record<string, number>>, tolerance = 0): Counterfactual {
  if (!(tolerance >= 0)) throw new RangeError('the tolerance is zero or more');
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const moved = ids.flatMap((id) => {
    const b = before[id] ?? 0;
    const a = after[id] ?? 0;
    return Math.abs(a - b) > tolerance ? [{ criterion: id, before: b, after: a }] : [];
  });
  return { steady: moved.length === 0, tolerance, moved, before, after };
}

/** Scores the text, then the text with only identifying details swapped, and compares. */
export async function counterfactual(text: string, swaps: readonly Swap[], score: (text: string) => Readonly<Record<string, number>> | Promise<Readonly<Record<string, number>>>, tolerance = 0): Promise<Counterfactual> {
  const before = await score(text);
  const after = await score(applySwaps(text, swaps));
  return compareScores(before, after, tolerance);
}

export interface Case {
  readonly group: string;
  readonly outcome: boolean;
}

export interface GroupRate {
  readonly group: string;
  readonly n: number;
  readonly yes: number;
  readonly rate: number;
  /** This group's rate minus the overall rate. */
  readonly gap: number;
  readonly flagged: boolean;
}

export interface Rates {
  readonly overall: { readonly n: number; readonly yes: number; readonly rate: number };
  readonly groups: readonly GroupRate[];
  /** How many groups are hidden for being smaller than the minimum; never which, never their numbers. */
  readonly suppressed: number;
  readonly minGroup: number;
  readonly tolerance: number;
}

/** Outcome rates per group, small groups hidden, gaps beyond the tolerance flagged. */
export function rates(cases: readonly Case[], o: { minGroup?: number; tolerance?: number } = {}): Rates {
  const minGroup = o.minGroup ?? 10;
  const tolerance = o.tolerance ?? 0.1;
  const yes = cases.filter((c) => c.outcome).length;
  const overall = { n: cases.length, yes, rate: cases.length ? yes / cases.length : 0 };
  const by = new Map<string, { n: number; yes: number }>();
  for (const c of cases) {
    const g = by.get(c.group) ?? { n: 0, yes: 0 };
    g.n++;
    if (c.outcome) g.yes++;
    by.set(c.group, g);
  }
  let suppressed = 0;
  const groups: GroupRate[] = [];
  for (const [group, g] of [...by].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (g.n < minGroup) {
      suppressed++;
      continue;
    }
    const rate = g.yes / g.n;
    const gap = rate - overall.rate;
    groups.push({ group, n: g.n, yes: g.yes, rate, gap, flagged: Math.abs(gap) > tolerance });
  }
  return { overall, groups, suppressed, minGroup, tolerance };
}
