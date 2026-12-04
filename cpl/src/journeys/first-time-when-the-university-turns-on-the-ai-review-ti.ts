/**
 * Journey first-time-when-the-university-turns-on-the-ai-review-ti. For the first time, with no help: When the university turns on the AI review tier, the essay is stripped of identifying details by plain code, decomposed by three models from different families, aligned with program and course outcomes, and scored against the rubric
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeWhenTheUniversityTurnsOnTheAiReviewTi(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('when-the-university-turns-on-the-ai-review-ti', 'first-time', app, ctx);
}
