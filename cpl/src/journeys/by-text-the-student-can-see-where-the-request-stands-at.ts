/**
 * Journey by-text-the-student-can-see-where-the-request-stands-at. From the message alone: The student can see where the request stands at every step
 */
import { byText } from './walks.ts';
import { returningTheStudentCanSeeWhereTheRequestStandsA } from './returning-the-student-can-see-where-the-request-stands-a.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextTheStudentCanSeeWhereTheRequestStandsAt(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningTheStudentCanSeeWhereTheRequestStandsA);
}
