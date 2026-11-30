/**
 * Journey returning-a-fully-working-copy-with-sample-programs-stud. As someone who does this often, quickly: A fully working copy with sample programs, students and essays runs on our server for review, and a download sets it up in SUNY Empire's own Azure subscription to run and test
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningAFullyWorkingCopyWithSampleProgramsStud(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const log = await ctx.act('check the log', () => app.checkLog());
  expect(log.ok && app.db.requests.length > 20, 'the copy is there with its history');
  checkForbids(app, ctx, before);
}
