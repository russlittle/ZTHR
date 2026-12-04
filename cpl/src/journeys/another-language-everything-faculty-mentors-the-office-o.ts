/**
 * Journey another-language-everything-faculty-mentors-the-office-o. With the app in Spanish: Everything faculty, mentors, the Office of Prior Learning and the committee do in the Lotus Notes tool today can be done in the new tool, in the same words, with less typing and fewer steps, and without training beyond a short guide
 */
import { missing, PROMPTS } from '../parts/custom-assembly-a-student-tells-their-story-in-t/index.ts';
import { walkAs } from './walks.ts';
import { expect, type App, type JourneyContext } from './kit.ts';

export async function anotherLanguageEverythingFacultyMentorsTheOfficeO(app: App, ctx: JourneyContext): Promise<void> {
  const es = await ctx.act('read the prompts and what is missing, in Spanish', () => [...PROMPTS.es, ...missing({ words: 0, evidence: 0, courses: 0, title: '', credits: 0 }, 'es')]);
  expect(es.every((t) => /[áéíóúñ¿]|al menos|un /.test(t)), 'the words a student reads are in Spanish');
  await walkAs('everything-faculty-mentors-the-office-of-prior-l', 'returning', app, ctx);
}
