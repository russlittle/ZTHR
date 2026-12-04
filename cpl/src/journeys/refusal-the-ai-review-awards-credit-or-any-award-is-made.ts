/**
 * Journey refusal-the-ai-review-awards-credit-or-any-award-is-made. Try to make this happen, and be refused plainly: the AI review awards credit, or any award is made without a person deciding it.
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function refusalTheAiReviewAwardsCreditOrAnyAwardIsMade(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const why = await ctx.act('let the AI award', () => refusal(() => app.tryAward({ role: 'committee', id: 'ai-panel', name: 'AI review panel', kind: 'ai' }, first(app, (x) => x.status === 'with the committee').id)));
  expect(!!why, 'it was refused');
  checkForbids(app, ctx, before);
}
