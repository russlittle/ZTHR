/**
 * The plant's levers that live in ordinary config: intent/factory/levers.json. Each lever has one home and a list of
 * the code that reads it, so mission control can show a lever's setting, what it changes and whether anything obeys it
 * yet. A value that is missing or out of range is replaced by the default and reported, never guessed at.
 *
 * Levers that are a person's (the daily budget, what agents may decide alone, stop-the-line and the required checks)
 * are not here: they live in signed acts and in control/, and mission control shows them read-only.
 */
export const LEVERS_FILE = 'intent/factory/levers.json';

export type Depth = 'quick' | 'standard' | 'deep';
export const DEPTHS: readonly Depth[] = ['quick', 'standard', 'deep'];

export interface Levers {
  /** Products in the order the plant works them, by slug; a product not listed comes after those listed. */
  readonly priority: readonly string[];
  /** Rounds of waking the seats in one drive of a workspace (intent agents drive). */
  readonly plant: { readonly rounds: number };
  /** The maturity loop: walk a design taking every default, find its friction edges; rounds per walk. */
  readonly maturityLoop: { readonly on: boolean; readonly rounds: number };
  /** The gap loop: what the floor found missing goes back as the next revision of the intent; rounds before a person. */
  readonly gapLoop: { readonly on: boolean; readonly rounds: number };
  /** How far R&D looks before the brief is handed on. */
  readonly research: { readonly depth: Depth };
}

export const DEFAULT_LEVERS: Levers = { priority: [], plant: { rounds: 5 }, maturityLoop: { on: true, rounds: 25 }, gapLoop: { on: true, rounds: 3 }, research: { depth: 'standard' } };

/** The limits a round count must sit within: a loop that runs zero rounds is off, and one past the limit runs away. */
export const ROUNDS = { plant: [1, 50], maturityLoop: [1, 100], gapLoop: [1, 10] } as const;

type R = Record<string, unknown>;

/** Parse levers.json's contents. Problems are listed; each bad value falls back to its default. */
export function parseLevers(raw: unknown): { levers: Levers; problems: string[] } {
  const problems: string[] = [];
  const d = (raw && typeof raw === 'object' ? raw : {}) as R;
  if (d['schema'] !== 'zthr-levers/1') problems.push('schema is not zthr-levers/1');
  const obj = (k: string): R => (d[k] && typeof d[k] === 'object' ? (d[k] as R) : {});
  const rounds = (k: keyof typeof ROUNDS, fallback: number): number => {
    const v = obj(k)['rounds'];
    const [lo, hi] = ROUNDS[k];
    if (v === undefined) return fallback;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) {
      problems.push(`${k}.rounds must be a whole number from ${lo} to ${hi}`);
      return fallback;
    }
    return v;
  };
  const on = (k: 'maturityLoop' | 'gapLoop', fallback: boolean): boolean => {
    const v = obj(k)['on'];
    if (v === undefined) return fallback;
    if (typeof v !== 'boolean') {
      problems.push(`${k}.on must be true or false`);
      return fallback;
    }
    return v;
  };
  let priority: string[] = [];
  if (d['priority'] !== undefined) {
    if (Array.isArray(d['priority']) && d['priority'].every((x) => typeof x === 'string' && x.length > 0)) priority = [...new Set(d['priority'] as string[])];
    else problems.push('priority must be a list of product slugs');
  }
  const depth = obj('research')['depth'];
  if (depth !== undefined && !DEPTHS.includes(depth as Depth)) problems.push(`research.depth must be one of ${DEPTHS.join(', ')}`);
  const D = DEFAULT_LEVERS;
  return {
    levers: {
      priority,
      plant: { rounds: rounds('plant', D.plant.rounds) },
      maturityLoop: { on: on('maturityLoop', D.maturityLoop.on), rounds: rounds('maturityLoop', D.maturityLoop.rounds) },
      gapLoop: { on: on('gapLoop', D.gapLoop.on), rounds: rounds('gapLoop', D.gapLoop.rounds) },
      research: { depth: DEPTHS.includes(depth as Depth) ? (depth as Depth) : D.research.depth },
    },
    problems,
  };
}

/** Where a product sits in the priority: its place in the list, or after every listed product. */
export const rank = (l: Levers, slug: string): number => {
  const i = l.priority.indexOf(slug);
  return i < 0 ? l.priority.length : i;
};

/**
 * The code that obeys each lever, from the repository root. A test reads each file and fails unless it reads the
 * lever, so this list cannot claim a reader that does not read.
 */
export const READERS: Readonly<Record<keyof Levers, readonly string[]>> = {
  priority: ['intent/src/console/mission-data.ts'],
  plant: ['intent/src/agents/cli.ts'],
  maturityLoop: ['intent/src/cli.ts'],
  gapLoop: [],
  research: [],
};
