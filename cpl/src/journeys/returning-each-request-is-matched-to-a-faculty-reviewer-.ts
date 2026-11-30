/**
 * Journey returning-each-request-is-matched-to-a-faculty-reviewer-. As someone who does this often, quickly: Each request is matched to a faculty reviewer in the right discipline who receives only the knowledge to be assessed, never the student's identity, until the blind score is recorded
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningEachRequestIsMatchedToAFacultyReviewer(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('each-request-is-matched-to-a-faculty-reviewer', 'returning', app, ctx);
}
