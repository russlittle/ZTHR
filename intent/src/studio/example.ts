/**
 * The first of the studio's built-in examples, by its old names: words, two hand-written readings standing in for two
 * model families, and who holds it. The examples themselves live in examples/ and src/studio/examples.ts; every load
 * is a fresh copy, so nothing done to one loaded example is carried into the next, and an example nobody has touched
 * is not kept as one of the person's products.
 */
import { exampleBySlug, untouchedCopyOf } from './examples.ts';

const BILLS = exampleBySlug('student-bill-reminders')!;

export const EXAMPLE_PATH = 'student-bill-reminders.md';
/** Not the reference line's name: the example is a stand-in, not the factory's reference product. */
export const EXAMPLE_PRODUCT = BILLS.meta.product;
export const EXAMPLE_HOLDER = BILLS.meta.holder;
export const EXAMPLE = BILLS.words;

/** The example's readings, as a copy the studio may change freely. */
export const exampleReadings = (): unknown[] => JSON.parse(JSON.stringify(BILLS.readings)) as unknown[];

interface Shape {
  words?: string;
  readings?: readonly unknown[];
  answers?: Record<string, unknown>;
  releases?: readonly unknown[];
  signed?: unknown;
  journeys?: { accepted?: readonly unknown[]; own?: readonly unknown[] };
  holder?: { name?: string; role?: string };
}

/** True when the state is one of the built-in examples exactly as loaded: nothing written, answered, read, signed or released. */
export function untouchedExample(s: Shape): boolean {
  return untouchedCopyOf(s) !== null;
}
