/**
 * Journey returning-every-recommendation-ai-and-human-every-versio. As someone who does this often, quickly: Every recommendation, AI and human, every version, is stored with the rubric and curriculum version it used
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningEveryRecommendationAiAndHumanEveryVersio(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award);
  const vs = await ctx.act('open the history', () => r.recommendations);
  expect(vs.map((v) => v.version).join() === vs.map((_, i) => i + 1).join(), 'versions are numbered in order, none missing');
  checkForbids(app, ctx, before);
}
