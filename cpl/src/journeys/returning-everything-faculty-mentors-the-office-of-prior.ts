/**
 * Journey returning-everything-faculty-mentors-the-office-of-prior. As someone who does this often, quickly: Everything faculty, mentors, the Office of Prior Learning and the committee do in the Lotus Notes tool today can be done in the new tool, in the same words, with less typing and fewer steps, and without training beyond a short guide
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningEverythingFacultyMentorsTheOfficeOfPrior(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('everything-faculty-mentors-the-office-of-prior-l', 'returning', app, ctx);
}
