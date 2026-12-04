/**
 * Journey by-text-all-three-ai-scores-are-shown-side-by-side-if-th. From the message alone: All three AI scores are shown side by side; if they disagree by more than an agreed amount the review reruns, and a remaining split is shown as a split
 */
import { byText } from './walks.ts';
import { returningAllThreeAiScoresAreShownSideBySideIf } from './returning-all-three-ai-scores-are-shown-side-by-side-if-.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAllThreeAiScoresAreShownSideBySideIfTh(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningAllThreeAiScoresAreShownSideBySideIf);
}
