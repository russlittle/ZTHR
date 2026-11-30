/**
 * Journey by-text-a-student-tells-their-story-in-their-own-words-a. From the message alone: A student tells their story in their own words, attaches evidence of what they learned (documents, certificates, work samples, letters), and sees how it could count toward the program they want to start
 */
import { byText } from './walks.ts';
import { returningAStudentTellsTheirStoryInTheirOwnWords } from './returning-a-student-tells-their-story-in-their-own-words.ts';
import type { App, JourneyContext } from './kit.ts';

export async function byTextAStudentTellsTheirStoryInTheirOwnWordsA(app: App, ctx: JourneyContext): Promise<void> {
  await byText(app, ctx, returningAStudentTellsTheirStoryInTheirOwnWords);
}
