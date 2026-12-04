/**
 * Journey first-time-awarded-credit-is-in-place-when-the-student-s. For the first time, with no help: Awarded credit is in place when the student starts their program, so they begin already part of the way there
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeAwardedCreditIsInPlaceWhenTheStudentS(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('awarded-credit-is-in-place-when-the-student-s', 'first-time', app, ctx);
}
