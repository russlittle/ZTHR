/**
 * Journey by-text-models-thresholds-rubrics-curricula-matching-ste. From the message alone: Models, thresholds, rubrics, curricula, matching, steps, forms, sign-in, storage, email and the student information system connection are all configurable without code changes
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextModelsThresholdsRubricsCurriculaMatchingSte(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('models-thresholds-rubrics-curricula-matching', 'by-text', app, ctx);
}
