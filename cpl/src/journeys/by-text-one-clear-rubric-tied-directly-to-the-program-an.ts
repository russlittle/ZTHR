/**
 * Journey by-text-one-clear-rubric-tied-directly-to-the-program-an. From the message alone: One clear rubric, tied directly to the program and course curriculum, is used by everyone who judges a request
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextOneClearRubricTiedDirectlyToTheProgramAn(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('one-clear-rubric-tied-directly-to-the-program', 'by-text', app, ctx);
}
