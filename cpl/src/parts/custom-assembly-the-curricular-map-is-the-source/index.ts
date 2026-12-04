/**
 * The curricular map: the one source of truth matching learns from. Programs hold courses; a course holds its
 * learning outcomes, level, credits, liberal arts status and General Education category. The map is versioned, and
 * every rubric is built from it: one criterion per outcome a course is judged by, with the same four levels for every reader (the
 * evaluator and the AI review use the same rubric). The map here is built from a public snapshot of the SUNY Empire catalog
 * (cpl/data/curricular-map.json), each value with its source; course outcomes are to be imported from SUNY Empire.
 *
 * ```mermaid
 * erDiagram
 *   MAP ||--|{ PROGRAM : holds
 *   PROGRAM ||--|{ COURSE : offers
 *   COURSE ||--|{ OUTCOME : "is judged by"
 *   COURSE ||--|| RUBRIC : "rubric built from"
 *   RUBRIC ||--|{ CRITERION : "one per outcome"
 *   MAP { string version string source }
 *   PROGRAM { string id string name string level }
 *   COURSE { string code string title int credits string level bool liberalArts string genEd }
 *   OUTCOME { string id string text string_array keywords }
 *   CRITERION { string id string label int min int max }
 * ```
 */
import catalog from '../../../data/curricular-map.json' with { type: 'json' };

export type Level = 'introductory' | 'advanced';

export interface Outcome {
  readonly id: string;
  readonly text: string;
  readonly source?: string;
  /** Word stems that show the outcome in a passage of learning. */
  readonly keywords: readonly string[];
}

export interface Course {
  readonly code: string;
  readonly title: string;
  readonly credits: number;
  readonly level: Level;
  readonly liberalArts: boolean;
  readonly genEd?: string;
  readonly discipline: string;
  readonly outcomes: readonly Outcome[];
  readonly levelNote?: string;
  readonly liberalArtsNote?: string;
  readonly source?: string;
}

export interface Program {
  readonly id: string;
  readonly name: string;
  readonly level: 'undergraduate' | 'graduate';
  readonly url?: string;
  readonly courses: readonly Course[];
}

export interface CurricularMap {
  readonly version: string;
  readonly source: string;
  readonly sample: boolean;
  readonly programs: readonly Program[];
}

export interface Criterion {
  readonly id: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
}

export interface Rubric {
  readonly id: string;
  readonly version: string;
  readonly mapVersion: string;
  readonly criteria: readonly Criterion[];
}

/** The four levels of every criterion, in the words faculty use. */
export const LEVELS = ['Not shown', 'Partly', 'Shown', 'Advanced'] as const;

export interface Source {
  readonly title?: string;
  readonly url: string;
  readonly read?: string;
}

/** The catalog snapshot's shape (cpl/data/curricular-map.json): programs, their verbatim outcomes and courses. */
export interface CatalogSnapshot {
  readonly source: string;
  readonly retrieved: string;
  readonly programs: readonly {
    readonly id: string;
    readonly name: string;
    readonly url: string;
    readonly programOutcomes: readonly string[];
    readonly courses: readonly { readonly code: string; readonly title: string; readonly credits: string; readonly level: string; readonly liberalArts: boolean | null; readonly genEd: readonly string[]; readonly foundations: readonly string[]; readonly url: string }[];
  }[];
}

const STOP = new Set('students student will able that with their within using from into such which what this these those other related fundamental specific appropriate various including field chosen order proposed among across about based field introductory introduction advanced'.split(' '));

/** Word stems that show an outcome or a title in a passage: the first six letters of each content word. */
export function stems(text: string): string[] {
  const words = text.toLowerCase().replace(/^(?:foundation\s*)?f?\d+[a-z]?\s*[:.]?\s*/, '').match(/[a-z]{4,}/g) ?? [];
  return [...new Set(words.filter((w) => !STOP.has(w)).map((w) => w.slice(0, 6)))];
}

const DISCIPLINE: Record<string, string> = { bme: 'business', paff: 'public affairs', chs: 'human services', smt: 'computer science', edst: 'education', nurs: 'nursing' };

/** The foundation a program outcome belongs to (F1, F2 ...), read from its wording. */
export const foundationOf = (outcome: string): string | null => {
  const m = /^(?:Foundation\s*|F)?(\d+)\b/.exec(outcome.trim());
  return m ? `F${m[1]}` : null;
};

/**
 * The curricular map from a catalog snapshot. Course-level outcomes are not published, so each course is judged by
 * its program's verbatim outcomes for the foundations the course maps to, plus its own title; course outcomes are
 * to be imported from SUNY Empire. A level the catalog does not state is inferred from the course number (3000 and
 * above: advanced), and marked unconfirmed.
 */
export function fromCatalog(c: CatalogSnapshot): CurricularMap {
  const seen = new Set<string>();
  return {
    version: `catalog-${c.retrieved}`,
    source: `${c.source}; public-data snapshot of ${c.retrieved}. Course outcomes to be imported from SUNY Empire.`,
    sample: true,
    programs: c.programs.map((p) => ({
      id: p.id,
      name: p.name,
      level: 'undergraduate' as const,
      url: p.url,
      courses: p.courses.flatMap((k) => {
        if (seen.has(`${p.id}|${k.code}`)) return [];
        seen.add(`${p.id}|${k.code}`);
        const n = Number(/\d{4}/.exec(k.code)?.[0] ?? 0);
        const fs = p.programOutcomes.map((text, i) => ({ text, f: foundationOf(text), i }));
        const mine = fs.filter((x) => !x.f || k.foundations.includes(x.f));
        const counts = new Map<string, number>();
        const outcomes: Outcome[] = mine.map((x) => {
          const f = x.f ?? `P${x.i + 1}`;
          const k2 = (counts.get(f) ?? 0) + 1;
          counts.set(f, k2);
          return { id: `${k.code} ${f}${String.fromCharCode(96 + k2)}`, text: x.text, keywords: stems(x.text), source: p.url };
        });
        if (stems(k.title).length) outcomes.push({ id: `${k.code} T`, text: `Shows the learning the course title names: ${k.title}`, keywords: stems(k.title), source: k.url });
        const level: Level = k.level === 'advanced' || (!k.level && n >= 3000) ? 'advanced' : 'introductory';
        return [{
          code: k.code,
          title: k.title,
          credits: Number(k.credits) || 4,
          level,
          levelNote: k.level ? 'as stated in the catalog' : 'inferred from the course number (unconfirmed: the catalog publishes no number-to-level rule)',
          liberalArts: k.liberalArts === true,
          liberalArtsNote: k.liberalArts === true ? 'Liberal attribute printed in the catalog' : 'no Liberal attribute printed (not asserted to mean not liberal arts)',
          ...(k.genEd[0] ? { genEd: k.genEd[0] } : {}),
          discipline: DISCIPLINE[p.id] ?? p.id,
          outcomes,
          source: k.url,
        }];
      }),
    })),
  };
}


/** The UAT's map: the public catalog snapshot, sample data until SUNY Empire's own import replaces it. */
export const sampleMap: CurricularMap = fromCatalog(catalog as unknown as CatalogSnapshot);

export const programOf = (map: CurricularMap, id: string): Program | undefined => map.programs.find((p) => p.id === id);

export function courseOf(map: CurricularMap, code: string): Course | undefined {
  for (const p of map.programs) for (const c of p.courses) if (c.code === code) return c;
  return undefined;
}

export const allCourses = (map: CurricularMap): Course[] => map.programs.flatMap((p) => p.courses);

/** Every outcome id in the map: the only targets a review may name. */
export const outcomeIds = (map: CurricularMap): string[] => allCourses(map).flatMap((c) => c.outcomes.map((x) => x.id));

/** The rubric of a course: one criterion per outcome, scored on the four levels. */
export function rubricFor(map: CurricularMap, code: string): Rubric {
  const c = courseOf(map, code);
  if (!c) throw new RangeError(`${code} is not a course in curricular map ${map.version}`);
  return { id: c.code, version: `${map.version}/${c.code}/1`, mapVersion: map.version, criteria: c.outcomes.map((x) => ({ id: x.id, label: x.text, min: 0, max: LEVELS.length - 1 })) };
}

/** One rubric across several courses (a package): the criteria of each, in course order. */
export function rubricForCourses(map: CurricularMap, codes: readonly string[]): Rubric {
  const parts = codes.map((c) => rubricFor(map, c));
  return { id: codes.join('+'), version: parts.map((r) => r.version).join('+'), mapVersion: map.version, criteria: parts.flatMap((r) => r.criteria) };
}
