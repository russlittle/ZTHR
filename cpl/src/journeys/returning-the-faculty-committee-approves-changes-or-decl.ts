/**
 * Journey returning-the-faculty-committee-approves-changes-or-decl. As someone who does this often, quickly: The faculty committee approves, changes or declines recommendations and packages, one or many at a time, sets level, liberal arts status, General Education status and placement in the degree, and the reasons are kept
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningTheFacultyCommitteeApprovesChangesOrDecl(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const q = await ctx.act('open the queue', () => app.queue());
  await ctx.act('approve all', () => app.batchApprove(PEOPLE.committee, q.map((x) => x.summary.request), 'Meets the outcomes (sample).'));
  expect(app.queue().length === 0, 'the queue is cleared');
  checkForbids(app, ctx, before);
}
