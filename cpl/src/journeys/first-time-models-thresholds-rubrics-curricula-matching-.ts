/**
 * Journey first-time-models-thresholds-rubrics-curricula-matching-. For the first time, with no help: Models, thresholds, rubrics, curricula, matching, steps, forms, sign-in, storage, email and the student information system connection are all configurable without code changes
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeModelsThresholdsRubricsCurriculaMatching(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('models-thresholds-rubrics-curricula-matching', 'first-time', app, ctx);
}
