/**
 * Journey low-vision-a-student-tells-their-story-in-their-own-word. With low vision mode and high contrast on: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function lowVisionAStudentTellsTheirStoryInTheirOwnWord(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  const shown = await ctx.act('read the story back as received, as text', () => app.req(r.id).essay!.received);
  expect(shown.startsWith('<pre') && shown.includes('I learned to evaluate'), 'the essay is shown as text a screen magnifier and reader can use');
  const l = await ctx.act('read each passage with its tag in words', () => app.layers(r.id));
  expect(l.passages.every((p) => ['learning', 'experience', 'both'].includes(p.tag)), 'tags are words, not colours only');
  checkForbids(app, ctx, before);
}
