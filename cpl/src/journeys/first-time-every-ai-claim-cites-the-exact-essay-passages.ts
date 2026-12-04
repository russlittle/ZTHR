/**
 * Journey first-time-every-ai-claim-cites-the-exact-essay-passages. For the first time, with no help: Every AI claim cites the exact essay passages it rests on, and plain code rejects any answer whose citations or outcomes do not exist or whose scores fall outside the rubric
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeEveryAiClaimCitesTheExactEssayPassages(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
  const ai = await ctx.act('open the AI review', () => app.aiView(evaluatorOf(app, r), r.id));
  const ns = new Set((r.passages ?? []).map((p) => p.n));
  expect(ai.claims.length > 0 && ai.claims.every((c) => c.passages.length > 0 && c.passages.every((n) => ns.has(n))), 'every claim cites passages that exist');
  expect(ai.claims.filter((c) => c.kind === 'experience').every((c) => c.targets.length === 0), 'experience is never credited');
  expect(ai.synthesisProblems.length === 0, 'the synthesis passed the plain-code checks');
  checkForbids(app, ctx, before);
}
