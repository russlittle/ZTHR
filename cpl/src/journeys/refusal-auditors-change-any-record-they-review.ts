/**
 * Journey refusal-auditors-change-any-record-they-review. Try to make this happen, and be refused plainly: auditors change any record they review.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalAuditorsChangeAnyRecordTheyReview(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as an auditor, try to approve a report', () => refusal(() => app.decide(PEOPLE.auditor, first(app, (x) => x.status === 'with the committee').id, 'approve', 'x')));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
