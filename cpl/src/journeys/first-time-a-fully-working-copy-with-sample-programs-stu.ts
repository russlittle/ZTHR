/**
 * Journey first-time-a-fully-working-copy-with-sample-programs-stu. For the first time, with no help: A fully working copy with sample programs, students and essays runs on our server for review, and a download sets it up in SUNY Empire's own Azure subscription to run and test
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeAFullyWorkingCopyWithSampleProgramsStu(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const programs = await ctx.act('open the review copy and see the sample programs', () => app.db.map.programs);
  expect(programs.length === 6 && app.db.map.sample, 'six programs from the catalog snapshot, marked sample');
  const stages = await ctx.act('see sample requests at every stage', () => new Set(app.db.requests.map((r) => r.status)));
  for (const s of ['draft', 'with the mentor', 'with the Office of Prior Learning', 'with an evaluator', 'with the committee', 'awarded', 'declined']) expect(stages.has(s as never), `a sample request ${s}`);
  const log = await ctx.act('check the log is unbroken', () => app.checkLog());
  expect(log.ok, 'the audit log is unbroken');
  checkForbids(app, ctx, before);
}
