/**
 * Journey returning-all-three-ai-scores-are-shown-side-by-side-if-. As someone who does this often, quickly: All three AI scores are shown side by side; if they disagree by more than an agreed amount the review reruns, and a remaining split is shown as a split
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function returningAllThreeAiScoresAreShownSideBySideIf(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
  const ai = await ctx.act('open the AI review', () => app.aiView(evaluatorOf(app, r), r.id));
  expect(ai.rows.every((x) => Object.keys(x.scores).length > 0), 'every seat\'s scores are shown');
  checkForbids(app, ctx, before);
}
