/**
 * Journey returning-when-the-university-turns-on-the-ai-review-tie. As someone who does this often, quickly: When the university turns on the AI review tier, the essay is stripped of identifying details by plain code, decomposed by three models from different families, aligned with program and course outcomes, and scored against the rubric
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningWhenTheUniversityTurnsOnTheAiReviewTie(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('when-the-university-turns-on-the-ai-review-ti', 'returning', app, ctx);
}
