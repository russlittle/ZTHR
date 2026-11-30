/**
 * Journey first-time-the-student-can-see-where-the-request-stands-. For the first time, with no help: The student can see where the request stands at every step
 */
import { track } from '../parts/custom-assembly-the-student-can-see-where-the-re/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeTheStudentCanSeeWhereTheRequestStands(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.status === 'with an evaluator');
  const t = await ctx.act('open where it stands', () => track(app.req(r.id).status));
  expect(t.steps.length === 5 && t.steps.some((s) => s.state === 'now') && t.next.length > 0, 'the step, what is done and what comes next');
  checkForbids(app, ctx, before);
}
