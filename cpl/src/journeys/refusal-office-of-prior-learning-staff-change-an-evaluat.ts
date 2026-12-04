/**
 * Journey refusal-office-of-prior-learning-staff-change-an-evaluat. Try to make this happen, and be refused plainly: Office of Prior Learning staff change an evaluator's scores or a committee decision.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalOfficeOfPriorLearningStaffChangeAnEvaluat(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as the Office, try to change a decision', () => refusal(() => app.decide(PEOPLE.opl, first(app, (x) => x.status === 'with the committee').id, 'change', 'x', { credits: 8 })));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
