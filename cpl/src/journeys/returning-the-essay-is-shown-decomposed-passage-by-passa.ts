/**
 * Journey returning-the-essay-is-shown-decomposed-passage-by-passa. As someone who does this often, quickly: The essay is shown decomposed, passage by passage, into learning (knowledge, skills, abilities) and experience (what was done, where, for how long), so everyone can see what can earn credit and what is context
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningTheEssayIsShownDecomposedPassageByPassa(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-essay-is-shown-decomposed-passage-by-passa', 'returning', app, ctx);
}
