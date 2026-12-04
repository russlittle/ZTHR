/**
 * Journey refusal-faculty-staff-see-a-student-s-identity-before-th. Try to make this happen, and be refused plainly: faculty staff see a student's identity before their blind score is recorded.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalFacultyStaffSeeAStudentSIdentityBeforeTh(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('open the student before scoring', () => refusal(() => (() => { const r = first(app, (x) => !!x.assignment && !x.assignment.blind && x.status === 'with an evaluator'); return app.interview(evaluatorOf(app, r), r.id); })()));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
