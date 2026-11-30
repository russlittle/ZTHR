/**
 * Journey returning-the-evaluator-sees-the-essay-its-decomposition. As someone who does this often, quickly: The evaluator sees the essay, its decomposition, the mapping, evidence, degree plan and any AI review side by side, interviews the student in real time, and submits a recommendation report that starts pre-filled and cannot be sent without every required section
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningTheEvaluatorSeesTheEssayItsDecomposition(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-evaluator-sees-the-essay-its-decompositio', 'returning', app, ctx);
}
