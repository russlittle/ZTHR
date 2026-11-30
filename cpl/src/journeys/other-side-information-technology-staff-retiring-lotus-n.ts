/**
 * Journey other-side-information-technology-staff-retiring-lotus-n. As information technology staff, retiring Lotus Notes: Everything is configurable without changing code: which models sit in each seat and from which provider, how far apart scores may be before a rerun, rubrics and curricula, programs and courses, matching rules, which steps are on (AI tier, interview, committee batch actions), forms and notices, sign-in, storage, email and the student information system connection.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideInformationTechnologyStaffRetiringLotusN(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  await ctx.act('change how far apart seats may be, in settings', () => { app.db.settings.perCriterion = 2; });
  const r = first(app, (x) => !!x.ai);
  const ai = await ctx.act('run the review again with the new setting', () => app.runAi(r.id));
  expect(ai.rows.every((x) => !!x.model && !!x.family), 'each seat names its model and family, from configuration');
  expect(app.db.map.version.startsWith('catalog-'), 'the curriculum is data with a version, not code');
  checkForbids(app, ctx, before);
}
