/**
 * Journey first-time-every-view-change-and-decision-is-recorded-wi. For the first time, with no help: Every view, change and decision is recorded with who, when and why in a log nobody can edit or delete
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeEveryViewChangeAndDecisionIsRecordedWi(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('every-view-change-and-decision-is-recorded', 'first-time', app, ctx);
}
