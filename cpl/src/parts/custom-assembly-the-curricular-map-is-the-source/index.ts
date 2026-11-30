/**
 * The curricular map: the one source of truth matching learns from. Programs hold courses; a course holds its
 * learning outcomes, level, credits, liberal arts status and General Education category. The map is versioned, and
 * every rubric is built from it: one criterion per course outcome, with the same four levels for every reader (the
 * evaluator and the AI review use the same rubric). The map here is sample data, marked to be imported from the
 * SUNY Empire catalog and the SUNY Transfer Equivalency Platform.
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

export type Level = 'introductory' | 'advanced';

export interface Outcome {
  readonly id: string;
  readonly text: string;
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
}

export interface Program {
  readonly id: string;
  readonly name: string;
  readonly level: 'undergraduate' | 'graduate';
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

const o = (id: string, text: string, ...keywords: string[]): Outcome => ({ id, text, keywords });

export const sampleMap: CurricularMap = {
  version: 'sample-2026.3',
  source: 'Sample data, to be imported from the SUNY Empire catalog and the SUNY Transfer Equivalency Platform',
  sample: true,
  programs: [
    {
      id: 'BME-BS',
      name: 'BS, Business, Management and Economics',
      level: 'undergraduate',
      courses: [
        { code: 'BME-2105', title: 'Information Systems Management', credits: 4, level: 'introductory', liberalArts: false, discipline: 'information systems', outcomes: [
          o('BME-2105.1', 'Diagnoses systems problems with a systematic method', 'diagnos', 'troubleshoot', 'isolat', 'root cause', 'triage'),
          o('BME-2105.2', 'Evaluates options on cost, risk and value', 'cost', 'risk', 'compar', 'trade-off', 'tradeoff'),
          o('BME-2105.3', 'Plans and tests a change to a system', 'plan', 'pilot', 'cutover', 'migrat', 'test'),
          o('BME-2105.4', 'Uses records and data to set priorities', 'record', 'data', 'priorit', 'log', 'metric'),
          o('BME-2105.5', 'Builds and defends an IT budget', 'budget', 'forecast', 'spend'),
        ] },
        { code: 'BME-3120', title: 'Project Management', credits: 4, level: 'advanced', liberalArts: false, discipline: 'management', outcomes: [
          o('BME-3120.1', 'Defines scope, schedule and milestones', 'scope', 'schedul', 'milestone', 'timeline', 'plan'),
          o('BME-3120.2', 'Coordinates people and stakeholders through a change', 'stakeholder', 'coordinat', 'communicat', 'team'),
          o('BME-3120.3', 'Tests and reviews work before release', 'pilot', 'test', 'review', 'lessons'),
          o('BME-3120.4', 'Keeps a risk register and plans responses', 'risk register', 'contingenc', 'mitigat'),
        ] },
        { code: 'BME-2240', title: 'Training and Development', credits: 3, level: 'introductory', liberalArts: false, discipline: 'management', outcomes: [
          o('BME-2240.1', 'Designs instruction for adult learners', 'train', 'teach', 'guide', 'instruct', 'workshop'),
          o('BME-2240.2', 'Analyses training needs', 'needs analysis', 'needs assessment', 'gap'),
          o('BME-2240.3', 'Evaluates the results of training', 'evaluat', 'feedback', 'measur', 'assess'),
          o('BME-2240.4', 'Writes job aids and procedures', 'guide', 'procedure', 'checklist', 'manual', 'wrote'),
        ] },
        { code: 'BME-3315', title: 'Nonprofit Fundraising', credits: 4, level: 'advanced', liberalArts: true, genEd: 'Social Sciences', discipline: 'nonprofit management', outcomes: [
          o('BME-3315.1', 'Plans a fundraising campaign', 'campaign', 'appeal', 'fundrais'),
          o('BME-3315.2', 'Cultivates and stewards donors', 'donor', 'steward', 'cultivat'),
          o('BME-3315.3', 'Writes grant proposals', 'grant', 'proposal'),
          o('BME-3315.4', 'Reports results to funders and boards', 'report', 'board', 'funder'),
        ] },
      ],
    },
    {
      id: 'HD-BA',
      name: 'BA, Human Development',
      level: 'undergraduate',
      courses: [
        { code: 'HD-3010', title: 'Early Childhood Curriculum', credits: 4, level: 'advanced', liberalArts: true, genEd: 'Social Sciences', discipline: 'early childhood education', outcomes: [
          o('HD-3010.1', 'Designs developmentally appropriate activities', 'activit', 'developmental', 'play', 'lesson'),
          o('HD-3010.2', 'Observes and documents children\'s learning', 'observ', 'document', 'portfolio', 'assess'),
          o('HD-3010.3', 'Works with families as partners', 'famil', 'parent', 'partner'),
          o('HD-3010.4', 'Adapts curriculum for children with different needs', 'adapt', 'inclus', 'special needs', 'individual'),
        ] },
        { code: 'HD-2020', title: 'Child Development', credits: 4, level: 'introductory', liberalArts: true, genEd: 'Social Sciences', discipline: 'early childhood education', outcomes: [
          o('HD-2020.1', 'Explains stages of child development', 'stage', 'development', 'milestone'),
          o('HD-2020.2', 'Relates theory to observed behaviour', 'theory', 'piaget', 'vygotsky', 'behavio'),
          o('HD-2020.3', 'Recognises signs that a child needs support', 'sign', 'delay', 'refer', 'screen'),
        ] },
      ],
    },
    {
      id: 'PA-BS',
      name: 'BS, Public Affairs',
      level: 'undergraduate',
      courses: [
        { code: 'PA-3205', title: 'Emergency Management', credits: 4, level: 'advanced', liberalArts: false, discipline: 'public administration', outcomes: [
          o('PA-3205.1', 'Assesses hazards and community risk', 'hazard', 'risk', 'vulnerab'),
          o('PA-3205.2', 'Writes and exercises emergency plans', 'plan', 'drill', 'exercise', 'tabletop'),
          o('PA-3205.3', 'Coordinates agencies under an incident command system', 'incident command', 'coordinat', 'agenc'),
          o('PA-3205.4', 'Leads recovery and reviews after an event', 'recover', 'after-action', 'review', 'lessons'),
        ] },
        { code: 'PA-3410', title: 'Nonprofit Governance', credits: 4, level: 'advanced', liberalArts: true, genEd: 'Social Sciences', discipline: 'nonprofit management', outcomes: [
          o('PA-3410.1', 'Explains board roles and fiduciary duty', 'board', 'fiduciar', 'governance'),
          o('PA-3410.2', 'Reads and explains nonprofit financial statements', 'financial', 'audit', '990', 'statement'),
          o('PA-3410.3', 'Writes policy and bylaws', 'policy', 'policies', 'bylaw'),
        ] },
      ],
    },
  ],
};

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
