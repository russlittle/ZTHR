/**
 * Journey refusal-staff-who-see-this-information-see-a-request-the. Try to make this happen, and be refused plainly: staff who see this information see a request they are not assigned to.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalStaffWhoSeeThisInformationSeeARequestThe(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('open a request assigned to someone else', () => refusal(() => app.blindView({ role: 'evaluator', id: 'ev-osei', name: 'x' }, first(app, (x) => !!x.assignment && x.assignment.evaluator !== 'ev-osei').id)));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
