/**
 * Journey first-time-all-three-ai-scores-are-shown-side-by-side-if. For the first time, with no help: All three AI scores are shown side by side; if they disagree by more than an agreed amount the review reruns, and a remaining split is shown as a split
 */
import { checkForbids, evaluatorOf, expect, first, newStory, PEOPLE, refusal, studentOf, versions, type App, type JourneyContext } from './kit.ts';

export async function firstTimeAllThreeAiScoresAreShownSideBySideIf(app: App, ctx: JourneyContext): Promise<void> {
  const before = versions(app);
  const r = first(app, (x) => !!x.ai && !!x.assignment?.blind);
  const ai = await ctx.act('open the AI review after the blind score', () => app.aiView(evaluatorOf(app, r), r.id));
  expect(ai.rows.length === 3 && new Set(ai.rows.map((x) => x.family)).size === 3, 'three seats from three families, side by side');
  expect(['agreed', 'split', 'incomplete'].includes(ai.status) && ai.why.length === ai.rounds, 'whether they agreed, reran or split is said plainly');
  checkForbids(app, ctx, before);
}
