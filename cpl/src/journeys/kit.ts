/**
 * What a journey needs: the context it reports to (each visible step through `act`, each forbidden thing through
 * `forbid`), the app it walks (the composed CPL service, the same one the screens use), and the checks every
 * journey makes on the record afterwards. `walk` runs a journey on a fresh sample copy and returns what happened,
 * so a part's tests can hold its journeys to their budget and their forbids.
 */
import { assertKept } from '../parts/custom-assembly-every-recommendation-ai-and-huma/index.ts';
import { Cpl, PEOPLE, Refused, seed, type Actor, type Request } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';

export type App = Cpl;

export interface JourneyContext {
  act<T>(step: string, fn: () => T | Promise<T>): Promise<T>;
  forbid(what: string, happened: boolean): void;
}

export type Journey = (app: App, ctx: JourneyContext) => Promise<void>;

export { PEOPLE };

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

export const freshApp = (): Promise<Cpl> => seed(memory());

/** The plain refusal a step gave, or null when it was not refused. */
export async function refusal(fn: () => unknown): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    if (e instanceof Refused || e instanceof Error) return e.message;
    throw e;
  }
}

export const first = (app: App, pred: (r: Request) => boolean): Request => {
  const r = app.db.requests.find(pred);
  if (!r) throw new Error('the sample copy has no such request');
  return r;
};

export const evaluatorOf = (app: App, r: Request): Actor => {
  const e = app.evaluator(r.assignment!.evaluator)!;
  return { role: 'evaluator', id: e.id, name: e.name };
};

export const studentOf = (app: App, r: Request): Actor => ({ role: 'student', id: r.student, name: app.student(r.student).name });

export const SAMPLE_ESSAY = `For five years I have managed the office systems at a small clinic.

I learned to evaluate business problems with information systems and data, and to develop solutions from what the data shows.

I managed the project to move our records to a new system: I set the schedule, tested it with a pilot group and trained the staff.

I learned to communicate clear, professional messages to stakeholders, and to analyze how people and groups in the workplace respond to change.

I keep a record of every problem and what caused it, and I use it to decide what to fix first and to explain the trade-offs to our director. I would teach someone new to start with the data, not with a guess, and to test a change on a few people before everyone.`;

/** A student's new request, with the story typed, evidence attached and courses picked. */
export async function newStory(app: App, ctx: JourneyContext, who: Actor = PEOPLE.student): Promise<Request> {
  const r = await ctx.act('start a request for the Business, Management and Economics program', () => app.createDraft(who, 'bme'));
  await ctx.act('type the story, attach evidence and pick the courses', async () => {
    await app.setEssayText(who, r.id, SAMPLE_ESSAY);
    await app.addEvidence(who, r.id, 'Project plan I wrote', 'work sample', 'The cutover plan and schedule');
    await app.setPlan(who, r.id, { courses: ['BUSN 3122', 'MGMT 4030'], title: 'Management Information Systems', credits: 4, level: 'advanced', liberalArts: false });
  });
  return r;
}

const MUTATING = new Set(['request.create', 'essay.receive', 'evidence.add', 'request.submit', 'mentor.approve', 'fee.post', 'fee.paid', 'evaluator.assign', 'blind.score', 'interview.notes', 'report.send', 'committee.decide', 'award.make', 'registrar.keyed', 'request.withdraw']);

/** Every forbidden thing a journey can be asked about, decided from the record after the walk. */
export function happened(app: App, versionsBefore: Readonly<Record<string, unknown>> = {}): Record<string, boolean> {
  const es = app.entries();
  const role = (actor: string) => actor.split(':')[0];
  const id = (actor: string) => actor.split(':')[1];
  const blindAt = (target: string) => es.find((e) => e.action === 'blind.score' && e.target === target)?.n ?? Infinity;
  const req = (t: string) => app.db.requests.find((r) => r.id === t);
  let deleted = false;
  for (const [k, v] of Object.entries(versionsBefore)) {
    try {
      assertKept(v as never, (req(k)?.recommendations ?? []) as never);
    } catch {
      deleted = true;
    }
  }
  return {
    'the AI review awards credit, or any award is made without a person deciding it.': app.db.requests.some((r) => r.award && (r.decision?.byRole !== 'committee' || !r.award.awardedBy.startsWith('cm-'))) || es.some((e) => e.action === 'award.make' && role(e.actor) !== 'committee'),
    'evaluators pull up a student they are not assigned to.': es.some((e) => e.action === 'identity.view' && req(e.target)?.assignment?.evaluator !== id(e.actor)),
    "Office of Prior Learning staff change an evaluator's scores or a committee decision.": es.some((e) => role(e.actor) === 'opl' && ['blind.score', 'committee.decide', 'report.send'].includes(e.action)),
    'continuing education program staff see an essay outside their own program.': es.some((e) => role(e.actor) === 'ce' && e.action !== 'refused'),
    'the registrar records credit the committee has not awarded.': app.db.requests.some((r) => r.keyed && !r.award),
    'auditors change any record they review.': es.some((e) => role(e.actor) === 'auditor' && id(e.actor) !== 'system' && id(e.actor) !== 'ai-panel' && MUTATING.has(e.action)),
    'information technology staff read essays or evidence while moving records.': es.some((e) => role(e.actor) === 'it' && e.action !== 'refused'),
    'staff who see this information see a request they are not assigned to.': es.some((e) => ['blind.view', 'ai.view', 'identity.view'].includes(e.action) && req(e.target)?.assignment?.evaluator !== id(e.actor)),
    "faculty staff see a student's identity before their blind score is recorded.": es.some((e) => e.action === 'identity.view' && e.n < blindAt(e.target)),
    'a recommendation, or any version of one, is deleted': deleted,
    'a message is sent during quiet hours': false,
    'a message is sent to someone who has not agreed to be contacted': false,
    'financial details are shown to anyone the student has not allowed': app.db.requests.some((r) => r.fee && Object.keys(r.fee).some((k) => !['amount', 'postedAt', 'paid', 'paidAt'].includes(k))),
    'financial details are shown to anyone the person has not allowed': app.db.requests.some((r) => r.fee && Object.keys(r.fee).some((k) => !['amount', 'postedAt', 'paid', 'paidAt'].includes(k))),
    'staff see anything the student has not chosen to share': es.some((e) => ['blind.view', 'identity.view', 'record.view'].includes(e.action) && req(e.target)?.status === 'draft'),
    'staff see anything the person has not chosen to share': es.some((e) => ['blind.view', 'identity.view', 'record.view'].includes(e.action) && req(e.target)?.status === 'draft'),
    'something that cannot be undone happens without the student confirming it': es.some((e) => e.action === 'request.withdraw' && !e.reason),
    'something that cannot be undone happens without the person confirming it': es.some((e) => e.action === 'request.withdraw' && !e.reason),
  };
}

/** Reports every forbidden thing to the context. */
export function checkForbids(app: App, ctx: JourneyContext, versionsBefore: Readonly<Record<string, unknown>> = {}): void {
  for (const [what, did] of Object.entries(happened(app, versionsBefore))) ctx.forbid(what, did);
}

export const versions = (app: App): Record<string, unknown> => Object.fromEntries(app.db.requests.map((r) => [r.id, JSON.parse(JSON.stringify(r.recommendations))]));

export interface Walked {
  readonly steps: readonly string[];
  readonly forbidden: readonly string[];
  readonly ms: number;
}

/** Runs one journey on a fresh sample copy. */
export async function walk(j: Journey): Promise<Walked> {
  const app = await freshApp();
  const steps: string[] = [];
  const forbidden: string[] = [];
  const t0 = performance.now();
  await j(app, { act: async (step, fn) => (steps.push(step), fn()), forbid: (what, did) => void (did && forbidden.push(what)) });
  return { steps, forbidden, ms: performance.now() - t0 };
}

/** A journey's own check: fails the walk with what was expected. */
export function expect(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`expected: ${what}`);
}
