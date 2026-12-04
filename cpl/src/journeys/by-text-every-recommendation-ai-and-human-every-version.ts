/**
 * Journey by-text-every-recommendation-ai-and-human-every-version. From the message alone: Every recommendation, AI and human, every version, is stored with the rubric and curriculum version it used
 */
import { byText } from './walks.ts';
import { returningEveryRecommendationAiAndHumanEveryVersio } from './returning-every-recommendation-ai-and-human-every-versio.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextEveryRecommendationAiAndHumanEveryVersion(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningEveryRecommendationAiAndHumanEveryVersio);
}
