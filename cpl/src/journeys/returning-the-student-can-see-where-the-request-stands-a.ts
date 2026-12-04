/**
 * Journey returning-the-student-can-see-where-the-request-stands-a. As someone who does this often, quickly: The student can see where the request stands at every step
 */
import { track } from '../parts/custom-assembly-the-student-can-see-where-the-re/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningTheStudentCanSeeWhereTheRequestStandsA(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.status === 'awarded');
  const t = await ctx.act('check it', () => track(r.status, !!r.keyed));
  expect(/may not transfer/.test(t.next), 'the award notice says credit may not transfer');
  checkForbids(app, ctx, before);
}
