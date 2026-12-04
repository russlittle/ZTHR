/**
 * Journey by-text-awarded-credit-is-in-place-when-the-student-star. From the message alone: Awarded credit is in place when the student starts their program, so they begin already part of the way there
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAwardedCreditIsInPlaceWhenTheStudentStar(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('awarded-credit-is-in-place-when-the-student-s', 'by-text', app, ctx);
}
