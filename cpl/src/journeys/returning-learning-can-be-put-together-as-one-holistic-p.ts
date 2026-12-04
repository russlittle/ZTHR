/**
 * Journey returning-learning-can-be-put-together-as-one-holistic-p. As someone who does this often, quickly: Learning can be put together as one holistic package for credit across several courses as part of a continuing education program, moving through evaluation, award, forms and the student information system as one request with its parts kept separate
 */
import { assertOnce } from '../parts/custom-assembly-learning-can-be-put-together-as-/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningLearningCanBePutTogetherAsOneHolisticP(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.passages && x.courses.length > 1);
  const l = await ctx.act('open the package', () => app.layers(r.id));
  assertOnce(l.pkg);
  checkForbids(app, ctx, before);
}
