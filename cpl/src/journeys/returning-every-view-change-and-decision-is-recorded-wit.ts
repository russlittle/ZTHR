/**
 * Journey returning-every-view-change-and-decision-is-recorded-wit. As someone who does this often, quickly: Every view, change and decision is recorded with who, when and why in a log nobody can edit or delete
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function returningEveryViewChangeAndDecisionIsRecordedWit(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('every-view-change-and-decision-is-recorded', 'returning', app, ctx);
}
