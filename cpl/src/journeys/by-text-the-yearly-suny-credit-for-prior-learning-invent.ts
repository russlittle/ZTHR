/**
 * Journey by-text-the-yearly-suny-credit-for-prior-learning-invent. From the message alone: The yearly SUNY credit for prior learning inventory is produced from the system
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextTheYearlySunyCreditForPriorLearningInvent(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-yearly-suny-credit-for-prior-learning-inv', 'by-text', app, ctx);
}
