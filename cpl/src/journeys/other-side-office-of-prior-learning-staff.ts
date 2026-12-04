/**
 * Journey other-side-office-of-prior-learning-staff. As Office of Prior Learning staff: A FERPA view, for the auditor and the provost's office: every disclosure of a student's record (who saw it, when, why), every model call with proof that no identifying detail went out (the leak check's result for that call), and the model provider agreements on file.
 */
import { disclosures, modelCalls, reprove } from '../parts/custom-assembly-a-ferpa-view-for-the-auditor-and/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideOfficeOfPriorLearningStaff(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.status === 'with the Office of Prior Learning');
  const c = await ctx.act('check the request', () => app.completeness(r.id));
  expect(c.ok, 'complete');
  await ctx.act('post the fee', () => app.postFee(PEOPLE.opl, r.id));
  const cands = app.candidates(r.id);
  const rec = cands.find((x) => x.recommended)!;
  await ctx.act('assign the recommended evaluator', () => app.assign(PEOPLE.opl, r.id, rec.evaluator.id));
  expect(app.req(r.id).status === 'with an evaluator' && rec.reasons.length > 0, 'assigned, with why');
  expect(disclosures(app.entries()).length > 0, 'the FERPA view lists disclosures');
  checkForbids(app, ctx, before);
}
