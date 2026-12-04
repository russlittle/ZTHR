/**
 * Journey other-side-auditors-and-the-provost-s-office. As auditors and the provost's office: A FERPA view, for the auditor and the provost's office: every disclosure of a student's record (who saw it, when, why), every model call with proof that no identifying detail went out (the leak check's result for that call), and the model provider agreements on file.
 */
import { disclosures, modelCalls, reprove } from '../parts/custom-assembly-a-ferpa-view-for-the-auditor-and/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideAuditorsAndTheProvostSOffice(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award);
  await ctx.act('open a record, saying why', () => app.viewRecord(PEOPLE.auditor, r.id, 'Annual FERPA review (sample).'));
  const d = await ctx.act('see every disclosure', () => disclosures(app.entries()));
  expect(d.some((x) => x.request === r.id && x.why.includes('FERPA review')), 'the disclosure is listed with who, when and why');
  const calls = await ctx.act('see every model call and its leak check', () => modelCalls(app.entries()));
  expect(calls.length > 0 && calls.every((c) => c.leakOk && c.identityFieldsSent === 0), 'no identity went out');
  expect(reprove(app.db).every((x) => x.ok), 'plain code re-proves it from the stored passages');
  checkForbids(app, ctx, before);
}
