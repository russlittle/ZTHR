/**
 * Journey by-text-learning-can-be-put-together-as-one-holistic-pac. From the message alone: Learning can be put together as one holistic package for credit across several courses as part of a continuing education program, moving through evaluation, award, forms and the student information system as one request with its parts kept separate
 */
import { byText } from './walks.ts';
import { returningLearningCanBePutTogetherAsOneHolisticP } from './returning-learning-can-be-put-together-as-one-holistic-p.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextLearningCanBePutTogetherAsOneHolisticPac(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningLearningCanBePutTogetherAsOneHolisticP);
}
