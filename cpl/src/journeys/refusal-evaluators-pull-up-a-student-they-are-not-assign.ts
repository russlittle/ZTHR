/**
 * Journey refusal-evaluators-pull-up-a-student-they-are-not-assign. Try to make this happen, and be refused plainly: evaluators pull up a student they are not assigned to.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalEvaluatorsPullUpAStudentTheyAreNotAssign(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('as another evaluator, try to open the interview', () => refusal(() => app.interview({ role: 'evaluator', id: 'ev-grant', name: 'x' }, first(app, (x) => !!x.assignment?.blind && x.assignment.evaluator !== 'ev-grant').id)));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
