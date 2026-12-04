/**
 * Journey refusal-staff-see-anything-the-person-has-not-chosen-to-. Try to make this happen, and be refused plainly: staff see anything the person has not chosen to share
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalStaffSeeAnythingThePersonHasNotChosenTo(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('open a draft the student has not sent', () => refusal(() => app.viewRecord(PEOPLE.opl, first(app, (x) => x.status === 'draft').id, 'curious')));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
