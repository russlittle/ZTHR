/**
 * Journey first-time-every-recommendation-ai-and-human-every-versi. For the first time, with no help: Every recommendation, AI and human, every version, is stored with the rubric and curriculum version it used
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeEveryRecommendationAiAndHumanEveryVersi(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.award && !!x.ai);
  const vs = await ctx.act('open the recommendation history', () => r.recommendations);
  for (const k of ['ai', 'synthesis', 'evaluator', 'committee']) expect(vs.some((v) => v.kind === k), `a ${k} version is kept`);
  expect(vs.every((v) => v.mapVersion && v.version > 0), 'each version carries the curriculum version');
  checkForbids(app, ctx, before);
}
