/**
 * The holistic package: learning put together for credit across several courses at once, without crediting the
 * same learning twice. Each learning passage goes to one course only: the course where it meets the most outcomes
 * not yet met by passages already placed there (ties to the course listed first). A course is in the package when
 * the passages placed with it meet at least half its outcomes; its parts stay separate all the way to the record.
 *
 * ```mermaid
 * flowchart TD
 *   P[learning passages] --> G{for each passage: course where it adds most outcomes}
 *   G --> A[placed with that course only]
 *   A --> C{course: half its outcomes met?}
 *   C -- yes --> IN[in the package]
 *   C -- no --> OUT[left out, with its gaps]
 * ```
 */
import type { CurricularMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { courseOf } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { creditable, type TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { shows } from '../custom-assembly-a-mapping-layer-lines-up-the-lea/index.ts';

export interface PackagePart {
  readonly code: string;
  readonly title: string;
  readonly credits: number;
  readonly passages: readonly number[];
  readonly met: readonly string[];
  readonly gaps: readonly string[];
  readonly included: boolean;
}

export interface Package {
  readonly parts: readonly PackagePart[];
  readonly credits: number;
  /** Passages credited nowhere (experience, or learning no course needed). */
  readonly unused: readonly number[];
}

export function buildPackage(map: CurricularMap, codes: readonly string[], passages: readonly TaggedPassage[]): Package {
  const courses = codes.map((c) => {
    const x = courseOf(map, c);
    if (!x) throw new RangeError(`${c} is not in curricular map ${map.version}`);
    return x;
  });
  const placed = new Map<string, { passages: number[]; met: Set<string> }>(courses.map((c) => [c.code, { passages: [], met: new Set() }]));
  for (const p of passages.filter(creditable)) {
    let best: { code: string; adds: string[] } | null = null;
    for (const c of courses) {
      const at = placed.get(c.code)!;
      const adds = c.outcomes.filter((x) => !at.met.has(x.id) && shows(p.text, x.keywords)).map((x) => x.id);
      if (adds.length && (!best || adds.length > best.adds.length)) best = { code: c.code, adds };
    }
    if (best) {
      const at = placed.get(best.code)!;
      at.passages.push(p.n);
      for (const id of best.adds) at.met.add(id);
    }
  }
  const parts = courses.map((c) => {
    const at = placed.get(c.code)!;
    const met = c.outcomes.filter((x) => at.met.has(x.id)).map((x) => x.id);
    return { code: c.code, title: c.title, credits: c.credits, passages: at.passages, met, gaps: c.outcomes.filter((x) => !at.met.has(x.id)).map((x) => x.id), included: met.length * 2 >= c.outcomes.length };
  });
  const used = new Set(parts.filter((p) => p.included).flatMap((p) => p.passages));
  return { parts, credits: parts.filter((p) => p.included).reduce((t, p) => t + p.credits, 0), unused: passages.map((p) => p.n).filter((n) => !used.has(n)) };
}

/** Refuses a package in which any passage is credited to more than one course. */
export function assertOnce(pkg: Pick<Package, 'parts'>): void {
  const seen = new Map<number, string>();
  for (const part of pkg.parts.filter((p) => p.included))
    for (const n of part.passages) {
      const other = seen.get(n);
      if (other) throw new Error(`passage ${n} is credited to both ${other} and ${part.code}: the same learning is credited once`);
      seen.set(n, part.code);
    }
}
