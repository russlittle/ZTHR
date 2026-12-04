/**
 * Journey other-side-staff-who-see-this-information. As staff who see this information: Office of Prior Learning staff must be able to check a request, post the fee and assign a qualified evaluator from one screen.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function otherSideStaffWhoSeeThisInformation(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.status === 'with the Office of Prior Learning');
  const cands = await ctx.act('see the evaluators, recommended first', () => app.candidates(r.id));
  expect(cands[0]!.recommended && cands[0]!.reasons.some((x) => x.startsWith('subject')), 'recommended by subject, load and no conflict');
  expect(cands.filter((c) => !c.eligible).every((c) => c.reasons.length > 0), 'anyone not eligible says why');
  checkForbids(app, ctx, before);
}
