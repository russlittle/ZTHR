/**
 * The studio's one built-in example: words, two hand-written readings standing in for two model families, and who
 * holds it. Every load is a fresh copy, so nothing done to one loaded example is carried into the next, and an
 * example nobody has touched is not kept as one of the person's products.
 */

export const EXAMPLE_PATH = 'student-bill-reminders.md';
/** Not the reference line's name: the example is a stand-in, not the factory's Student Advocate. */
export const EXAMPLE_PRODUCT = 'Student bill reminders (example)';
export const EXAMPLE_HOLDER = { name: 'Denise Harper (an example)', role: 'Director of Student Success' } as const;

export const EXAMPLE = `# Student bill reminders

## The end in mind

Students stay housed and in school, because a missed bill never becomes a shut-off.

## What I want

I want students to stop getting their power shut off. Make it feel calm, not scary.

- Remind students before bills are due
- It should be snappy on a phone
- When a bill is paid then reminders stop
- Staff should see who is struggling

## The information

- A bill has an amount, a due date, a provider and who it is for.
- A bill can be open, paid or overdue.
- A reminder belongs to one bill.
- A student has a preferred language and a phone.
- The amount is private to the student and their advisor.
- Keep bills for 7 years.

## Engineering notes

- Use the student records already in place, until the new records system is live
`;

const READINGS = [
  { family: 'sample-a', problem: 'students get their power shut off after missing bills', why: 'stay housed and in school', outcomes: ['no shut-off from a missed due date'], people: [{ name: 'students', side: 'primary' }, { name: 'advisor', side: 'other' }], measures: [{ text: 'shut-offs avoided', tolerance: 'none in a term' }], constraints: ['never message during quiet hours'], nonGoals: ['paying bills for students'] },
  { family: 'sample-b', problem: 'students getting their power shut off after missed bills', why: 'avoid late fees', outcomes: ['no shut-off from a missed due date', 'a warning when money will be short'], people: [{ name: 'students', side: 'primary' }], measures: [{ text: 'shut-offs avoided', tolerance: 'fewer than last term' }], constraints: ['never message during quiet hours'], nonGoals: ['paying bills for students'] },
] as const;

/** The example's readings, as a copy the studio may change freely. */
export const exampleReadings = (): unknown[] => JSON.parse(JSON.stringify(READINGS)) as unknown[];

interface Shape {
  words?: string;
  readings?: readonly unknown[];
  answers?: Record<string, unknown>;
  releases?: readonly unknown[];
  signed?: unknown;
  journeys?: { accepted?: readonly unknown[]; own?: readonly unknown[] };
  holder?: { name?: string; role?: string };
}

/** True when the state is the example exactly as loaded: nothing written, answered, read, signed or released. */
export function untouchedExample(s: Shape): boolean {
  return (
    s.words === EXAMPLE &&
    JSON.stringify(s.readings ?? []) === JSON.stringify(READINGS) &&
    Object.keys(s.answers ?? {}).length === 0 &&
    (s.releases ?? []).length === 0 &&
    !s.signed &&
    (s.journeys?.accepted ?? []).length === 0 &&
    (s.journeys?.own ?? []).length === 0
  );
}
