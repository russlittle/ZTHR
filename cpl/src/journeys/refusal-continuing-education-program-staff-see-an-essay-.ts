/**
 * Journey refusal-continuing-education-program-staff-see-an-essay-. Try to make this happen, and be refused plainly: continuing education program staff see an essay outside their own program.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalContinuingEducationProgramStaffSeeAnEssay(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as program staff, try to open an essay', () => refusal(() => app.blindView({ role: 'ce' as never, id: 'ce-1', name: 'program staff (sample)' }, first(app, (x) => !!x.assignment).id)));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
