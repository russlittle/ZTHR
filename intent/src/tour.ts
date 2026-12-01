/**
 * The tour: one product made, end to end, in five stops, so a first visit is a story and not a map of twenty
 * pages. Each stop says one thing in plain words and has one way on. It shows only when the address asks for it
 * (?tour=N), so the pages themselves stay as they are for people who work in them.
 */

export interface Stop {
  readonly n: number;
  /** Where the stop is, with the tour number added for the visitor. */
  readonly path: string;
  readonly title: string;
  readonly says: string;
}

export const STOPS: readonly Stop[] = [
  { n: 1, path: '/lines', title: 'A product line', says: 'Who its products serve, to what end, and the job every product in it is hired for. Every answer arrives drafted, the usual one already chosen.' },
  { n: 2, path: '/intent?example=library-room-bookings', title: 'The intent, in plain words', says: 'Someone says what they want in their own words. The studio numbers every statement and shows where each came from.' },
  { n: 3, path: '/intent#review', title: 'Graded before it is signed', says: 'Six raters check it by rule, from each person it serves to security. Every finding says where it is fixed.' },
  { n: 4, path: '/engineering', title: 'What gets built', says: 'Engineering works out every part: what the block library already holds, what is extended, and what is made new.' },
  { n: 5, path: '/factory', title: 'Built and proved', says: 'Agents build to the package, and the checks they do not control decide. Nothing is admitted on anyone’s word.' },
];

/** The address of a stop, carrying the tour number. */
export function href(s: Stop): string {
  const [path, hash] = s.path.split('#') as [string, string | undefined];
  return `${path}${path.includes('?') ? '&' : '?'}tour=${s.n}${hash ? `#${hash}` : ''}`;
}

/** The stop an address asks for, or none. */
export function stopOf(search: string): Stop | null {
  const n = Number(new URLSearchParams(search).get('tour'));
  return STOPS.find((s) => s.n === n) ?? null;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** The bar for one stop: where you are, what this shows, and one way on. */
export function bar(s: Stop, here = '/'): string {
  const next = STOPS.find((x) => x.n === s.n + 1);
  return `<aside class="tour" role="complementary" aria-label="Tour, stop ${s.n} of ${STOPS.length}" style="position:fixed;left:16px;right:16px;bottom:16px;z-index:50;max-width:760px;margin:0 auto;display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;padding:14px 18px;border-radius:12px;background:#17202E;color:#fff;font:15px/1.45 system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)">
<span style="font-weight:700">${s.n} of ${STOPS.length}: ${esc(s.title)}</span>
<span style="flex:1 1 320px;color:#D8DEE9">${esc(s.says)}</span>
<span style="display:flex;gap:8px">${next ? `<a href="${esc(href(next))}" style="padding:9px 14px;border-radius:8px;background:#fff;color:#17202E;font-weight:600;text-decoration:none">Next: ${esc(next.title)}</a>` : `<a href="/" style="padding:9px 14px;border-radius:8px;background:#fff;color:#17202E;font-weight:600;text-decoration:none">Done</a>`}<a href="${esc(here)}" style="padding:9px 10px;color:#D8DEE9">Leave the tour</a></span>
</aside>`;
}

if (typeof document !== 'undefined') {
  const s = stopOf(location.search);
  if (s) document.body.insertAdjacentHTML('beforeend', bar(s, location.pathname));
}
