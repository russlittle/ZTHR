/**
 * Journey by-text-every-view-change-and-decision-is-recorded-with. From the message alone: Every view, change and decision is recorded with who, when and why in a log nobody can edit or delete
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextEveryViewChangeAndDecisionIsRecordedWith(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('every-view-change-and-decision-is-recorded', 'by-text', app, ctx);
}
