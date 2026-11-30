/**
 * Journey by-text-the-faculty-committee-approves-changes-or-declin. From the message alone: The faculty committee approves, changes or declines recommendations and packages, one or many at a time, sets level, liberal arts status, General Education status and placement in the degree, and the reasons are kept
 */
import { byText } from './walks.ts';
import { returningTheFacultyCommitteeApprovesChangesOrDecl } from './returning-the-faculty-committee-approves-changes-or-decl.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextTheFacultyCommitteeApprovesChangesOrDeclin(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningTheFacultyCommitteeApprovesChangesOrDecl);
}
