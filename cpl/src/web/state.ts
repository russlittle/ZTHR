/**
 * What the page remembers between clicks (which screen, as whom, which request, what each person has opened) and
 * every action a button or form can take. Actions call the composed CPL service and nothing else: the service
 * decides who may do what and records it, and a refusal comes back as a plain message on the screen. Nothing here
 * touches the page, so the whole demo is walked in tests exactly as a person clicks it.
 *
 * ```mermaid
 * sequenceDiagram
 *   participant P as Person
 *   participant V as views.ts
 *   participant A as act()
 *   participant S as Cpl service
 *   participant L as Audit log
 *   P->>V: clicks a button (data-act)
 *   V->>A: action name, its arguments, the form's fields
 *   A->>S: the step, as the person this screen acts as
 *   S->>L: who, when, what, why (refusals too)
 *   S-->>A: done, or Refused with the reason
 *   A-->>V: new state and a message
 * ```
 */
import { Cpl, PEOPLE, Refused, type Actor, type BlindView, type Request, type Role } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { mapLearning } from '../parts/custom-assembly-a-mapping-layer-lines-up-the-lea/index.ts';
import { LEVELS, type Level } from '../parts/custom-assembly-the-curricular-map-is-the-source/index.ts';
import type { DecisionKind } from '../parts/custom-assembly-the-faculty-committee-approves-c/index.ts';
import { recommendationReport, registrarDocx, type ReportSections } from '../parts/custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { allReports, csv } from '../parts/custom-assembly-the-provost-s-office-must-be-abl/index.ts';
import type { Lang } from '../parts/custom-assembly-a-student-tells-their-story-in-t/index.ts';
import { checkName, checkSize, inspect, NEXTCLOUD, type Policy } from '../../../intent/blocks/uploadsafe/index.ts';
import { DEMO, VIEW_ROLE, type View } from './intents.ts';

/** What an essay upload may be: the uploadsafe block's names, with a 10 MB limit. */
export const UPLOADS: Policy = { ...NEXTCLOUD, maxBytes: 10 * 1024 * 1024 };

export interface Flash {
  readonly kind: 'ok' | 'no';
  readonly text: string;
}

export interface Opened {
  blind?: BlindView;
  ai?: boolean;
  interview?: boolean;
  explain?: boolean;
  prefill?: boolean;
}

export interface Ui {
  view: View;
  /** Who each role acts as: the sample person chosen for it. */
  as: Record<Role, string>;
  req?: string;
  /** The request the guided demo follows, and the step it is on. */
  demo: { req?: string; step: number };
  opened: Record<string, Opened>;
  flash?: Flash;
  lang: Lang;
  query: string;
  /** The role the training page shows. */
  train: Role;
  /** A file the page should offer for download after the action: name and bytes. */
  download?: { name: string; type: string; bytes: Uint8Array };
}

export const freshUi = (): Ui => ({ view: 'guide', as: Object.fromEntries(Object.entries(PEOPLE).map(([k, v]) => [k, v.id])) as Record<Role, string>, demo: { step: 0 }, opened: {}, lang: 'en', query: '', train: 'student' });

/** The sample person a role acts as on this page. */
export function actor(cpl: Cpl, ui: Ui, role: Role): Actor {
  const id = ui.as[role];
  if (role === 'student') {
    const s = cpl.db.students.find((x) => x.id === id) ?? cpl.student(PEOPLE.student.id);
    return { role, id: s.id, name: s.name };
  }
  if (role === 'evaluator') {
    const e = cpl.evaluator(id) ?? cpl.evaluator(PEOPLE.evaluator.id)!;
    return { role, id: e.id, name: e.name };
  }
  return PEOPLE[role];
}

export const opened = (ui: Ui, id: string): Opened => (ui.opened[id] ??= {});

type Args = Readonly<Record<string, string>>;
type Fields = Readonly<Record<string, string | readonly string[]>>;

const one = (f: Fields, k: string): string => {
  const v = f[k];
  return Array.isArray(v) ? (v[0] ?? '') : ((v as string | undefined) ?? '');
};
const many = (f: Fields, k: string): string[] => {
  const v = f[k];
  return v === undefined ? [] : Array.isArray(v) ? [...v] : [v as string];
};

/** A sample essay the demo student can start from: their own words, as the samples were written. */
export const DEMO_ESSAY = `For six years I have run the office systems for a busy family health clinic, and before that I worked the front desk.

I learned to evaluate business problems with information systems and data, and to develop solutions from what the data shows. When patients waited too long, I pulled the scheduling data, found the two bottlenecks and changed the template.

I managed the project to move our records to a new system: I set the schedule and budget, tested it with a pilot group, wrote the training guide and trained twenty staff.

I learned to communicate clear, professional messages to stakeholders: I write the monthly report our director gives the board, and I explain trade-offs in plain words.

I learned to analyze how people and groups in the workplace respond to change, and to plan for it: I met each team before the switch, listened to what worried them and changed the rollout order.

I keep a record of every problem and what caused it, and I use it to decide what to fix first. I would teach someone new to start with the data, not with a guess, and to test a change on a few people before everyone.`;

const DEMO_COURSES = ['BUSN 3122', 'MGMT 4030'];

/** The scores a careful reader would give from the mapping: offered to the person as a starting point, never recorded for them. */
export function suggestedScores(cpl: Cpl, id: string): { scores: Record<string, number>; cites: Record<string, number[]> } {
  const r = cpl.req(id);
  const fits = mapLearning(cpl.db.map, r.courses, r.passages ?? []);
  const scores: Record<string, number> = {};
  const cites: Record<string, number[]> = {};
  for (const c of cpl.rubric(id).criteria) {
    const hit = fits.flatMap((f) => f.met).find((m) => m.outcome === c.id);
    scores[c.id] = hit ? Math.min(3, 1 + hit.passages.length) : 0;
    cites[c.id] = hit ? [...hit.passages] : [];
  }
  return { scores, cites };
}

export const SAMPLE_REASON = 'Learning shown in the cited passages at the level asked; the interview confirmed it (sample).';

/** The report as the form shows it: the draft, with the sample justifications filled in when the demo asks. */
export function reportDraft(cpl: Cpl, id: string, prefill: boolean): ReportSections {
  const d = cpl.draftReport(id);
  if (!prefill) return d;
  return {
    ...d,
    creditsWhy: d.creditsWhy || 'Depth and breadth comparable to the courses, shown in the cited passages and the interview (sample).',
    levelWhy: d.level === 'advanced' ? d.levelWhy || 'Applies and adapts the methods to new cases, and teaches them to others (sample).' : d.levelWhy,
    liberalArtsWhy: d.liberalArts ? d.liberalArtsWhy || 'Draws on social science theory of how groups respond to change (sample).' : d.liberalArtsWhy,
    genEdWhy: d.genEd ? d.genEdWhy || 'Meets the category outcomes (sample).' : d.genEdWhy,
    interview: d.interview || 'Explained how the bottlenecks were found and gave a second example unprompted (sample notes).',
  };
}

const say = (ui: Ui, kind: Flash['kind'], text: string): Ui => ({ ...ui, flash: { kind, text } });

async function demoRequest(cpl: Cpl, ui: Ui): Promise<Request> {
  const me = actor(cpl, ui, 'student');
  const existing = ui.demo.req ? cpl.db.requests.find((r) => r.id === ui.demo.req) : undefined;
  if (existing) return existing;
  const r = await cpl.createDraft(me, 'bme');
  ui.demo = { ...ui.demo, req: r.id };
  return r;
}

/** Every action a button or form can take. Each returns the new state; a refusal becomes a message, never a crash. */
export async function act(cpl: Cpl, ui0: Ui, name: string, args: Args = {}, fields: Fields = {}): Promise<Ui> {
  let ui: Ui = { ...ui0, demo: { ...ui0.demo }, opened: { ...ui0.opened } };
  delete ui.flash;
  delete ui.download;
  const id = args['req'] ?? ui.req ?? '';
  const as = (role: Role) => actor(cpl, ui, role);
  try {
    switch (name) {
      // ---- moving about ----
      case 'go': {
        const view = args['view'] as View;
        ui.view = view;
        if (args['req']) ui.req = args['req'];
        return ui;
      }
      case 'as': {
        ui.as = { ...ui.as, [args['role'] as Role]: one(fields, 'who') || args['who'] || '' };
        delete ui.req;
        return ui;
      }
      case 'lang':
        ui.lang = ui.lang === 'en' ? 'es' : 'en';
        return ui;
      case 'search':
        ui.query = one(fields, 'q');
        return ui;
      case 'train':
        ui.train = (args['role'] ?? 'student') as Role;
        return ui;
      case 'demo.step': {
        const step = Math.max(0, Math.min(DEMO.length - 1, Number(args['step'] ?? 0)));
        const s = DEMO[step]!;
        ui.demo.step = step;
        ui.view = s.view;
        if (ui.demo.req) ui.req = ui.demo.req;
        if (s.view === 'student' || s.view === 'evaluator') ui.as = { ...ui.as, student: PEOPLE.student.id, evaluator: PEOPLE.evaluator.id };
        return ui;
      }
      case 'demo.start': {
        ui = { ...freshUi(), demo: { step: 0 } };
        return act(cpl, ui, 'demo.step', { step: '0' });
      }
      case 'demo.do': {
        const s = DEMO[ui.demo.step];
        if (!s?.auto) return say(ui, 'no', 'This step only shows; there is nothing to do for you.');
        return act(cpl, ui, s.auto);
      }
      // The guided demo's steps, each taken as the sample person whose step it is, through the same service calls.
      case 'demo.story': {
        const r = await demoRequest(cpl, ui);
        const me = as('student');
        if (r.status === 'draft') {
          if (!r.essay) await cpl.setEssayText(me, r.id, DEMO_ESSAY);
          if (!r.evidence.length) await cpl.addEvidence(me, r.id, 'Records migration plan and training guide', 'work sample', 'The plan, schedule and guide I wrote for the move to the new system');
          if (!r.courses.length) await cpl.setPlan(me, r.id, { courses: DEMO_COURSES, title: 'Management Information Systems and Organizational Change', credits: 8, level: 'advanced', liberalArts: false });
          await cpl.submit(me, r.id);
        }
        ui.req = r.id;
        return say(ui, 'ok', `${r.id} is with the mentor. Next: the mentor approves it.`);
      }
      case 'demo.mentor':
        await cpl.mentorApprove(as('mentor'), ui.demo.req ?? id);
        return say(ui, 'ok', 'Approved: it fits the degree program plan. Next: the Office of Prior Learning.');
      case 'demo.office': {
        const rid = ui.demo.req ?? id;
        const r = cpl.req(rid);
        if (!r.fee) await cpl.postFee(as('opl'), rid);
        if (!cpl.req(rid).fee!.paid) await cpl.markFeePaid(as('opl'), rid);
        const pick = cpl.candidates(rid).find((c) => c.evaluator.id === PEOPLE.evaluator.id && c.eligible) ?? cpl.candidates(rid).find((c) => c.recommended)!;
        await cpl.assign(as('opl'), rid, pick.evaluator.id);
        ui.as = { ...ui.as, evaluator: pick.evaluator.id };
        return say(ui, 'ok', `Assigned to ${pick.evaluator.name}. The AI review ran on the de-identified passages and stays hidden until the blind score is recorded.`);
      }
      case 'demo.blind': {
        const rid = ui.demo.req ?? id;
        const o = opened(ui, rid);
        o.blind = await cpl.blindView(as('evaluator'), rid);
        const s = suggestedScores(cpl, rid);
        const r = cpl.req(rid);
        await cpl.recordBlind(as('evaluator'), rid, s.scores, s.cites, { credits: r.credits, level: r.level, liberalArts: r.liberalArts });
        return say(ui, 'ok', 'Blind score recorded, before identity or the AI review. The AI review is open now.');
      }
      case 'demo.ai': {
        const rid = ui.demo.req ?? id;
        await cpl.aiView(as('evaluator'), rid);
        opened(ui, rid).ai = true;
        return say(ui, 'ok', 'The AI review is open: three families side by side and the synthesis with its citations.');
      }
      case 'demo.report': {
        const rid = ui.demo.req ?? id;
        await cpl.interview(as('evaluator'), rid);
        opened(ui, rid).interview = true;
        const d = reportDraft(cpl, rid, true);
        await cpl.saveNotes(as('evaluator'), rid, d.interview);
        await cpl.sendReport(as('evaluator'), rid, d);
        return say(ui, 'ok', 'The report is with the committee. The evaluator recommended; the committee decides.');
      }
      case 'demo.committee': {
        const rid = ui.demo.req ?? id;
        await cpl.decide(as('committee'), rid, 'approve', SAMPLE_REASON);
        return say(ui, 'ok', `Awarded by the committee: ${cpl.req(rid).award!.credits} credits. The award goes to the registrar once.`);
      }
      case 'demo.registrar': {
        const rid = ui.demo.req ?? id;
        if (!cpl.req(rid).keyed) await cpl.markKeyed(as('registrar'), rid);
        return say(ui, 'ok', `Keyed into Banner; confirmation key ${cpl.req(rid).keyed!.key}.`);
      }
      case 'demo.audit': {
        const rid = ui.demo.req ?? id;
        const c = await cpl.checkLog();
        opened(ui, rid).explain = true;
        ui.req = rid;
        return say(ui, c.ok ? 'ok' : 'no', c.ok ? `The log is unbroken: ${c.events} events, each chained to the one before.` : `The log is broken at event ${c.brokenAt}: ${c.why}`);
      }
      // ---- student ----
      case 'student.new': {
        const r = await cpl.createDraft(as('student'), one(fields, 'program') || 'bme');
        ui.req = r.id;
        return say(ui, 'ok', `Started ${r.id}. Tell your story below.`);
      }
      case 'student.sample':
        opened(ui, id).prefill = true;
        return ui;
      case 'student.save': {
        const me = as('student');
        const text = one(fields, 'essay');
        if (text.trim()) await cpl.setEssayText(me, id, text);
        const courses = many(fields, 'courses');
        const credits = Number(one(fields, 'credits') || 0);
        await cpl.setPlan(me, id, { courses, title: one(fields, 'title'), credits: Number.isFinite(credits) ? credits : 0, level: (one(fields, 'level') || 'introductory') as Level, liberalArts: one(fields, 'liberalArts') === 'yes' });
        if (one(fields, 'evidenceName').trim()) await cpl.addEvidence(me, id, one(fields, 'evidenceName'), one(fields, 'evidenceKind') || 'document', one(fields, 'evidenceDescription'));
        opened(ui, id).prefill = false;
        return say(ui, 'ok', 'Saved. See below how it reads, passage by passage, and how it could count.');
      }
      case 'student.file': {
        const bytes = args['bytes'] ? Uint8Array.from(atob(args['bytes']), (c) => c.charCodeAt(0)) : new Uint8Array();
        const name = args['name'] ?? 'essay.txt';
        // The uploadsafe block judges the file before a byte is kept: its name, its size, and what its first bytes say it is.
        checkName(name, UPLOADS);
        checkSize(bytes.length, UPLOADS);
        const look = inspect(name, bytes.subarray(0, 64));
        if (look.executable || look.mismatch) return say(ui, 'no', `"${name}" is not what its name says (${look.actual ?? 'unknown'}); upload the essay as Word, PDF, rich text, Markdown, OpenDocument or text.`);
        const d = await cpl.setEssayFile(as('student'), id, bytes, args['name'] ?? 'essay.txt');
        return say(ui, d.warnings.length ? 'no' : 'ok', d.warnings.length ? `Received, with warnings: ${d.warnings.join('; ')}` : `Received ${args['name']} exactly as sent (${d.bytes} bytes).`);
      }
      case 'student.submit':
        await cpl.submit(as('student'), id);
        return say(ui, 'ok', 'Sent to your mentor. Your name and details were removed from the passages anyone else reads.');
      case 'student.peopleOnly':
        await cpl.askPeopleOnly(as('student'), id);
        return say(ui, 'ok', 'Noted: people only will review your learning.');
      case 'student.withdraw':
        await cpl.withdraw(as('student'), id, one(fields, 'reason'), one(fields, 'confirm') === 'yes');
        return say(ui, 'ok', 'Withdrawn. Staff no longer see it.');
      // ---- mentor ----
      case 'mentor.approve':
        await cpl.mentorApprove(as('mentor'), id);
        return say(ui, 'ok', `${id} is with the Office of Prior Learning.`);
      // ---- Office of Prior Learning ----
      case 'office.fee':
        await cpl.postFee(as('opl'), id);
        return say(ui, 'ok', 'The assessment fee is posted: for the service, never per credit.');
      case 'office.paid':
        await cpl.markFeePaid(as('opl'), id);
        return say(ui, 'ok', 'Recorded as paid. Payment details stay with the payment system.');
      case 'office.assign':
        await cpl.assign(as('opl'), id, args['evaluator'] ?? '');
        return say(ui, 'ok', `Assigned. ${cpl.req(id).ai ? 'The AI review ran and is hidden until the blind score is recorded.' : 'No AI review was run.'}`);
      case 'office.record': {
        await cpl.viewRecord(as('opl'), id, one(fields, 'why') || 'Looked up from the admin lookup');
        opened(ui, id).explain = true;
        return say(ui, 'ok', 'Opened the full record. The view is recorded with your reason.');
      }
      // ---- evaluator ----
      case 'eval.blind':
        opened(ui, id).blind = await cpl.blindView(as('evaluator'), id);
        return ui;
      case 'eval.fill':
        opened(ui, id).prefill = true;
        return say(ui, 'ok', 'Sample answers filled in from the mapping. Change any of them; nothing is recorded until you press the button.');
      case 'eval.score': {
        const rubric = cpl.rubric(id);
        const scores: Record<string, number> = {};
        const cites: Record<string, number[]> = {};
        for (const c of rubric.criteria) {
          const v = one(fields, `score-${c.id}`);
          if (v === '') return say(ui, 'no', `Pick a level for "${c.label}" first.`);
          scores[c.id] = Number(v);
          cites[c.id] = many(fields, `cite-${c.id}`).map(Number);
        }
        await cpl.recordBlind(as('evaluator'), id, scores, cites, { credits: Number(one(fields, 'credits')), level: (one(fields, 'level') || 'introductory') as Level, liberalArts: one(fields, 'liberalArts') === 'yes' });
        opened(ui, id).prefill = false;
        return say(ui, 'ok', 'Your blind score is recorded. The AI review and the interview workspace are open to you now.');
      }
      case 'eval.ai':
        await cpl.aiView(as('evaluator'), id);
        opened(ui, id).ai = true;
        return ui;
      case 'eval.interview':
        await cpl.interview(as('evaluator'), id);
        opened(ui, id).interview = true;
        return ui;
      case 'eval.notes':
        await cpl.saveNotes(as('evaluator'), id, one(fields, 'interview'));
        return say(ui, 'ok', 'Interview notes saved.');
      case 'eval.report': {
        const d = cpl.draftReport(id);
        const s: ReportSections = {
          ...d,
          title: one(fields, 'title') || d.title,
          credits: Number(one(fields, 'credits') || d.credits),
          creditsWhy: one(fields, 'creditsWhy'),
          level: one(fields, 'level') || d.level,
          levelWhy: one(fields, 'levelWhy'),
          liberalArts: one(fields, 'liberalArts') === 'yes',
          liberalArtsWhy: one(fields, 'liberalArtsWhy'),
          genEdWhy: one(fields, 'genEdWhy'),
          interview: one(fields, 'interview'),
        };
        await cpl.sendReport(as('evaluator'), id, s);
        opened(ui, id).prefill = false;
        return say(ui, 'ok', 'The report is with the committee.');
      }
      case 'eval.fillReport':
        opened(ui, id).prefill = true;
        return say(ui, 'ok', 'Sample justifications filled in. Read and change them; the report goes only when you send it.');
      case 'eval.reportDocx': {
        const r = cpl.req(id);
        ui.download = { name: `${id}-recommendation-report.docx`, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: recommendationReport(r.report ?? reportDraft(cpl, id, true), new Date()) };
        return ui;
      }
      // ---- committee ----
      case 'committee.decide': {
        const kind = (args['kind'] ?? 'approve') as DecisionKind;
        const change = kind === 'change' ? { ...(one(fields, 'credits') ? { credits: Number(one(fields, 'credits')) } : {}), ...(one(fields, 'level') ? { level: one(fields, 'level') as Level } : {}) } : {};
        await cpl.decide(as('committee'), id, kind, one(fields, 'reason'), change);
        return say(ui, 'ok', kind === 'decline' ? 'Declined, with the reason kept. The student can appeal.' : `Awarded: ${cpl.req(id).award!.credits} credits.`);
      }
      case 'committee.fill':
        opened(ui, id).prefill = true;
        return ui;
      case 'committee.batch': {
        const ids = cpl.queue().filter((q) => !q.differs && q.summary.complete).map((q) => q.summary.request);
        if (!ids.length) return say(ui, 'no', 'No complete reports where the AI review and the evaluator agree.');
        const n = await cpl.batchApprove(as('committee'), ids, one(fields, 'reason') || 'Approved as recommended (batch)');
        return say(ui, 'ok', `Approved ${n} reports at once, each with the reason kept.`);
      }
      // ---- registrar ----
      case 'registrar.keyed':
        await cpl.markKeyed(as('registrar'), id);
        return say(ui, 'ok', `Confirmed back: key ${cpl.req(id).keyed!.key}.`);
      case 'registrar.docx': {
        ui.download = { name: `${id}-registrar-form.docx`, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: registrarDocx(cpl.registrar(id).form, new Date()) };
        return ui;
      }
      // ---- auditor ----
      case 'audit.check': {
        const c = await cpl.checkLog();
        return say(ui, c.ok ? 'ok' : 'no', c.ok ? `The log is unbroken: ${c.events} events, each chained to the one before.` : `The log is broken at event ${c.brokenAt}: ${c.why}`);
      }
      case 'audit.explain':
        opened(ui, id).explain = true;
        ui.req = id;
        return ui;
      case 'audit.pause':
        await cpl.setAiPaused(as('auditor'), !cpl.db.settings.aiPaused, one(fields, 'reason') || 'Paused by the provost\'s office for review');
        return say(ui, 'ok', cpl.db.settings.aiPaused ? 'The AI tier is paused at once. Evaluators carry on without it.' : 'The AI tier is on again.');
      case 'audit.try': {
        // An auditor reads; trying to change a record is refused and recorded, as the intent says it must be.
        await cpl.decide(as('auditor'), id, 'approve', 'auditor trying to change a record');
        return ui;
      }
      case 'reports.csv': {
        const rep = allReports(cpl.db, new Date()).find((r) => r.id === args['report']);
        if (!rep) return say(ui, 'no', 'No such report.');
        cpl.count(`report.export.${rep.id}`);
        ui.download = { name: `cpl-${rep.id}.csv`, type: 'text/csv', bytes: new TextEncoder().encode(csv(rep)) };
        return ui;
      }
      default:
        return say(ui, 'no', `Unknown action ${name}`);
    }
  } catch (e) {
    if (e instanceof Refused || e instanceof Error) return say(ui, 'no', e.message);
    throw e;
  }
}

/** The views a role's screen may open, and whether a request is visible to the person on it. */
export function mayShow(cpl: Cpl, ui: Ui, view: View, id: string): boolean {
  const role = VIEW_ROLE[view];
  if (!role) return false;
  return cpl.visible(actor(cpl, ui, role)).some((r) => r.id === id);
}

export { LEVELS };
