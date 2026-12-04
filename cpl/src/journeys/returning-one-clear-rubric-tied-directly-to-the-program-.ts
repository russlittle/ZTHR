/**
 * Journey returning-one-clear-rubric-tied-directly-to-the-program-. As someone who does this often, quickly: One clear rubric, tied directly to the program and course curriculum, is used by everyone who judges a request
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningOneClearRubricTiedDirectlyToTheProgram(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('one-clear-rubric-tied-directly-to-the-program', 'returning', app, ctx);
}
