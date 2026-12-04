/**
 * Journey returning-awarded-credit-is-in-place-when-the-student-st. As someone who does this often, quickly: Awarded credit is in place when the student starts their program, so they begin already part of the way there
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningAwardedCreditIsInPlaceWhenTheStudentSt(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('awarded-credit-is-in-place-when-the-student-s', 'returning', app, ctx);
}
