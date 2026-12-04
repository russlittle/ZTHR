/**
 * The structural diff: two independent readings of the same intent, compared field by field. What both say is
 * kept; every difference becomes one question showing both readings. No model judges whether they agree.
 */
import { rangeOf } from './tolerance.ts';
import type { Consequence, Question, Reading, Slot, Statement } from './frame.ts';

const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'for', 'in', 'on', 'is', 'are', 'be', 'it', 'that', 'their', 'they', 'with', 'so', 'not', 'get', 'getting']);

/** The words that carry meaning, for comparing two phrasings deterministically. */
export function words(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/(\w)-(\w)/g, '$1$2')
      .replace(/[^a-z0-9$%\s]/g, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/(ing|ed|es|s)$/, ''))
      .filter((w) => w && !STOP.has(w)),
  );
}

/** Two phrasings agree when most of their meaning-carrying words are shared. */
export function same(a: string, b: string, threshold = 0.6): boolean {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 && y.size === 0) return true;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared += 1;
  return shared / Math.max(x.size, y.size) >= threshold;
}

const WEIGHT: Record<Slot, Consequence> = {
  problem: 'high',
  why: 'high',
  outcome: 'high',
  measures: 'high',
  constraints: 'high',
  people: 'medium',
  nonGoals: 'medium',
  prerequisites: 'medium',
  implications: 'medium',
  assumptions: 'low',
};

const PROTECTS: Record<Slot, string> = {
  problem: 'building the right thing at all',
  why: 'choosing between ways of meeting it',
  outcome: 'what counts as done',
  measures: 'how anyone will know it worked',
  constraints: 'what must always or never happen',
  people: 'who it is built for, and who else it reaches',
  nonGoals: 'what is left out on purpose',
  prerequisites: 'what must exist first',
  implications: 'who and what else it affects',
  assumptions: 'what is taken as given',
};

export interface DiffResult {
  readonly agreed: Statement[];
  readonly questions: Question[];
}

/** Compare two readings from different families. Families must differ, or there is nothing independent to compare. */
export function diffReadings(a: Reading, b: Reading): DiffResult {
  if (a.family === b.family) throw new Error(`both readings are from ${a.family}; two families are required`);
  const families = [a.family, b.family];
  const agreed: Statement[] = [];
  const questions: Question[] = [];
  let n = 0;
  // Where the readings split, each family's answer is shown beside the other, and the fuller one is recommended:
  // it keeps more of what the person said, and pressing on with it never loses a part of their meaning.
  const fuller = (x: string, y: string) => (words(y).size > words(x).size ? y : x);
  const split = (x: string, y: string) => ({ picks: [fuller(x, y)], why: `The readings differ: ${a.family} says one thing, ${b.family} another. The fuller one is recommended, as it keeps more of what you said; pick the other if that is what you meant.`, from: { [x]: [a.family], [y]: [b.family] } });
  // A tolerance the readings disagree on: the stricter is recommended. It can be loosened on evidence; a loose one hides failure.
  const stricter = (x: string, y: string) => {
    const r = (t: string) => rangeOf(t);
    const [p, q] = [r(x), r(y)];
    if (p.kind === 'rate' && q.kind === 'rate') return q.min > p.min ? y : x;
    if (p.kind === 'time' && q.kind === 'time') return q.maxMs < p.maxMs ? y : x;
    if (p.kind === 'count' && q.kind === 'count') return q.max < p.max ? y : x;
    return p.kind === 'unread' && q.kind !== 'unread' ? y : x;
  };
  const strict = (x: string, y: string) => ({ picks: [stricter(x, y)], why: `The readings differ: ${a.family} says one thing, ${b.family} another. The stricter is recommended, since it can be loosened once there is evidence and a loose one hides failure.`, from: { [x]: [a.family], [y]: [b.family] } });
  // Items only one reading found were still found in the person's words: keeping them is the expected answer.
  const keepAll = (xs: readonly string[], said: Record<string, string[]>) => ({ picks: [...xs], why: 'Each was found in your words by one of the two readings; which one is shown beside it. They are kept unless you untick one that is wrong.', from: said });
  const ask = (slot: Slot, text: string, choices: string[]) => questions.push({ id: `D${++n}`, origin: 'diff', slot, text, choices, protects: PROTECTS[slot], consequence: WEIGHT[slot], ...(choices.length === 2 ? { suggest: split(choices[0]!, choices[1]!) } : {}) });
  const keep = (slot: Slot, text: string, tolerance?: string) =>
    agreed.push({ id: `P${agreed.length + 1}`, slot, text, state: 'assumed', supplied: { kind: 'parse', families }, ...(tolerance === undefined ? {} : { tolerance }) });

  const single = (slot: Slot, x: string, y: string, ask_: string) => {
    if (!x.trim() && !y.trim()) return;
    if (same(x, y)) keep(slot, x.trim() ? x : y);
    else ask(slot, ask_, [x, y].filter((s) => s.trim()));
  };
  single('problem', a.problem, b.problem, 'Which of these is the problem you want solved?');
  single('why', a.why, b.why, 'What are you ultimately trying to achieve?');

  // Items only one reading found are asked together, one tap each, rather than one question per item.
  const lists = (slot: Slot, xs: readonly string[], ys: readonly string[], noun: string) => {
    const used = new Set<number>();
    const only: string[] = [];
    const said: Record<string, string[]> = {};
    for (const x of xs) {
      const j = ys.findIndex((y, k) => !used.has(k) && same(x, y));
      if (j >= 0) {
        used.add(j);
        keep(slot, x);
      } else {
        only.push(x);
        said[x] = [a.family];
      }
    }
    ys.forEach((y, k) => {
      if (!used.has(k)) {
        only.push(y);
        said[y] = [b.family];
      }
    });
    if (only.length)
      questions.push({ id: `D${++n}`, origin: 'diff', slot, text: `Which of these are ${noun}? Pick any that apply.`, choices: only, answer: { kind: 'multi', options: only, other: true }, protects: PROTECTS[slot], consequence: WEIGHT[slot], suggest: keepAll(only, said) });
  };
  lists('outcome', a.outcomes, b.outcomes, 'outcomes');
  lists('constraints', a.constraints, b.constraints, 'things that must always or never happen');
  lists('nonGoals', a.nonGoals, b.nonGoals, 'things deliberately left out');
  lists(
    'people',
    a.people.map((p) => `${p.name} (${p.side === 'primary' ? 'who it is for' : 'on the other side'})`),
    b.people.map((p) => `${p.name} (${p.side === 'primary' ? 'who it is for' : 'on the other side'})`),
    'people involved',
  );

  // Measures agree when they measure the same thing; a differing tolerance is its own question.
  const used = new Set<number>();
  const onlyMeasures: string[] = [];
  const measuredBy: Record<string, string[]> = {};
  for (const m of a.measures) {
    const j = b.measures.findIndex((y, k) => !used.has(k) && same(m.text, y.text));
    if (j < 0) {
      onlyMeasures.push(`${m.text} (${m.tolerance})`);
      measuredBy[`${m.text} (${m.tolerance})`] = [a.family];
      continue;
    }
    used.add(j);
    const other = b.measures[j]!;
    if (same(m.tolerance, other.tolerance, 0.99)) keep('measures', m.text, m.tolerance);
    else questions.push({ id: `D${++n}`, origin: 'diff', slot: 'measures', text: `How strict should "${m.text}" be?`, choices: [m.tolerance, other.tolerance], tolerates: m.text, protects: PROTECTS.measures, consequence: WEIGHT.measures, suggest: strict(m.tolerance, other.tolerance) });
  }
  b.measures.forEach((m, k) => {
    if (!used.has(k)) {
      onlyMeasures.push(`${m.text} (${m.tolerance})`);
      measuredBy[`${m.text} (${m.tolerance})`] = [b.family];
    }
  });
  if (onlyMeasures.length)
    questions.push({ id: `D${++n}`, origin: 'diff', slot: 'measures', text: 'Which of these should measure success? Pick any that apply.', choices: onlyMeasures, answer: { kind: 'multi', options: onlyMeasures, other: true }, protects: PROTECTS.measures, consequence: WEIGHT.measures, suggest: keepAll(onlyMeasures, measuredBy) });

  return { agreed, questions };
}

/** What a reading says in one slot, in the words a diff question offers as its choices. */
function said(r: Reading, q: Question): string[] {
  switch (q.slot) {
    case 'problem':
      return [r.problem];
    case 'why':
      return [r.why];
    case 'outcome':
      return [...r.outcomes];
    case 'constraints':
      return [...r.constraints];
    case 'nonGoals':
      return [...r.nonGoals];
    case 'people':
      return r.people.map((p) => `${p.name} (${p.side === 'primary' ? 'who it is for' : 'on the other side'})`);
    case 'measures':
      return q.tolerates !== undefined ? r.measures.filter((m) => same(m.text, q.tolerates!)).map((m) => m.tolerance) : r.measures.map((m) => `${m.text} (${m.tolerance})`);
    default:
      return [];
  }
}

/**
 * The synthesis across every further family: each reading past the first two is a vote on the questions their diff
 * raised. Each option shows every family whose reading gave it. Where a choice of one has a clear majority, the
 * majority is recommended and says so; it is still only a recommendation, and a tie recommends nothing new. Still no
 * model judges: a vote is the same word-overlap test the diff itself uses.
 */
export function corroborate(questions: readonly Question[], further: readonly Reading[]): Question[] {
  if (!further.length) return [...questions];
  return questions.map((q) => {
    if (q.origin !== 'diff' || !q.choices?.length || !q.suggest) return q;
    const from: Record<string, string[]> = {};
    for (const c of q.choices) from[c] = [...(q.suggest.from?.[c] ?? [])];
    for (const r of further) {
      const words_ = said(r, q);
      for (const c of q.choices) if (words_.some((w) => w.trim() && same(c, w)) && !from[c]!.includes(r.family)) from[c]!.push(r.family);
    }
    // The diff always compares two families; every further reading is one more.
    const all = 2 + further.length;
    if (q.answer?.kind === 'multi') return { ...q, suggest: { ...q.suggest, from, why: `${q.suggest.why} ${all} families read your words; beside each is every one that found it.` } };
    const ranked_ = q.choices.map((c) => ({ c, n: from[c]!.length })).sort((x, y) => y.n - x.n);
    const top = ranked_[0]!;
    const next = ranked_[1]?.n ?? 0;
    if (top.n > next && top.n >= 2) return { ...q, suggest: { picks: [top.c], why: `${top.n} of ${all} families read it this way (${from[top.c]!.join(', ')}). The majority is recommended; pick another if that is what you meant.`, from } };
    return { ...q, suggest: { ...q.suggest, from } };
  });
}
