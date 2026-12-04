/**
 * Journey refusal-information-technology-staff-read-essays-or-evid. Try to make this happen, and be refused plainly: information technology staff read essays or evidence while moving records.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalInformationTechnologyStaffReadEssaysOrEvid(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as IT staff, try to read an essay', () => refusal(() => app.viewRecord({ role: 'it' as never, id: 'it-1', name: 'IT (sample)' }, first(app, (x) => !!x.essay && x.status !== 'draft').id, 'migration')));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
