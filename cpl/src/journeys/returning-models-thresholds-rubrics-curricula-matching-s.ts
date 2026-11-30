/**
 * Journey returning-models-thresholds-rubrics-curricula-matching-s. As someone who does this often, quickly: Models, thresholds, rubrics, curricula, matching, steps, forms, sign-in, storage, email and the student information system connection are all configurable without code changes
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningModelsThresholdsRubricsCurriculaMatchingS(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('models-thresholds-rubrics-curricula-matching', 'returning', app, ctx);
}
