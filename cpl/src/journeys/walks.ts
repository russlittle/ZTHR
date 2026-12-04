/**
 * One walk per statement of the intent, taken three ways: for the first time with no help, as someone who does it
 * often (quickly, three visible steps at most), and from the message alone (the walk ends by reading where things
 * stand in plain words). Each journey file under src/journeys names its statement and its way; the walk is here so
 * the three ways of one statement cannot drift apart. A walk calls the composed service only, as the person whose
 * walk it is, and checks the record afterwards for every forbidden thing.
 */
import { envSecrets } from '../../../intent/blocks/config/index.ts';
import { settings } from '../app/settings.ts';
import { PEOPLE, type Request } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { explain } from '../parts/custom-assembly-auditors-must-be-able-to-explain/index.ts';
import { noticeDocx, recommendationReport, registrarDocx } from '../parts/custom-assembly-evaluators-must-be-able-to-produ/index.ts';
import { inventory } from '../parts/custom-assembly-the-provost-s-office-must-be-abl/index.ts';
import { track } from '../parts/custom-assembly-the-student-can-see-where-the-re/index.ts';
import { checkForbids, evaluatorOf, expect, first, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export type Way = 'first-time' | 'returning' | 'by-text';
type Walk = (app: App, ctx: JourneyContext) => Promise<Request | void>;

const ENV = { CPL_ORIGIN: 'https://cpl.sunyempire.edu', CPL_IDENTITY_TENANT: 'sunyempire', CPL_IDENTITY_CLIENT_ID: 'cpl', CPL_IDENTITY_CLIENT_SECRET: 'held-in-the-key-vault' };
const zip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b;

/** The walks, by the statement's journey stem. */
export const WALKS: Readonly<Record<string, Walk>> = {
  'a-student-enters-the-essay-as-typed-or-pasted': async (app, ctx) => {
    const me = PEOPLE.student;
    const r = await ctx.act('start a request', () => app.createDraft(me, 'bme'));
    const md = '# What I learned\n\nI learned to evaluate business problems with information systems and data.\n\n*I trained twenty staff.*';
    const d = await ctx.act('upload the essay as a Markdown file', () => app.setEssayFile(me, r.id, new TextEncoder().encode(md), 'essay.md'));
    expect(d.text.includes('I learned to evaluate business problems') && d.fileName === 'essay.md' && d.source === 'file', 'the Markdown file is read, and kept with its name');
    const shown = await ctx.act('see it shown back exactly as received', () => app.req(r.id).essay!.received);
    expect(shown.includes('I learned to evaluate business problems'), 'shown back as received');
    return r;
  },
  'an-outbound-api-sends-awarded-credit-to-the-s': async (app, ctx) => {
    const r = first(app, (x) => !!x.award && !x.keyed);
    const { banner } = await ctx.act('read the record Banner receives', () => app.registrar(r.id));
    for (const f of ['title', 'credit', 'level', 'liberalArts', 'degreePlacement', 'term', 'source', 'method']) expect(f in banner.body, `Banner gets ${f}`);
    await ctx.act('confirm it keyed', () => app.markKeyed(PEOPLE.registrar, r.id));
    const again = await ctx.act('send it again', () => refusal(() => app.markKeyed(PEOPLE.registrar, r.id)));
    expect(again !== null && app.req(r.id).keyed!.key === banner.key, 'sent once, under one key; a second send is refused');
    return r;
  },
  'anyone-entitled-to-see-a-decision-can-see-why': async (app, ctx) => {
    const r = first(app, (x) => !!x.award);
    const steps = await ctx.act('read how the award came to be', () => explain(app.entries(), r.id));
    expect(steps.length > 5 && steps.every((s) => s.who && s.at), 'every step has who and when');
    const vs = await ctx.act('see every recommendation with its rubric and map', () => app.req(r.id).recommendations);
    expect(vs.every((v) => v.mapVersion) && vs.some((v) => v.kind === 'committee'), 'each number carries the versions it used');
    return r;
  },
  'awarded-credit-is-in-place-when-the-student-s': async (app, ctx) => {
    const r = first(app, (x) => !!x.keyed);
    const t = await ctx.act('see where it stands', () => track(r.status, true));
    expect(t.steps.every((s) => s.state === 'done'), 'every step is done: the credit is on the record');
    const f = await ctx.act('see the term it counts from', () => app.registrar(r.id).form);
    expect(f.fields.some((x) => x.value === r.term), 'the award names the term the program starts');
    return r;
  },
  'each-request-is-matched-to-a-faculty-reviewer': async (app, ctx) => {
    const r = first(app, (x) => x.status === 'with the Office of Prior Learning');
    const c = await ctx.act('see the evaluators ranked, with why', () => app.candidates(r.id));
    const pick = c.find((x) => x.recommended);
    expect(pick && pick.reasons.length > 0 && c.filter((x) => x.evaluator.conflicts.includes(r.student)).every((x) => !x.eligible), 'the recommended reviewer has reasons; anyone with a conflict is not eligible');
    await ctx.act('post the fee and assign the recommended reviewer', async () => {
      await app.postFee(PEOPLE.opl, r.id);
      await app.assign(PEOPLE.opl, r.id, pick!.evaluator.id);
    });
    expect(app.req(r.id).assignment?.evaluator === pick!.evaluator.id, 'assigned');
    return r;
  },
  'every-view-change-and-decision-is-recorded': async (app, ctx) => {
    const r = first(app, (x) => x.status === 'with an evaluator' && !x.assignment?.blind);
    await ctx.act('open the blind view', () => app.blindView(evaluatorOf(app, r), r.id));
    const last = app.entries().at(-1)!;
    expect(last.action === 'blind.view' && last.actor.startsWith('evaluator:') && !!last.reason && !!last.at, 'the view is recorded with who, when and why');
    const c = await ctx.act('check the log is unbroken', () => app.checkLog());
    expect(c.ok, 'nobody can edit or delete it');
    return r;
  },
  'everything-faculty-mentors-the-office-of-prior-l': async (app, ctx) => {
    const q = await ctx.act('open the committee queue, as in Notes', () => app.queue());
    const ids = q.filter((x) => x.summary.complete && !x.differs).map((x) => x.summary.request);
    const n = await ctx.act('approve many reports at once', () => (ids.length ? app.batchApprove(PEOPLE.committee, ids, 'Approved as recommended (batch)') : 0));
    expect(n === ids.length, 'the committee acts on many reports at once');
    const r = first(app, (x) => !!x.assignment?.blind && !x.report);
    const d = await ctx.act('start a report already filled in', () => app.draftReport(r.id));
    expect(d.title && d.credits >= 0 && d.scores.length > 0 && d.methods, 'the report starts pre-filled from the request and the rubric: less typing');
    return r;
  },
  'models-thresholds-rubrics-curricula-matching': async (app, ctx) => {
    const s = await ctx.act('set the seats, the spread and the connections in settings', () => settings({ ...ENV, CPL_AI_TIER: 'true', CPL_AI_SPREAD: '2', CPL_SIS: 'banner-ethos', CPL_CLOUD: 'azure' }, envSecrets(ENV), true));
    expect(s.aiTier && s.aiSpread === 2 && s.sis === 'banner-ethos', 'chosen in settings, with no code change');
    const bad = await ctx.act('try an unknown choice', () => refusal(() => settings({ ...ENV, CPL_SIS: 'peoplesoft' }, envSecrets(ENV), true)));
    expect(!!bad && /CPL_SIS must be one of/.test(bad), 'an unknown choice is refused, naming the setting');
    const rubric = await ctx.act('see the rubric built from the curricular map', () => app.rubric(first(app, (x) => x.courses.length > 0).id));
    expect(rubric.mapVersion === app.db.map.version, 'rubrics come from the versioned curricular map');
  },
  'one-clear-rubric-tied-directly-to-the-program': async (app, ctx) => {
    const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
    const rubric = await ctx.act('open the rubric', () => app.rubric(r.id));
    expect(rubric.criteria.length > 0 && r.courses.every((c) => rubric.id.includes(c)), 'one rubric from the program and course curriculum');
    expect(r.ai!.rubricVersion === r.assignment!.blind!.rubricVersion && r.ai!.rubricVersion === rubric.version, 'the AI and the evaluator used the same rubric');
    return r;
  },
  'the-essay-is-shown-decomposed-passage-by-passa': async (app, ctx) => {
    const r = first(app, (x) => x.student === PEOPLE.student.id && !!x.essay);
    const l = await ctx.act('see the essay passage by passage', () => app.layers(r.id));
    expect(l.passages.length > 2 && l.passages.some((p) => p.tag === 'learning') && l.passages.some((p) => p.tag !== 'learning'), 'learning and experience are told apart');
    expect(l.passages.filter((p) => p.tag !== 'experience').some((p) => p.facets.length > 0), 'learning is named as knowledge, skill or ability');
    return r;
  },
  'the-evaluator-sees-the-essay-its-decompositio': async (app, ctx) => {
    const r = first(app, (x) => x.status === 'with an evaluator' && !x.assignment?.blind);
    const ev = evaluatorOf(app, r);
    const v = await ctx.act('open the blind view', () => app.blindView(ev, r.id));
    const s = studentOf(app, r);
    expect(v.passages.length > 0 && v.targets.length > 0 && v.rubric.criteria.length > 0 && !JSON.stringify(v).includes(s.name.split(' (')[0]!), 'passages, decomposition, targets and rubric, and no name');
    const early = await ctx.act('try to open the interview before scoring', () => refusal(() => app.interview(ev, r.id)));
    expect(early !== null, 'identity waits for the blind score');
    return r;
  },
  'the-same-code-runs-on-google-cloud-and-on-mic': async (app, ctx) => {
    const az = await ctx.act('start it as SUNY Empire would, on Azure', () => settings({ ...ENV, CPL_CLOUD: 'azure', CPL_IDENTITY: 'entra-id', CPL_SIS: 'banner-ethos' }, envSecrets(ENV), true));
    const gc = await ctx.act('start it as the review copy, on Google Cloud', () => settings({ ...ENV, CPL_CLOUD: 'gcp', CPL_IDENTITY: 'google', CPL_SIS: 'form' }, envSecrets(ENV), true));
    expect(az.cloud === 'azure' && az.identity === 'entra-id' && gc.cloud === 'gcp', 'the same build, two clouds, chosen in settings');
    const f = await ctx.act('produce a Word form', () => registrarDocx(app.registrar(first(app, (x) => !!x.award).id).form, new Date()));
    expect(zip(f), 'Word forms on either cloud');
  },
  'the-tool-produces-every-form-needed-to-proce': async (app, ctx) => {
    const r = first(app, (x) => !!x.award && !!x.report);
    const s = app.student(r.student);
    const docs = await ctx.act('produce every form for the award', () => [
      recommendationReport(r.report!, new Date()),
      registrarDocx(app.registrar(r.id).form, new Date()),
      ...(['request', 'decision', 'award', 'fee', 'appeal'] as const).map((kind) => noticeDocx({ kind, request: r.id, to: s.name, lines: [['Credits', String(r.award!.credits)]], body: kind === 'award' ? ['Credit awarded here may not transfer to other institutions.'] : [] }, new Date())),
    ]);
    expect(docs.length === 7 && docs.every(zip), 'the request, the report, the decision, the award notice with the transfer notice, the fee notice, the appeal form and the registrar record, as Word documents');
    return r;
  },
  'the-yearly-suny-credit-for-prior-learning-inv': async (app, ctx) => {
    const year = new Date(first(app, (x) => !!x.award).award!.at).getUTCFullYear();
    const inv = await ctx.act('run the yearly inventory', () => inventory(app.db, year));
    const all = inv.rows.at(-1)!;
    expect(all[0] === 'All' && Number(all[3]) === app.db.requests.filter((r) => r.award && new Date(r.award.at).getUTCFullYear() === year).length, 'every award of the year, straight out of the tool');
  },
  'three-models-from-different-families-deconstr': async (app, ctx) => {
    const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
    const ai = await ctx.act('open the AI review', () => app.aiView(evaluatorOf(app, r), r.id));
    expect(new Set(ai.rows.map((x) => x.family)).size >= 3, 'three model families');
    expect(ai.claims.some((c) => c.kind === 'learning') && ai.claims.every((c) => c.passages.length > 0), 'each decomposes the essay, every claim citing its passages');
    return r;
  },
  'when-the-university-turns-on-the-ai-review-ti': async (app, ctx) => {
    await ctx.act('the provost turns the AI tier on', () => app.setAiPaused(PEOPLE.auditor, false, 'The university turned the AI review tier on'));
    const r = first(app, (x) => x.status === 'with the Office of Prior Learning');
    await ctx.act('the Office assigns a reviewer', async () => {
      await app.postFee(PEOPLE.opl, r.id);
      await app.assign(PEOPLE.opl, r.id, app.candidates(r.id).find((c) => c.recommended)!.evaluator.id);
    });
    const ai = app.req(r.id).ai;
    const call = app.entries().find((e) => e.action === 'ai.review' && e.target === r.id);
    expect(!!ai && ai.leakOk && call?.detail?.['identityFieldsSent'] === 0, 'the essay is read headless, with no student information');
    const early = await ctx.act('the evaluator tries the AI review before scoring', () => refusal(() => app.aiView(evaluatorOf(app, app.req(r.id)), r.id)));
    expect(early !== null, 'the evaluator scores first');
    return r;
  },
};

/** Walks a statement one of the three ways, then checks the record for every forbidden thing. */
export async function walkAs(stem: string, way: Way, app: App, ctx: JourneyContext): Promise<void> {
  const w = WALKS[stem];
  if (!w) throw new Error(`no walk for ${stem}`);
  const before = versions(app);
  const r = await w(app, ctx);
  if (way === 'by-text') {
    const words = await ctx.act('read where it stands, in words', () => (r ? track(app.req(r.id).status, !!app.req(r.id).keyed) : track('awarded', true)));
    expect(words.now.length > 0 && words.next.length > 0, 'what happened and what happens next, in plain words');
  }
  checkForbids(app, ctx, before);
}

/** A walk already built for someone who does it often, taken from the message alone: it ends reading where things stand in words. */
export async function byText(app: App, ctx: JourneyContext, walk: (app: App, ctx: JourneyContext) => Promise<void>): Promise<void> {
  await walk(app, ctx);
  const r = app.db.requests.at(-1)!;
  const words = await ctx.act('read where it stands, in words', () => track(r.status, !!r.keyed));
  expect(words.now.length > 0 && words.next.length > 0, 'what happened and what happens next, in plain words');
}
