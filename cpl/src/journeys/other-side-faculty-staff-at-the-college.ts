/**
 * Journey other-side-faculty-staff-at-the-college. As Faculty staff, at the college: SUNY: Policy 2023-8 on Award of Academic Credit by Evaluation (faculty oversight, credit applying to General Education, Transfer Paths and majors, the yearly inventory, fees by service); Seamless Transfer and the General Education framework; and the SUNY Systemwide AI Policy, which puts ultimate accountability for anything AI touches on people, calls for bias reviews of higher-risk uses, asks that people affected understand how AI shaped a decision about them, and requires each campus to publish its AI policy by the end of 2026. The AI tier is built to pass SUNY Empire's review under that policy.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideFacultyStaffAtTheCollege(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award);
  const a = await ctx.act('read the award the committee made', () => r.award!);
  expect(a.decision.byRole === 'committee' && !!a.placement && a.grade === null && a.inGpa === false, 'faculty decide; credit has no grade and is not in the GPA');
  checkForbids(app, ctx, before);
}
