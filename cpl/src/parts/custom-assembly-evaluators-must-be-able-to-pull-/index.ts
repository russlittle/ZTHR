/**
 * The interview workspace. Once the blind score is recorded, the evaluator assigned to a request, and only that
 * evaluator, opens one screen with the student's name, the essay, the rubric scores, the evidence, and the AI's
 * and their own recommendations together, with a place for notes as the interview happens and questions
 * suggested from the gaps in the mapping. The evaluator makes the call; the AI's numbers are a starting point.
 */
import { identityBarrier, type Assigned } from '../custom-assembly-an-evaluator-can-score-before-se/index.ts';

export interface Gap {
  readonly outcome: string;
  readonly text: string;
}

/** Questions for the interview, one per gap, in the words of the outcome. */
export function suggestedQuestions(gaps: readonly Gap[], max = 5): string[] {
  return gaps.slice(0, max).map((g) => `Tell me about a time you had to ${g.text.charAt(0).toLowerCase()}${g.text.slice(1)}. What did you do, and how did you know it worked?`);
}

/** Opens the workspace, or says plainly why not. */
export function openWorkspace<T>(a: Assigned | undefined, evaluator: string, build: () => T): T {
  const why = identityBarrier(a, evaluator);
  if (why) throw new Error(why);
  return build();
}
