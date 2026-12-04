/**
 * Journey first-time-one-clear-rubric-tied-directly-to-the-program. For the first time, with no help: One clear rubric, tied directly to the program and course curriculum, is used by everyone who judges a request
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeOneClearRubricTiedDirectlyToTheProgram(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('one-clear-rubric-tied-directly-to-the-program', 'first-time', app, ctx);
}
