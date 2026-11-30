/**
 * Journey by-text-a-fully-working-copy-with-sample-programs-studen. From the message alone: A fully working copy with sample programs, students and essays runs on our server for review, and a download sets it up in SUNY Empire's own Azure subscription to run and test
 */
import { byText } from './walks.ts';
import { returningAFullyWorkingCopyWithSampleProgramsStud } from './returning-a-fully-working-copy-with-sample-programs-stud.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAFullyWorkingCopyWithSampleProgramsStuden(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningAFullyWorkingCopyWithSampleProgramsStud);
}
