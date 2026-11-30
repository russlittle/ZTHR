/**
 * The hire belongs to the product, not to any one feature: what job the product is hired for, how anyone would
 * know it is doing a good job, and what at the end of the year makes it a good hire. The questions are Clayton M.
 * Christensen's jobs-to-be-done questions (Christensen, Hall, Dillon and Duncan, Competing Against Luck,
 * HarperBusiness, 2016).
 *
 * Every answer arrives drafted. A product line sets its hire once and each product starts from it; with nothing
 * chosen, the recommended picks are taken, and they are written so that the product they start passes: each job
 * is the line's own end put as work, and each measure carries its tolerance, so none of them leaves a question open.
 */

export interface HireAnswers {
  /** Which drafted job and measures were picked, by id, and any the person wrote themselves. */
  readonly job: readonly string[];
  readonly good: readonly string[];
  readonly own?: { readonly job?: readonly string[]; readonly good?: readonly string[] };
}

export interface HireOption {
  readonly id: string;
  readonly text: string;
  /** Where the draft comes from, shown beside it. */
  readonly from: string;
}

export interface HireDraft {
  readonly job: { readonly options: readonly HireOption[]; readonly recommended: readonly string[] };
  readonly good: { readonly options: readonly HireOption[]; readonly recommended: readonly string[] };
  /** The end of the year is the line's end in mind: there is one, and it is not picked again here. */
  readonly year: string | null;
}

export const HIRE_LABELS = {
  job: 'The job I am hiring this for',
  good: 'I would know it is doing a good job when',
  year: 'At the end of the year it was a good hire if',
} as const;

/** No more than five to choose from: past that, choosing is work. */
export const MAX_OPTIONS = 5;

const clean = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.;:,\s]+$/, '');
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/** The drafts for a line or product: who it serves and to what end. Empty inputs still give answers that stand. */
export function draftHire(serves: string, end: string): HireDraft {
  const who = clean(serves) || 'the people it serves';
  const to = clean(end);
  const job: HireOption[] = [
    { id: 'progress', text: to ? `help ${who} get to this: ${lower(to)}` : `help ${who} do what they came to do`, from: to ? "the line's end in mind" : 'who the line serves' },
    { id: 'replace', text: 'replace the way it is done today with one people choose to use', from: 'the usual job a new product is hired for' },
    { id: 'staff', text: 'take routine work off staff, so their time goes to people', from: 'the usual job a service product is hired for' },
    { id: 'fair', text: 'make every decision traceable, so it can be explained and checked', from: 'the usual job where decisions affect people' },
  ];
  const good: HireOption[] = [
    { id: 'unaided', text: `${who} finish what they came to do without asking for help (nine times in ten)`, from: 'the usual first measure: the job gets done' },
    { id: 'chosen', text: 'people use it instead of the old way once both are open to them (nine times in ten)', from: 'the usual adoption measure' },
    { id: 'faster', text: 'the work takes less time than it does today (less than today)', from: 'the usual measure against the way it is done now' },
    { id: 'nofix', text: "no one has to correct its work by hand (no more than one in a hundred)", from: 'the usual quality measure' },
    { id: 'explained', text: 'every decision it records can be explained from its record (every time)', from: 'the usual measure where decisions affect people' },
  ];
  return {
    job: { options: job.slice(0, MAX_OPTIONS), recommended: ['progress'] },
    good: { options: good.slice(0, MAX_OPTIONS), recommended: ['unaided', 'chosen', 'nofix'] },
    year: to || null,
  };
}

/** The recommended answers, as a line or product takes them when nothing else is chosen. */
export const recommendedHire = (d: HireDraft): HireAnswers => ({ job: d.job.recommended, good: d.good.recommended });

/** The answers as the person's own labelled lines, in the order the questions are asked. */
export function hireLines(d: HireDraft, a: HireAnswers = recommendedHire(d)): string[] {
  const pick = (opts: readonly HireOption[], ids: readonly string[]) => opts.filter((o) => ids.includes(o.id)).map((o) => o.text);
  // An answer left empty takes the recommended one: the hire is never left without a job or a measure.
  const answer = (opts: readonly HireOption[], ids: readonly string[], own: readonly string[] | undefined, rec: readonly string[]) => {
    const got = [...pick(opts, ids), ...(own ?? []).map(clean).filter(Boolean)];
    return got.length ? got : pick(opts, rec);
  };
  const jobs = answer(d.job.options, a.job, a.own?.job, d.job.recommended);
  const goods = answer(d.good.options, a.good, a.own?.good, d.good.recommended);
  return [
    ...jobs.map((t) => `${HIRE_LABELS.job}: ${t}`),
    ...goods.map((t) => `${HIRE_LABELS.good}: ${t}`),
    ...(d.year ? [`${HIRE_LABELS.year}: ${d.year}`] : []),
  ];
}

const SECTION = /^##\s+The hire\s*$/im;

/**
 * Words with the product's hire in its own section, replacing one already there. The end in mind stays where it
 * is: when the hire carries the year-end answer, a separate end-in-mind section would say it twice, so the hire's
 * year-end line is left out while that section is present.
 */
export function withHire(words: string, lines: readonly string[]): string {
  const hasEnd = /^##\s+the end in mind\s*$/im.test(words);
  const body = lines.filter((l) => !(hasEnd && l.startsWith(`${HIRE_LABELS.year}:`)));
  const block = `## The hire\n\n${body.join('\n')}\n`;
  const m = SECTION.exec(words);
  if (m) {
    const rest = words.slice(m.index + m[0].length);
    const next = /^##\s+/m.exec(rest.replace(/^\n+/, ''));
    const lead = rest.length - rest.replace(/^\n+/, '').length;
    const tail = next ? rest.slice(lead + next.index) : '';
    return `${words.slice(0, m.index)}${block}${tail ? `\n${tail}` : ''}`;
  }
  const at = /^##\s+what it should do\s*$/im.exec(words);
  if (at) return `${words.slice(0, at.index)}${block}\n${words.slice(at.index)}`;
  return `${words.replace(/\s*$/, '')}\n\n${block}`;
}
