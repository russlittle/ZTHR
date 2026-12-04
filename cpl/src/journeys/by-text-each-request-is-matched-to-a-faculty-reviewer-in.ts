/**
 * Journey by-text-each-request-is-matched-to-a-faculty-reviewer-in. From the message alone: Each request is matched to a faculty reviewer in the right discipline who receives only the knowledge to be assessed, never the student's identity, until the blind score is recorded
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextEachRequestIsMatchedToAFacultyReviewerIn(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('each-request-is-matched-to-a-faculty-reviewer', 'by-text', app, ctx);
}
