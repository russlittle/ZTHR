/**
 * Every intent has a title. The holder's own heading comes first; then the product it belongs to; then the end in
 * mind or its first line, shortened to a name. Only an intent with no words at all is a new one.
 */
const CAP = 7;

/** A phrase cut to a few words at a natural break, without trailing punctuation, first letter capitalised. */
export function shorten(text: string, words = CAP): string {
  const t = text.replace(/^[#>*\-\s]+/, '').replace(/\s+/g, ' ').trim();
  const clause = t.split(/[.;:!?]|,\s| - | — /)[0]!.trim();
  const ws = clause.split(' ');
  const out = (ws.length > words ? ws.slice(0, words) : ws).join(' ').replace(/[,\s]+$/, '');
  return out ? out[0]!.toUpperCase() + out.slice(1) : '';
}

export interface TitleSources {
  /** The heading the holder wrote, if any. */
  readonly heading?: string | null;
  /** The file name the words are kept under: never a title. */
  readonly path?: string | null;
  readonly product?: string | null;
  readonly end?: string | null;
  readonly words?: string | null;
}

export function intentTitle(s: TitleSources): string {
  const heading = (s.heading ?? '').trim();
  if (heading && heading !== s.path) return heading;
  const product = (s.product ?? '').trim();
  if (product) return product;
  const end = shorten(s.end ?? '');
  if (end) return end;
  const first = (s.words ?? '').split('\n').find((l) => l.trim() && !/^##\s/.test(l)) ?? '';
  return shorten(first) || 'New intent';
}
