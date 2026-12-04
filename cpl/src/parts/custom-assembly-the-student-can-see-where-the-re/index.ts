/**
 * Where the request stands, at every step, in the student's words: the five steps, which are done, which is now,
 * and what happens next. When AI helped review the learning, the student is told so and can ask for a review by
 * people only.
 */
export type Status = 'draft' | 'with the mentor' | 'with the Office of Prior Learning' | 'with an evaluator' | 'with the committee' | 'awarded' | 'declined' | 'withdrawn';

export const STEPS = ['Tell your story', 'Mentor reviews', 'Faculty evaluate', 'Committee decides', 'Credit on your record'] as const;

const AT: Record<Status, number> = { draft: 0, 'with the mentor': 1, 'with the Office of Prior Learning': 2, 'with an evaluator': 2, 'with the committee': 3, awarded: 4, declined: 3, withdrawn: 0 };

const NEXT: Record<Status, string> = {
  draft: 'Finish your story, then send it to your mentor.',
  'with the mentor': 'Your mentor reviews it and sends it to the Office of Prior Learning.',
  'with the Office of Prior Learning': 'The Office checks it, posts the assessment fee and assigns a faculty evaluator.',
  'with an evaluator': 'A faculty evaluator reads your learning, then asks you for a short video interview.',
  'with the committee': 'The faculty committee reviews the recommendation and decides.',
  awarded: 'The credit is awarded. It carries no grade and is not counted in your GPA, and it may not transfer to other institutions.',
  declined: 'The committee did not award credit. You can appeal through the Student Academic Appeals policy.',
  withdrawn: 'You withdrew this request. You can start a new one at any time.',
};

export interface Tracker {
  readonly now: string;
  readonly next: string;
  readonly steps: readonly { readonly label: string; readonly state: 'done' | 'now' | 'to come' }[];
}

export function track(s: Status, keyed = false): Tracker {
  const at = AT[s];
  const finished = s === 'awarded' && keyed;
  return {
    now: s === 'awarded' && !keyed ? 'Awarded; the registrar is recording it' : s.charAt(0).toUpperCase() + s.slice(1),
    next: NEXT[s],
    steps: STEPS.map((label, i) => ({ label, state: i < at || finished ? 'done' : i === at && s !== 'withdrawn' ? 'now' : 'to come' })),
  };
}

export const AI_NOTICE = 'AI helped review your learning, with your name and details removed. A person makes every decision. You can ask for a review by people only.';
