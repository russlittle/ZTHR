/**
 * Journey first-time-learning-can-be-put-together-as-one-holistic-. For the first time, with no help: Learning can be put together as one holistic package for credit across several courses as part of a continuing education program, moving through evaluation, award, forms and the student information system as one request with its parts kept separate
 */
import { assertOnce } from '../parts/custom-assembly-learning-can-be-put-together-as-/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeLearningCanBePutTogetherAsOneHolistic(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = await newStory(app, ctx);
  await ctx.act('add a third course to the package', () => app.setPlan(PEOPLE.student, r.id, { courses: ['BUSN 3122', 'MGMT 4030', 'HRMS 4015'] }));
  const l = await ctx.act('see the package', () => app.layers(r.id));
  assertOnce(l.pkg);
  expect(l.pkg.parts.length === 3 && l.pkg.parts.filter((p) => p.included).length > 0, 'one package across courses, parts kept separate');
  checkForbids(app, ctx, before);
}
