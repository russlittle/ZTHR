/**
 * The mapping layer: the learning in the passages lined up against courses side by side, from the curricular map.
 * For each course, the outcomes met (and the passages that meet each) and the gaps left. Only learning counts:
 * a passage placed as experience meets nothing. The same learning can show against several courses here; the
 * package decides where each passage is credited, once.
 */
import type { Course, CurricularMap } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { courseOf } from '../custom-assembly-the-curricular-map-is-the-source/index.ts';
import { creditable, type TaggedPassage } from '../custom-assembly-the-essay-is-shown-decomposed-pa/index.ts';

export interface OutcomeFit {
  readonly outcome: string;
  readonly text: string;
  readonly passages: readonly number[];
}

export interface CourseFit {
  readonly code: string;
  readonly title: string;
  readonly credits: number;
  readonly met: readonly OutcomeFit[];
  readonly gaps: readonly OutcomeFit[];
}

/** Whether a passage shows an outcome: one of its keyword stems starts a word in the passage. */
export function shows(passage: string, keywords: readonly string[]): boolean {
  const t = passage.toLowerCase();
  return keywords.some((k) => new RegExp(`(?:^|[^a-z])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t));
}

export function fitCourse(course: Course, passages: readonly TaggedPassage[]): CourseFit {
  const learning = passages.filter(creditable);
  const fits = course.outcomes.map((x) => ({ outcome: x.id, text: x.text, passages: learning.filter((p) => shows(p.text, x.keywords)).map((p) => p.n) }));
  return { code: course.code, title: course.title, credits: course.credits, met: fits.filter((f) => f.passages.length), gaps: fits.filter((f) => !f.passages.length) };
}

/** The courses side by side. */
export function mapLearning(map: CurricularMap, codes: readonly string[], passages: readonly TaggedPassage[]): CourseFit[] {
  return codes.map((code) => {
    const c = courseOf(map, code);
    if (!c) throw new RangeError(`${code} is not in curricular map ${map.version}`);
    return fitCourse(c, passages);
  });
}

/** Courses of a program ranked by how much of them the learning meets: suggestions, never a requirement. */
export function suggest(map: CurricularMap, programId: string, passages: readonly TaggedPassage[]): CourseFit[] {
  const p = map.programs.find((x) => x.id === programId);
  if (!p) return [];
  return p.courses.map((c) => fitCourse(c, passages)).sort((a, b) => b.met.length / (b.met.length + b.gaps.length) - a.met.length / (a.met.length + a.gaps.length));
}
