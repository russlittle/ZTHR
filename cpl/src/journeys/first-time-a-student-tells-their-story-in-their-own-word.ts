/**
 * Journey first-time-a-student-tells-their-story-in-their-own-word. For the first time, with no help: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeAStudentTellsTheirStoryInTheirOwnWord(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  const left = await ctx.act('check nothing is missing', () => app.missing(r.id));
  expect(left.length === 0, `nothing missing (${left.join('; ')})`);
  const l = await ctx.act('see what counts as learning', () => app.layers(r.id));
  expect(l.passages.some((p) => p.tag === 'learning') && l.passages.some((p) => p.tag === 'experience'), 'learning and experience are told apart');
  await ctx.act('send it to the mentor', () => app.submit(PEOPLE.student, r.id));
  expect(app.req(r.id).status === 'with the mentor', 'it is with the mentor');
  checkForbids(app, ctx, before);
}
