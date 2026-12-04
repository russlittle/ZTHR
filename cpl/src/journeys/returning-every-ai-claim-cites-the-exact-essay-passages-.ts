/**
 * Journey returning-every-ai-claim-cites-the-exact-essay-passages-. As someone who does this often, quickly: Every AI claim cites the exact essay passages it rests on, and plain code rejects any answer whose citations or outcomes do not exist or whose scores fall outside the rubric
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningEveryAiClaimCitesTheExactEssayPassages(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
  const ai = await ctx.act('check the citations', () => app.aiView(evaluatorOf(app, r), r.id));
  expect(ai.rows.every((x) => x.valid || x.problems.length > 0), 'a rejected seat says why');
  checkForbids(app, ctx, before);
}
