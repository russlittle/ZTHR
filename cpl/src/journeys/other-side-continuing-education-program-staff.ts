/**
 * Journey other-side-continuing-education-program-staff. As continuing education program staff: continuing education program staff must be able to see which learning in a package counts toward each course of their program.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideContinuingEducationProgramStaff(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.passages && x.courses.length > 1);
  const l = await ctx.act('see which learning counts toward each course', () => app.layers(r.id));
  expect(l.pkg.parts.every((p) => Array.isArray(p.passages) && p.met.every((m) => typeof m === 'string')), 'each course lists the passages and outcomes it counts');
  checkForbids(app, ctx, before);
}
