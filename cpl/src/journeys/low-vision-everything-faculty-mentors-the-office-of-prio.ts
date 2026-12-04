/**
 * Journey low-vision-everything-faculty-mentors-the-office-of-prio. With low vision mode and high contrast on: Everything faculty, mentors, the Office of Prior Learning and the committee do in the Lotus Notes tool today can be done in the new tool, in the same words, with less typing and fewer steps, and without training beyond a short guide
 */
import { walkAs } from './walks.ts';
import { expect, first, type App, type JourneyContext } from './kit.ts';

export async function lowVisionEverythingFacultyMentorsTheOfficeOfPrio(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('everything-faculty-mentors-the-office-of-prior-l', 'returning', app, ctx);
  const r = first(app, (x) => !!x.passages);
  const words = await ctx.act('read each passage with its tag in words', () => app.layers(r.id).passages);
  expect(words.every((p) => ['learning', 'experience', 'both'].includes(p.tag)), 'tags are words a screen reader says, not colours only');
}
