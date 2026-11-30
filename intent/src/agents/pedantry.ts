/**
 * Rule before intent is the failure this guards against: blocking work because a rule's letter is not met when
 * nothing the rule protects is at risk. Every rule exists to protect something. A block counts only when it says
 * what harm this change would do to that, here; a block that restates the rule says nothing a person can weigh.
 */
import { words } from '../diff.ts';

export interface Grounds {
  /** The rule, standard or check the block rests on. */
  readonly rule: string;
  /** What would go wrong if this change shipped as it is: who or what is hurt, and how. */
  readonly harm: string;
}

/** Whether the harm only says the rule again: almost every word that carries its meaning is already in the rule. */
export function restates(g: Grounds): boolean {
  // Short words and negations carry no subject: "this function has no docstring" says only what the rule says.
  const meaning = (t: string) => [...words(t)].filter((w) => w.length > 3);
  const rule = new Set(meaning(g.rule));
  const harm = meaning(g.harm);
  if (!harm.length) return true;
  return harm.filter((w) => rule.has(w)).length / harm.length >= 0.8;
}

/** Why a block's grounds do not stand, or null when they do. */
export function pedantic(g: { readonly rule?: string | undefined; readonly harm?: string | undefined }): string | null {
  if (!g.rule?.trim()) return 'a block names the rule it rests on';
  if (!g.harm?.trim() || words(g.harm).size < 3) return 'a block names the harm this change would do, not only the rule';
  if (restates(g as Grounds)) return 'the harm restates the rule: say what would go wrong here, for whom';
  return null;
}

/**
 * The same gauge on the builder's side. A claim that work is done, accepted or fixed counts only on evidence the
 * claimant does not control: the command that judged it, its exit status, and the tree it ran on. A claim with no
 * evidence is refused just as a block with no harm is.
 */
export interface Evidence {
  /** The command that judged the work, run by the factory, not the worker. */
  readonly command: string;
  readonly exit: number;
  /** The tree hash the command ran on. */
  readonly tree: string;
}

/** Why a builder's claim does not stand, or null when it does. */
export function unsupported(c: { readonly claim?: string | undefined; readonly evidence?: Partial<Evidence> | undefined }): string | null {
  if (!c.claim?.trim()) return 'a claim says what is done';
  const e = c.evidence;
  if (!e || !e.command?.trim()) return 'a claim names the command that judged it: the worker saying so is not evidence';
  if (e.exit !== 0) return `the command that judged it exited ${String(e.exit ?? 'nothing')}, not 0`;
  if (!e.tree || !/^[0-9a-f]{40,64}$/.test(e.tree)) return 'a claim names the tree the judging command ran on';
  return null;
}
