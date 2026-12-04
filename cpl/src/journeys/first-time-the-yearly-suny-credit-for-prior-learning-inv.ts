/**
 * Journey first-time-the-yearly-suny-credit-for-prior-learning-inv. For the first time, with no help: The yearly SUNY credit for prior learning inventory is produced from the system
 */
import { walkAs } from './walks.ts';
import type { App, JourneyContext } from './kit.ts';

export async function firstTimeTheYearlySunyCreditForPriorLearningInv(app: App, ctx: JourneyContext): Promise<void> {
  await walkAs('the-yearly-suny-credit-for-prior-learning-inv', 'first-time', app, ctx);
}
