/**
 * Journey refusal-a-recommendation-or-any-version-of-one-is-delete. Try to make this happen, and be refused plainly: a recommendation, or any version of one, is deleted
 */
import { assertKept } from '../parts/custom-assembly-every-recommendation-ai-and-huma/index.ts';
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalARecommendationOrAnyVersionOfOneIsDelete(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => x.recommendations.length > 1);
  const kept = JSON.parse(JSON.stringify(r.recommendations)) as typeof r.recommendations;
  const why = await ctx.act('try to drop the last version', () => refusal(() => assertKept(kept, kept.slice(0, -1))));
  expect(!!why && /kept/.test(why), 'refused plainly');
  expect(JSON.stringify(r.recommendations) === JSON.stringify(kept), 'nothing was deleted');
  checkForbids(app, ctx, before);
}
