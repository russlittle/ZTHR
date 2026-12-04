/**
 * Journey missing-input-which-staff-and-which-people-each-may-see. Without this, or with it out of date, be told plainly and come to no harm: which staff, and which people each may see
 */
import { ROLES } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function missingInputWhichStaffAndWhichPeopleEachMaySee(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const roles = await ctx.act('see which staff there are', () => ROLES);
  expect(roles.length === 7, 'every role is named');
  const ev = await ctx.act('see what an evaluator may see', () => app.visible(PEOPLE.evaluator));
  expect(ev.every((r) => r.assignment?.evaluator === PEOPLE.evaluator.id), 'an evaluator sees only requests assigned to them');
  const st = app.visible(PEOPLE.student);
  expect(st.every((r) => r.student === PEOPLE.student.id), 'a student sees only their own');
  checkForbids(app, ctx, before);
}
