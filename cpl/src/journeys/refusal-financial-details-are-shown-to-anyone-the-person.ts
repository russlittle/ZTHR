/**
 * Journey refusal-financial-details-are-shown-to-anyone-the-person. Try to make this happen, and be refused plainly: financial details are shown to anyone the person has not allowed
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalFinancialDetailsAreShownToAnyoneThePerson(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as the student, try to record the fee as paid', () => refusal(() => app.markFeePaid(PEOPLE.student, first(app, (x) => !!x.fee).id)));
  expect(!!why, 'it was refused');
  expect(app.db.requests.every((r) => !r.fee || Object.keys(r.fee).every((k) => ['amount', 'postedAt', 'paid', 'paidAt'].includes(k))), 'only posted and paid are kept');
  checkForbids(app, ctx, before);
}
