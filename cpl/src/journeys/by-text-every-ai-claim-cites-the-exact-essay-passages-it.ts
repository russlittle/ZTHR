/**
 * Journey by-text-every-ai-claim-cites-the-exact-essay-passages-it. From the message alone: Every AI claim cites the exact essay passages it rests on, and plain code rejects any answer whose citations or outcomes do not exist or whose scores fall outside the rubric
 */
import { byText } from './walks.ts';
import { returningEveryAiClaimCitesTheExactEssayPassages } from './returning-every-ai-claim-cites-the-exact-essay-passages-.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextEveryAiClaimCitesTheExactEssayPassagesIt(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningEveryAiClaimCitesTheExactEssayPassages);
}
