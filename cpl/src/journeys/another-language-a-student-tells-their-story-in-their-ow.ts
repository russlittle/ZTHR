/**
 * Journey another-language-a-student-tells-their-story-in-their-ow. With the app in Spanish: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start
 */
import { missing, PROMPTS } from '../parts/custom-assembly-a-student-tells-their-story-in-t/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function anotherLanguageAStudentTellsTheirStoryInTheirOw(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  const prompts = await ctx.act('read the writing prompts in Spanish', () => PROMPTS.es);
  expect(prompts.length === 3 && prompts.every((p) => /[¿?]/.test(p)), 'the prompts are in Spanish');
  const gaps = await ctx.act('see what is missing, in Spanish', () => missing({ words: 12, evidence: 0, courses: 1, title: 'x', credits: 4 }, 'es'));
  expect(gaps.some((g) => /descripción del aprendizaje/.test(g)), 'what is missing is said in Spanish');
  const l = await ctx.act('see how it could count', () => app.layers(r.id));
  expect(l.fits.length === 2, 'the courses are shown side by side');
  checkForbids(app, ctx, before);
}
