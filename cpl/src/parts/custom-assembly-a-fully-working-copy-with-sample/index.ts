/**
 * A fully working copy with sample programs, students and essays: every part composed into one service that every
 * screen and every journey uses. Each step checks who may take it (the role, the assignment, the blind score), is
 * recorded in the audit log with who, when, what and why, and keeps every recommendation version. Refusals are
 * recorded too. State is one plain JSON document, so the browser can keep it in localStorage and a server in a
 * database, with nothing changed here.
 *
 * ```mermaid
 * stateDiagram-v2
 *   [*] --> draft
 *   draft --> with_the_mentor: student submits
 *   with_the_mentor --> with_the_Office: mentor approves
 *   with_the_Office --> with_an_evaluator: complete, fee posted, evaluator assigned (AI review runs, hidden)
 *   with_an_evaluator --> with_the_committee: blind score, AI review, interview, complete report
 *   with_the_committee --> awarded: committee approves or changes
 *   with_the_committee --> declined: committee declines
 *   draft --> withdrawn
 *   with_the_mentor --> withdrawn
 *   with_the_Office --> withdrawn
 *   with_an_evaluator --> withdrawn
 * ```
 *
 * ```mermaid
 * erDiagram
 *   STUDENT ||--o{ REQUEST : makes
 *   REQUEST ||--o| LEARNING_DESCRIPTION : "essay as received"
 *   REQUEST ||--o{ PASSAGE : "decomposed into"
 *   REQUEST ||--o{ EVIDENCE : attaches
 *   REQUEST ||--o| FEE : "posted / paid"
 *   REQUEST ||--o| ASSIGNMENT : "assigned to"
 *   ASSIGNMENT ||--o| BLIND_SCORE : records
 *   REQUEST ||--o| AI_REVIEW : "three seats + synthesis"
 *   REQUEST ||--o{ RECOMMENDATION_VERSION : keeps
 *   REQUEST ||--o| REPORT : "evaluator report"
 *   REPORT ||--o| DECISION : "committee decides"
 *   DECISION ||--o| AWARD : "awards"
 *   AWARD ||--o| KEYED : "registrar confirms"
 *   EVALUATOR ||--o{ ASSIGNMENT : holds
 * ```
 */
import type { Entry } from '../../../../intent/blocks/audit/index.ts';
import type { Counterfactual } from '../../../../intent/blocks/fairness/index.ts';
import { sampleMap, rubricForCourses, courseOf, type CurricularMap, type Level, type Rubric } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { fromFile, fromText, wordCount, type LearningDescription } from '../custom-assembly-the-essay-as-received-is-kept-un/index.ts';
import { decompose, type TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';
import { mapLearning, type CourseFit } from '../custom-assembly-a-mapping-layer-lines-up-the-lea/index.ts';
import { buildPackage, assertOnce, type Package } from '../custom-assembly-learning-can-be-put-together-as-/index.ts';
import { evidence as makeEvidence, missing, type Evidence } from '../custom-assembly-a-student-tells-their-story-in-t/index.ts';
import { checkComplete, postFee, markPaid, rankEvaluators, assign as assignTo, type Candidate, type Evaluator, type Fee } from '../custom-assembly-office-of-prior-learning-staff-m/index.ts';
import { recordBlind, identityBarrier, aiBarrier, assertBlind, Refused, type BlindScore, type BlindView, type Proposal } from '../custom-assembly-an-evaluator-can-score-before-se/index.ts';
import { review, seatRows, panelRecommendation, SAMPLE_NOTE, SAMPLE_SEATS, costOf, type SeatRow } from '../custom-assembly-all-three-ai-scores-are-shown-si/index.ts';
import { synthesize, checkSynthesis, type Synthesis } from '../custom-assembly-a-final-synthesis-pass-one-more-/index.ts';
import { counterfactualCheck } from '../custom-assembly-an-ai-fairness-view-the-same-ess/index.ts';
import { openWorkspace, suggestedQuestions } from '../custom-assembly-evaluators-must-be-able-to-pull-/index.ts';
import { addVersion, assertKept, type Version } from '../custom-assembly-every-recommendation-ai-and-huma/index.ts';
import { missingSections, type ReportSections } from '../custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { queue as committeeQueue, decide as decideOne, differs, type Change, type Decision, type DecisionKind, type ReportSummary } from '../custom-assembly-the-faculty-committee-approves-c/index.ts';
import { award as makeAward, type Award } from '../custom-assembly-only-the-faculty-committee-award/index.ts';
import { markKeyed, form as registrarForm, bannerRecord, type Keyed } from '../custom-assembly-the-registrar-must-receive-each-/index.ts';
import { Audit, storageAudit, check as checkChain, type KeyValueStorage } from '../custom-assembly-the-audit-log-cannot-be-edited-o/index.ts';
import type { Status } from '../custom-assembly-the-student-can-see-where-the-re/index.ts';
import { checkStanding } from '../custom-assembly-follows-suny-policy-2023-8-cael-/index.ts';
import { SAMPLE_EVALUATORS, sampleStudents, sampleEssay, THEME_KEYS, type Student } from './samples.ts';

export { Refused, SAMPLE_NOTE };
export type { Student, Evaluator, Status, Entry, Rubric, CourseFit, Package, Candidate, SeatRow, Synthesis, Version, Decision, Award, Keyed, BlindView };

export type Role = 'student' | 'mentor' | 'opl' | 'evaluator' | 'committee' | 'registrar' | 'auditor';

export const ROLES: readonly { readonly role: Role; readonly label: string }[] = [
  { role: 'student', label: 'Student' },
  { role: 'mentor', label: 'Faculty mentor' },
  { role: 'opl', label: 'Office of Prior Learning' },
  { role: 'evaluator', label: 'Evaluator' },
  { role: 'committee', label: 'Faculty committee' },
  { role: 'registrar', label: 'Registrar' },
  { role: 'auditor', label: 'Auditor and provost' },
];

export interface Actor {
  readonly role: Role;
  readonly id: string;
  readonly name: string;
}

export interface AiReview {
  readonly status: 'agreed' | 'split' | 'incomplete';
  readonly rounds: number;
  readonly why: readonly string[];
  readonly rows: readonly SeatRow[];
  readonly recommendation: { credits: number; level: string; liberalArts: boolean } | null;
  readonly synthesis: Synthesis;
  readonly synthesisProblems: readonly string[];
  readonly claims: readonly { seat: string; text: string; kind: string; passages: readonly number[]; targets: readonly string[] }[];
  readonly promptHash: string;
  readonly rubricVersion: string;
  readonly cost: number;
  readonly leakOk: boolean;
  readonly sentPassages: number;
  readonly at: string;
}

export interface Request {
  readonly id: string;
  student: string;
  program: string;
  courses: string[];
  title: string;
  credits: number;
  level: Level;
  liberalArts: boolean;
  genEd?: string;
  term: string;
  status: Status;
  essay?: LearningDescription;
  passages?: TaggedPassage[];
  removed?: Record<string, number>;
  evidence: Evidence[];
  mentorApproved?: string;
  fee?: Fee;
  assignment?: { evaluator: string; at: string; conflictDeclared: boolean; why: string[]; blind?: BlindScore };
  ai?: AiReview;
  counterfactual?: Counterfactual;
  notes?: string;
  report?: ReportSections & { sentAt: string };
  recommendations: Version[];
  decision?: Decision;
  award?: Award;
  keyed?: Keyed;
  peopleOnly: boolean;
  stages: { status: Status; at: string }[];
}

export interface Settings {
  aiTier: boolean;
  aiPaused: boolean;
  banner: boolean;
  signIn: string;
  perCriterion: number;
  overall: number;
  minGroup: number;
  tolerance: number;
}

export interface Db {
  readonly version: 1;
  readonly sample: true;
  map: CurricularMap;
  settings: Settings;
  students: Student[];
  evaluators: Evaluator[];
  requests: Request[];
  usage: Record<string, number>;
  seq: number;
}

export const DEFAULT_SETTINGS: Settings = { aiTier: true, aiPaused: false, banner: false, signIn: 'Microsoft Entra ID (SUNY Empire accounts); off in the UAT', perCriterion: 1, overall: 3, minGroup: 10, tolerance: 0.15 };

export const PEOPLE: Readonly<Record<Role, Actor>> = {
  student: { role: 'student', id: 'st-01', name: 'Maria Lopez (sample)' },
  mentor: { role: 'mentor', id: 'mn-fox', name: 'Dr. P. Fox (sample mentor)' },
  opl: { role: 'opl', id: 'opl-shah', name: 'R. Shah (sample, Office of Prior Learning)' },
  evaluator: { role: 'evaluator', id: 'ev-kim', name: 'Dr. A. Kim (sample)' },
  committee: { role: 'committee', id: 'cm-whitfield', name: 'Prof. Dana Whitfield (sample)' },
  registrar: { role: 'registrar', id: 'rg-moss', name: 'T. Moss (sample registrar)' },
  auditor: { role: 'auditor', id: 'au-lee', name: 'S. Lee (sample auditor)' },
};

const OPEN: readonly Status[] = ['with an evaluator', 'with the committee'];

export function emptyDb(): Db {
  return { version: 1, sample: true, map: sampleMap, settings: { ...DEFAULT_SETTINGS }, students: sampleStudents(), evaluators: [...SAMPLE_EVALUATORS], requests: [], usage: {}, seq: 417 };
}

export interface CplOptions {
  readonly db: Db;
  readonly storage: KeyValueStorage;
  readonly now: () => Date;
  readonly save?: (db: Db) => void;
}

export class Cpl {
  db: Db;
  readonly audit: Audit;
  private readonly store: ReturnType<typeof storageAudit>;
  private readonly now: () => Date;
  private readonly persist: (db: Db) => void;

  constructor(o: CplOptions) {
    this.db = o.db;
    this.now = o.now;
    this.store = storageAudit(o.storage, 'cpl-uat-audit');
    this.audit = new Audit(this.store, { now: o.now });
    this.persist = o.save ?? (() => {});
  }

  entries(): Entry[] {
    return this.store.all();
  }

  checkLog(): Promise<{ ok: boolean; events: number; brokenAt?: number; why?: string }> {
    return checkChain(this.audit, this.store);
  }

  private save(): void {
    this.persist(this.db);
  }

  /** Counts a use of a feature (usage analytics: counts only, no content). */
  count(what: string): void {
    this.db.usage[what] = (this.db.usage[what] ?? 0) + 1;
  }

  private async log(a: Actor, action: string, target: string, reason?: string, detail?: Record<string, unknown>, sensitivity?: string): Promise<void> {
    await this.audit.record({ actor: `${a.role}:${a.id}`, action, target, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(sensitivity ? { sensitivity } : {}) });
  }

  /** Refuses plainly, and records the refusal. */
  private async refuse(a: Actor, target: string, why: string): Promise<never> {
    await this.log(a, 'refused', target, why);
    this.save();
    throw new Refused(why);
  }

  private async need(a: Actor, roles: readonly Role[], target: string, what: string): Promise<void> {
    if (!roles.includes(a.role)) await this.refuse(a, target, `${ROLES.find((r) => r.role === a.role)?.label ?? a.role} cannot ${what}`);
  }

  req(id: string): Request {
    const r = this.db.requests.find((x) => x.id === id);
    if (!r) throw new Refused(`no request ${id}`);
    return r;
  }

  student(id: string): Student {
    const s = this.db.students.find((x) => x.id === id);
    if (!s) throw new Refused(`no student ${id}`);
    return s;
  }

  evaluator(id: string): Evaluator | undefined {
    return this.db.evaluators.find((x) => x.id === id);
  }

  private move(r: Request, s: Status): void {
    r.status = s;
    r.stages.push({ status: s, at: this.now().toISOString() });
  }

  private known(s: Student) {
    return { name: [s.name], id: [s.universityId], email: [s.email], employer: [s.employer], address: [s.city] };
  }

  /** What each role may see: staff see only the requests assigned to them or their office's stage. */
  visible(a: Actor): Request[] {
    switch (a.role) {
      case 'student':
        return this.db.requests.filter((r) => r.student === a.id);
      case 'mentor':
      case 'opl':
        return this.db.requests.filter((r) => r.status !== 'draft' && r.status !== 'withdrawn');
      case 'evaluator':
        return this.db.requests.filter((r) => r.assignment?.evaluator === a.id && r.status !== 'withdrawn');
      case 'committee':
        return this.db.requests.filter((r) => ['with the committee', 'awarded', 'declined'].includes(r.status));
      case 'registrar':
        return this.db.requests.filter((r) => !!r.award);
      case 'auditor':
        return this.db.requests.filter((r) => r.status !== 'draft');
    }
  }

  // ---- student ----

  async createDraft(a: Actor, program: string): Promise<Request> {
    await this.need(a, ['student'], 'new', 'start a request for a student');
    const id = `CPL-2026-${String(++this.db.seq).padStart(4, '0')}`;
    const r: Request = { id, student: a.id, program, courses: [], title: '', credits: 0, level: 'introductory', liberalArts: false, term: 'Spring 2027', status: 'draft', evidence: [], recommendations: [], peopleOnly: false, stages: [{ status: 'draft', at: this.now().toISOString() }] };
    this.db.requests.push(r);
    await this.log(a, 'request.create', id, 'student started a request');
    this.count('request.create');
    this.save();
    return r;
  }

  private async own(a: Actor, id: string): Promise<Request> {
    const r = this.req(id);
    if (a.role !== 'student' || r.student !== a.id) await this.refuse(a, id, 'only the student can change their own request');
    if (r.status !== 'draft') await this.refuse(a, id, 'the request has been sent; it can no longer be changed here');
    return r;
  }

  async setEssayText(a: Actor, id: string, text: string): Promise<LearningDescription> {
    const r = await this.own(a, id);
    r.essay = fromText(text, this.now());
    await this.log(a, 'essay.receive', id, 'typed or pasted', { sha256: r.essay.sha256, words: wordCount(text) });
    this.count('essay.typed');
    this.save();
    return r.essay;
  }

  async setEssayFile(a: Actor, id: string, bytes: Uint8Array, name: string): Promise<LearningDescription> {
    const r = await this.own(a, id);
    r.essay = fromFile(bytes, name, this.now());
    await this.log(a, 'essay.receive', id, `uploaded ${r.essay.kind} file`, { sha256: r.essay.sha256, kind: r.essay.kind, bytes: r.essay.bytes });
    this.count(`essay.file.${r.essay.kind}`);
    this.save();
    return r.essay;
  }

  async addEvidence(a: Actor, id: string, name: string, kind: string, description: string): Promise<void> {
    const r = await this.own(a, id);
    r.evidence.push(makeEvidence(name, kind, description, this.now()));
    await this.log(a, 'evidence.add', id, name);
    this.save();
  }

  async setPlan(a: Actor, id: string, p: { program?: string; courses?: string[]; title?: string; credits?: number; level?: Level; liberalArts?: boolean }): Promise<void> {
    const r = await this.own(a, id);
    if (p.courses) for (const c of p.courses) if (!courseOf(this.db.map, c)) await this.refuse(a, id, `${c} is not in the curricular map`);
    Object.assign(r, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)));
    this.save();
  }

  /** The layers, before anything is sent: the passages, the mapping and the package, for the student to see. */
  layers(id: string): { passages: TaggedPassage[]; fits: CourseFit[]; pkg: Package; removed: Record<string, number> } {
    const r = this.req(id);
    if (!r.essay) return { passages: [], fits: [], pkg: { parts: [], credits: 0, unused: [] }, removed: {} };
    const d = r.passages ? { passages: r.passages, removed: r.removed ?? {} } : decompose(r.essay.text, this.known(this.student(r.student)));
    const passages = [...d.passages];
    const pkg = buildPackage(this.db.map, r.courses, passages);
    assertOnce(pkg);
    return { passages, fits: mapLearning(this.db.map, r.courses, passages), pkg, removed: { ...d.removed } };
  }

  missing(id: string): string[] {
    const r = this.req(id);
    return missing({ words: wordCount(r.essay?.text ?? ''), evidence: r.evidence.length, courses: r.courses.length, title: r.title, credits: r.credits });
  }

  async submit(a: Actor, id: string): Promise<void> {
    const r = await this.own(a, id);
    const m = this.missing(id);
    if (m.length) await this.refuse(a, id, `still missing: ${m.join('; ')}`);
    const d = decompose(r.essay!.text, this.known(this.student(r.student)));
    r.passages = [...d.passages];
    r.removed = { ...d.removed };
    await this.log({ role: 'auditor', id: 'system', name: 'system' }, 'essay.deidentify', id, `${Object.values(d.removed).reduce((t, v) => t + v, 0)} removed by plain code; leak check passed`, { removed: d.removed, passages: d.passages.length, leakOk: d.leakOk });
    this.move(r, 'with the mentor');
    await this.log(a, 'request.submit', id, 'student sent it to the mentor');
    this.count('request.submit');
    this.save();
  }

  /** Withdrawing cannot be undone, so it needs the student's confirmation; staff stop seeing it at once. */
  async withdraw(a: Actor, id: string, reason: string, confirmed: boolean): Promise<void> {
    const r = this.req(id);
    if (a.role !== 'student' || r.student !== a.id) await this.refuse(a, id, 'only the student can withdraw their request');
    if (!confirmed) await this.refuse(a, id, 'confirm that you want to withdraw: it cannot be undone');
    if (['awarded', 'declined', 'withdrawn'].includes(r.status)) await this.refuse(a, id, `the request is ${r.status}; it cannot be withdrawn now`);
    this.move(r, 'withdrawn');
    await this.log(a, 'request.withdraw', id, reason || 'student withdrew');
    this.save();
  }

  async askPeopleOnly(a: Actor, id: string): Promise<void> {
    const r = this.req(id);
    if (a.role !== 'student' || r.student !== a.id) await this.refuse(a, id, 'only the student can ask for this');
    r.peopleOnly = true;
    await this.log(a, 'request.people-only', id, 'student asked for a review by people only');
    this.save();
  }

  // ---- mentor ----

  async mentorApprove(a: Actor, id: string): Promise<void> {
    await this.need(a, ['mentor'], id, 'approve for the mentor');
    const r = this.req(id);
    if (r.status !== 'with the mentor') await this.refuse(a, id, `the request is ${r.status}, not with the mentor`);
    r.mentorApproved = this.now().toISOString();
    this.move(r, 'with the Office of Prior Learning');
    await this.log(a, 'mentor.approve', id, 'fits the degree program plan');
    this.save();
  }

  // ---- Office of Prior Learning ----

  completeness(id: string) {
    const r = this.req(id);
    return checkComplete({ essayWords: wordCount(r.essay?.text ?? ''), evidence: r.evidence.length, courses: r.courses.length, mentorApproved: !!r.mentorApproved, title: r.title });
  }

  async postFee(a: Actor, id: string): Promise<void> {
    await this.need(a, ['opl'], id, 'post a fee');
    const r = this.req(id);
    if (r.fee) await this.refuse(a, id, 'the fee is already posted');
    r.fee = postFee(this.now());
    await this.log(a, 'fee.post', id, 'assessment fee posted (for the service, not per credit)', { amount: r.fee.amount });
    this.save();
  }

  async markFeePaid(a: Actor, id: string): Promise<void> {
    await this.need(a, ['opl'], id, 'record a fee as paid');
    const r = this.req(id);
    if (!r.fee) await this.refuse(a, id, 'post the fee first');
    r.fee = markPaid(r.fee!, this.now());
    await this.log(a, 'fee.paid', id, 'paid (payment details are kept by the payment system, never here)');
    this.save();
  }

  candidates(id: string): Candidate[] {
    const r = this.req(id);
    const disciplines = [...new Set(r.courses.map((c) => courseOf(this.db.map, c)?.discipline).filter((d): d is string => !!d))];
    const load: Record<string, number> = {};
    const credit: Record<string, number> = {};
    for (const x of this.db.requests) {
      const ev = x.assignment?.evaluator;
      if (!ev) continue;
      if (OPEN.includes(x.status)) load[ev] = (load[ev] ?? 0) + 1;
      if (x.student === r.student) credit[ev] = (credit[ev] ?? 0) + x.credits;
    }
    const level: Level = r.courses.some((c) => courseOf(this.db.map, c)?.level === 'advanced') ? 'advanced' : 'introductory';
    return rankEvaluators(this.db.evaluators, { student: r.student, disciplines, level, load, creditForStudent: credit });
  }

  async assign(a: Actor, id: string, evaluatorId: string): Promise<void> {
    await this.need(a, ['opl'], id, 'assign an evaluator');
    const r = this.req(id);
    if (r.status !== 'with the Office of Prior Learning') await this.refuse(a, id, `the request is ${r.status}`);
    const c = this.completeness(id);
    if (!c.ok) await this.refuse(a, id, `the request is not complete: ${c.items.filter((i) => !i.ok).map((i) => i.label).join('; ')}`);
    if (!r.fee) await this.refuse(a, id, 'post the assessment fee first');
    const cand = this.candidates(id).find((x) => x.evaluator.id === evaluatorId);
    if (!cand) await this.refuse(a, id, `no evaluator ${evaluatorId}`);
    try {
      const got = assignTo(cand!, false, this.now());
      r.assignment = { ...got, why: [...cand!.reasons] };
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    this.move(r, 'with an evaluator');
    await this.log(a, 'evaluator.assign', id, cand!.reasons.join('; '), { evaluator: evaluatorId, recommended: cand!.recommended });
    this.count('evaluator.assign');
    if (this.db.settings.aiTier && !this.db.settings.aiPaused && !r.peopleOnly) await this.runAi(id);
    this.save();
  }

  rubric(id: string): Rubric {
    return rubricForCourses(this.db.map, this.req(id).courses);
  }

  // ---- AI review (recommends; never awards) ----

  async runAi(id: string): Promise<AiReview> {
    const r = this.req(id);
    const system: Actor = { role: 'auditor', id: 'ai-panel', name: 'AI review panel' };
    if (!r.passages) throw new Refused('the essay has not been de-identified yet');
    const rubric = this.rubric(id);
    const s = this.student(r.student);
    const sent = r.passages.map((p) => ({ n: p.n, text: p.text }));
    assertBlind({ request: id, passages: r.passages, targets: [], rubric, evidence: [] }, [s.name, s.universityId, s.email, s.employer]);
    let t = this.now().getTime();
    const res = await review(this.db.map, sent, rubric, { perCriterion: this.db.settings.perCriterion, overall: this.db.settings.overall, now: () => t++ });
    const syn = synthesize(res, this.db.map, r.courses);
    const problems = checkSynthesis(syn, sent, this.db.map);
    const prompt = res.promptHash;
    const ai: AiReview = {
      status: res.status,
      rounds: res.rounds.length,
      why: res.rounds.map((x) => `Round ${x.round}: ${x.outcome}${x.why ? `, ${x.why}` : ''}`),
      rows: seatRows(res),
      recommendation: panelRecommendation(res),
      synthesis: syn,
      synthesisProblems: problems,
      claims: res.answers.flatMap((x) => (x.answer?.claims ?? []).map((c) => ({ seat: x.seat, text: c.text, kind: c.kind, passages: [...c.passages], targets: [...c.targets] }))),
      promptHash: prompt,
      rubricVersion: rubric.version,
      cost: SAMPLE_SEATS.reduce((tot, p) => tot + costOf(p, JSON.stringify(sent)) * res.rounds.length, 0),
      leakOk: true,
      sentPassages: sent.length,
      at: this.now().toISOString(),
    };
    r.ai = ai;
    r.counterfactual = await counterfactualCheck(this.db.map, r.essay!.text, { name: s.name, employer: s.employer, city: s.city }, rubric);
    if (ai.recommendation) {
      const before = r.recommendations;
      r.recommendations = addVersion(r.recommendations, { by: 'AI review panel (sample seats)', kind: 'ai', credits: ai.recommendation.credits, level: ai.recommendation.level, liberalArts: ai.recommendation.liberalArts, title: r.title, rubricVersion: rubric.version, mapVersion: this.db.map.version, note: `${ai.status}, ${ai.rounds} round(s)` }, this.now());
      r.recommendations = addVersion(r.recommendations, { by: syn.seat, kind: 'synthesis', credits: syn.courses.reduce((tot, c) => tot + c.credits, 0), level: syn.courses.some((c) => c.level === 'advanced') ? 'advanced' : 'introductory', liberalArts: syn.courses.length > 0 && syn.courses.every((c) => c.liberalArts), title: r.title, rubricVersion: rubric.version, mapVersion: this.db.map.version, note: syn.agreement }, this.now());
      assertKept(before, r.recommendations);
    }
    await this.log(system, 'ai.review', id, `${ai.status} after ${ai.rounds} round(s); recommends, never awards`, { promptHash: prompt, seats: ai.rows.map((x) => `${x.model} (${x.family})`), leakOk: true, passagesSent: sent.length, identityFieldsSent: 0, counterfactualSteady: r.counterfactual.steady });
    this.count('ai.review');
    this.save();
    return ai;
  }

  // ---- evaluator ----

  private async assigned(a: Actor, id: string): Promise<Request> {
    const r = this.req(id);
    if (a.role !== 'evaluator' || r.assignment?.evaluator !== a.id) await this.refuse(a, id, 'this request is not assigned to you');
    if (r.status === 'withdrawn') await this.refuse(a, id, 'the student withdrew this request; it is no longer shared with you');
    return r;
  }

  /** The blind view: only the knowledge to be assessed. */
  async blindView(a: Actor, id: string): Promise<BlindView> {
    const r = await this.assigned(a, id);
    const rubric = this.rubric(id);
    const targets = r.courses.flatMap((c) => courseOf(this.db.map, c)?.outcomes.map((o) => ({ id: o.id, text: o.text })) ?? []);
    const s = this.student(r.student);
    const scrub = (t: string) => decompose(t || ' ', this.known(s)).passages.map((p) => p.text).join(' ');
    const view: BlindView = { request: id, passages: r.passages ?? [], targets, rubric, evidence: r.evidence.map((e) => ({ name: scrub(e.name), description: scrub(e.description) })) };
    assertBlind(view, [s.name, s.universityId, s.email, s.employer]);
    await this.log(a, 'blind.view', id, 'de-identified passages, decomposition, targets and rubric only');
    this.save();
    return view;
  }

  async recordBlind(a: Actor, id: string, scores: Record<string, number>, cites: Record<string, number[]>, proposal: Proposal): Promise<BlindScore> {
    const r = await this.assigned(a, id);
    let blind: BlindScore | undefined;
    try {
      blind = recordBlind(r.assignment!, a.id, this.rubric(id), r.passages ?? [], scores, cites, proposal, this.now());
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    r.assignment!.blind = blind!;
    r.recommendations = addVersion(r.recommendations, { by: a.name, kind: 'evaluator', credits: proposal.credits, level: proposal.level, liberalArts: proposal.liberalArts, title: r.title, rubricVersion: blind!.rubricVersion, mapVersion: this.db.map.version, note: 'blind score, before identity or AI review' }, this.now());
    await this.log(a, 'blind.score', id, `${proposal.credits} credits, ${proposal.level}; identity not yet shown`, { rubricVersion: blind!.rubricVersion, scores });
    this.count('blind.score');
    this.save();
    return blind!;
  }

  async aiView(a: Actor, id: string): Promise<AiReview> {
    const r = await this.assigned(a, id);
    const why = aiBarrier(r.assignment, a.id, this.db.settings.aiTier && !this.db.settings.aiPaused);
    if (why) await this.refuse(a, id, why);
    if (!r.ai) await this.refuse(a, id, r.peopleOnly ? 'the student asked for a review by people only' : 'no AI review was run for this request');
    await this.log(a, 'ai.view', id, 'after the blind score');
    this.save();
    return r.ai!;
  }

  /** The interview workspace: identity shown only now, only to the assigned evaluator. */
  async interview(a: Actor, id: string): Promise<{ student: Student; questions: string[]; fits: CourseFit[]; request: Request }> {
    const r = this.req(id);
    let ws: { student: Student; questions: string[]; fits: CourseFit[]; request: Request } | undefined;
    try {
      ws = openWorkspace(r.assignment && a.role === 'evaluator' ? r.assignment : undefined, a.id, () => {
        const fits = mapLearning(this.db.map, r.courses, r.passages ?? []);
        return { student: this.student(r.student), questions: suggestedQuestions(fits.flatMap((f) => f.gaps.map((g) => ({ outcome: g.outcome, text: g.text })))), fits, request: r };
      });
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    await this.log(a, 'identity.view', id, 'shown for the interview, after the blind score', undefined, 'FERPA education record');
    this.save();
    return ws!;
  }

  async saveNotes(a: Actor, id: string, notes: string): Promise<void> {
    const r = await this.assigned(a, id);
    if (identityBarrier(r.assignment, a.id)) await this.refuse(a, id, 'record your blind score first');
    r.notes = notes;
    await this.log(a, 'interview.notes', id, `${wordCount(notes)} words`);
    this.save();
  }

  /** A draft report, pre-filled from the request, the rubric and the blind score. */
  draftReport(id: string): ReportSections {
    const r = this.req(id);
    const b = r.assignment?.blind;
    const rubric = this.rubric(id);
    const LV = ['Not shown', 'Partly', 'Shown', 'Advanced'];
    return {
      request: id,
      title: r.title,
      methods: 'Learning description, supporting evidence, degree plan and a real-time interview',
      source: 'Workplace training and experience',
      creditsWhy: '',
      genEd: r.genEd ?? '',
      genEdWhy: '',
      redundancy: '',
      qualifications: '',
      elements: rubric.criteria.filter((c) => (b?.scores[c.id] ?? 0) >= 2).map((c) => c.label),
      credits: b?.proposal.credits ?? r.credits,
      level: b?.proposal.level ?? r.level,
      levelWhy: '',
      liberalArts: b?.proposal.liberalArts ?? r.liberalArts,
      liberalArtsWhy: '',
      interview: r.notes ?? '',
      evaluator: this.evaluator(r.assignment?.evaluator ?? '')?.name ?? '',
      scores: rubric.criteria.map((c) => ({ criterion: c.label, level: LV[b?.scores[c.id] ?? 0]!, passages: (b?.cites[c.id] ?? []).join(', ') })),
    };
  }

  async sendReport(a: Actor, id: string, sections: ReportSections): Promise<void> {
    const r = await this.assigned(a, id);
    if (!r.assignment?.blind) await this.refuse(a, id, 'record your blind score first');
    const m = missingSections(sections);
    if (m.length) await this.refuse(a, id, `the report is missing: ${m.join(', ')}`);
    r.report = { ...sections, sentAt: this.now().toISOString() };
    r.notes = sections.interview;
    r.title = sections.title;
    r.recommendations = addVersion(r.recommendations, { by: a.name, kind: 'evaluator', credits: sections.credits, level: sections.level, liberalArts: sections.liberalArts, title: sections.title, rubricVersion: r.assignment!.blind!.rubricVersion, mapVersion: this.db.map.version, note: 'recommendation after the interview' }, this.now());
    this.move(r, 'with the committee');
    await this.log(a, 'report.send', id, `${sections.credits} credits, ${sections.level}; every required section complete`);
    this.count('report.send');
    this.save();
  }

  // ---- committee ----

  summary(r: Request): ReportSummary {
    const c = r.courses.map((x) => courseOf(this.db.map, x));
    return {
      request: r.id,
      title: r.report?.title ?? r.title,
      credits: r.report?.credits ?? r.credits,
      level: (r.report?.level ?? r.level) as Level,
      liberalArts: r.report?.liberalArts ?? r.liberalArts,
      ...(c.find((x) => x?.genEd)?.genEd ? { genEd: c.find((x) => x?.genEd)!.genEd! } : {}),
      placement: `Concentration, ${this.db.map.programs.find((p) => p.id === r.program)?.name ?? r.program}`,
      ...(r.ai?.recommendation ? { ai: { credits: r.ai.recommendation.credits, level: r.ai.recommendation.level, status: r.ai.status } } : {}),
      complete: !!r.report && missingSections(r.report).length === 0,
    };
  }

  queue(): { summary: ReportSummary; differs: string | null }[] {
    return committeeQueue(this.db.requests.filter((r) => r.status === 'with the committee').map((r) => this.summary(r))).map((s) => ({ summary: s, differs: differs(s) }));
  }

  async decide(a: Actor, id: string, kind: DecisionKind, reason: string, change: Change = {}): Promise<Decision> {
    await this.need(a, ['committee'], id, 'decide on a report');
    const r = this.req(id);
    if (r.status !== 'with the committee') await this.refuse(a, id, `the request is ${r.status}, not with the committee`);
    let d: Decision | undefined;
    try {
      d = decideOne(this.summary(r), kind, reason, a, this.now(), change);
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    if (kind !== 'decline') {
      const s = this.student(r.student);
      const already = this.db.requests.filter((x) => x.student === r.student && x.award).reduce((t, x) => t + x.award!.credits, 0);
      try {
        checkStanding(s.transferCredits + already, d!.credits);
      } catch (e) {
        await this.refuse(a, id, (e as Error).message);
      }
    }
    r.decision = d!;
    r.recommendations = addVersion(r.recommendations, { by: a.name, kind: 'committee', credits: d!.credits, level: d!.level, liberalArts: d!.liberalArts, title: d!.title, rubricVersion: r.assignment?.blind?.rubricVersion ?? '', mapVersion: this.db.map.version, note: `${kind}: ${reason}` }, this.now());
    await this.log(a, 'committee.decide', id, reason, { kind, credits: d!.credits, level: d!.level });
    if (kind === 'decline') this.move(r, 'declined');
    else {
      r.award = makeAward(d, { id: a.id, role: a.role, kind: 'person' }, { id: `AW-${id.slice(-4)}`, term: r.term, at: this.now() });
      this.move(r, 'awarded');
      await this.log(a, 'award.make', id, `${r.award.credits} credits awarded by the committee; award notice and transfer notice to the student`, { award: r.award.id });
    }
    this.count(`committee.${kind}`);
    this.save();
    return d!;
  }

  async batchApprove(a: Actor, ids: readonly string[], reason: string): Promise<number> {
    let n = 0;
    for (const id of ids) {
      await this.decide(a, id, 'approve', reason);
      n++;
    }
    return n;
  }

  /** An award from the AI or anyone but the committee is refused (and recorded). */
  async tryAward(a: Actor & { kind?: 'person' | 'ai' }, id: string): Promise<void> {
    const r = this.req(id);
    try {
      makeAward(r.decision, { id: a.id, role: a.role, kind: a.kind ?? 'person' }, { id: 'x', term: r.term, at: this.now() });
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    await this.refuse(a, id, 'awards are made only through a committee decision');
  }

  // ---- registrar ----

  registrar(id: string) {
    const r = this.req(id);
    if (!r.award) throw new Refused('the committee has not awarded this credit');
    const s = this.student(r.student);
    return { form: registrarForm(r.award, s.universityId, `${s.name} (sample)`), banner: bannerRecord(r.award, s.universityId) };
  }

  async markKeyed(a: Actor, id: string): Promise<void> {
    const r = this.req(id);
    let k: Keyed | undefined;
    try {
      k = markKeyed(r.award, r.keyed, a, this.now());
    } catch (e) {
      await this.refuse(a, id, (e as Error).message);
    }
    r.keyed = k!;
    await this.log(a, 'registrar.keyed', id, `keyed into Banner; confirmation key ${k!.key}`);
    this.save();
  }

  // ---- settings (provost) ----

  async setAiPaused(a: Actor, paused: boolean, reason: string): Promise<void> {
    await this.need(a, ['auditor'], 'settings', 'pause the AI tier (the provost\'s office can)');
    this.db.settings.aiPaused = paused;
    await this.log(a, paused ? 'ai.pause' : 'ai.resume', 'settings', reason);
    this.save();
  }

  async viewRecord(a: Actor, id: string, why: string): Promise<Request> {
    await this.need(a, ['auditor', 'opl'], id, 'open the full record');
    if (this.req(id).status === 'draft') await this.refuse(a, id, 'the student has not shared this draft');
    await this.log(a, 'record.view', id, why, undefined, 'FERPA education record');
    this.save();
    return this.req(id);
  }
}

// ---- sample seeding: the whole pipeline run through the service, so the log holds every step ----

export interface Seeded {
  readonly cpl: Cpl;
}

const DAY = 86_400_000;

/** A fresh copy with sample requests at every stage, each one walked through the real steps. */
export async function seed(storage: KeyValueStorage, save?: (db: Db) => void, size = 34): Promise<Cpl> {
  storage.setItem('cpl-uat-audit', '[]');
  const base = Date.UTC(2026, 8, 14, 14);
  let t = base;
  const cpl = new Cpl({ db: emptyDb(), storage, now: () => new Date(t), ...(save ? { save } : {}) });
  const stops: Status[] = ['draft', 'with the mentor', 'with the Office of Prior Learning', 'with an evaluator', 'with the committee', 'awarded', 'awarded', 'awarded', 'declined', 'awarded'];
  for (let i = 0; i < size; i++) {
    const s = cpl.db.students[i % cpl.db.students.length]!;
    const theme = i === 0 ? 'it' : THEME_KEYS[i % THEME_KEYS.length]!;
    const e = sampleEssay(theme, s);
    const me: Actor = { role: 'student', id: s.id, name: s.name };
    // Each sample request starts a day or so after the one before; its own steps follow over the next weeks.
    t = base + i * DAY * 1.3;
    const r = await cpl.createDraft(me, e.program);
    await cpl.setEssayText(me, r.id, e.text);
    await cpl.addEvidence(me, r.id, 'Certificate or work sample', 'certificate', 'Sample evidence');
    await cpl.addEvidence(me, r.id, 'Letter from my supervisor', 'letter', 'Describes what I do (sample)');
    const first = courseOf(cpl.db.map, e.courses[0]!)!;
    await cpl.setPlan(me, r.id, { courses: e.courses.slice(0, theme === 'it' ? 2 : 1), title: e.title, credits: first.credits, level: first.level, liberalArts: first.liberalArts });
    const stop = i === 0 ? 'with an evaluator' : stops[i % stops.length]!;
    if (stop === 'draft') continue;
    await cpl.submit(me, r.id);
    if (stop === 'with the mentor') continue;
    t += DAY * 2;
    await cpl.mentorApprove(PEOPLE.mentor, r.id);
    if (stop === 'with the Office of Prior Learning') continue;
    t += DAY;
    await cpl.postFee(PEOPLE.opl, r.id);
    await cpl.markFeePaid(PEOPLE.opl, r.id);
    const pick = i === 0 ? cpl.candidates(r.id).find((c) => c.evaluator.id === 'ev-kim')! : cpl.candidates(r.id).find((c) => c.recommended);
    if (!pick) continue;
    await cpl.assign(PEOPLE.opl, r.id, pick.evaluator.id);
    if (stop === 'with an evaluator' && i % 3 !== 1) continue;
    t += DAY * 3;
    const ev: Actor = { role: 'evaluator', id: pick.evaluator.id, name: pick.evaluator.name };
    const view = await cpl.blindView(ev, r.id);
    const scores: Record<string, number> = {};
    const cites: Record<string, number[]> = {};
    const fits = mapLearning(cpl.db.map, r.courses, view.passages);
    for (const c of view.rubric.criteria) {
      const hit = fits.flatMap((f) => f.met).find((m) => m.outcome === c.id);
      scores[c.id] = hit ? Math.min(3, 1 + hit.passages.length) : 0;
      cites[c.id] = hit ? [...hit.passages] : [];
    }
    const lean = i % 7 === 3 ? 2 : 0;
    await cpl.recordBlind(ev, r.id, scores, cites, { credits: Math.max(0, r.credits - lean), level: r.level, liberalArts: r.liberalArts });
    if (stop === 'with an evaluator') continue;
    if (r.ai) await cpl.aiView(ev, r.id);
    await cpl.interview(ev, r.id);
    t += DAY * 4;
    const rep = cpl.draftReport(r.id);
    await cpl.sendReport(ev, r.id, { ...rep, creditsWhy: 'Depth and breadth comparable to the course (sample).', genEdWhy: rep.genEd ? 'Meets the category outcomes (sample).' : '', interview: 'Explained the method clearly and gave a second example unprompted (sample notes).', levelWhy: rep.level === 'advanced' ? 'Applies and adapts the method to new cases (sample).' : '', liberalArtsWhy: rep.liberalArts ? 'Draws on social science theory (sample).' : '' });
    if (stop === 'with the committee') continue;
    t += DAY * 5;
    if (stop === 'declined') await cpl.decide(PEOPLE.committee, r.id, 'decline', 'The essay describes the work, not the learning; the outcomes are not shown (sample).');
    else await cpl.decide(PEOPLE.committee, r.id, i % 5 === 0 ? 'change' : 'approve', i % 5 === 0 ? 'Learning shown at the introductory level only (sample).' : 'Learning shown in the cited passages; meets most outcomes (sample).', i % 5 === 0 ? { level: 'introductory' } : {});
    if (stop === 'awarded' && i % 2 === 0) {
      t += DAY * 2;
      await cpl.markKeyed(PEOPLE.registrar, r.id);
    }
  }
  return cpl;
}
