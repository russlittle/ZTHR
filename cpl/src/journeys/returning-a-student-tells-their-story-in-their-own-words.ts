/**
 * Journey returning-a-student-tells-their-story-in-their-own-words. As someone who does this often, quickly: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningAStudentTellsTheirStoryInTheirOwnWords(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  await ctx.act('send it', () => app.submit(PEOPLE.student, r.id));
  expect(app.req(r.id).essay!.text.includes('I learned to evaluate'), 'the story is kept as written');
  checkForbids(app, ctx, before);
}
