/**
 * R&D's page, as HTML from data: the research brief for the product in focus, one sheet per part of the brief, with
 * where each requirement and each fit-for-purpose claim stands on the schematic, and R&D's own check. The briefs, the
 * checks and the balloons are worked out when the site is built (tools/area-pages.ts, researchEntries); this file only
 * draws them, so the same entry always draws the same page.
 */
import { SECTIONS, findingOf, type Finding, type Peer, type ResearchBrief } from '../research.ts';
import type { Check } from '../review.ts';
import type { Flow } from './pipeline.ts';
import { esc } from './views.ts';

/** One product's research, as the site build writes it into /research/briefs.json. */
export interface BriefEntry {
  readonly product: string;
  /** Where the brief is kept, from the repository root. */
  readonly workspace: string;
  readonly brief: ResearchBrief;
  readonly grade: string;
  readonly checks: readonly Check[];
  /** Each requirement, and the balloon that carries it: research's own, or the holder's where they had already said it. */
  readonly requirements: readonly { readonly id: string; readonly balloon: number | null; readonly theirs: boolean }[];
  readonly fit: readonly { readonly id: string; readonly balloons: readonly number[]; readonly loose: readonly string[] }[];
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The brief for the product in focus: by its name, or its intent's title; otherwise the first, and say so. */
export function pickBrief(entries: readonly BriefEntry[], flow: Flow | null, want?: string | null): { entry: BriefEntry | null; matched: boolean } {
  if (!entries.length) return { entry: null, matched: false };
  const asked = want ? entries.find((e) => norm(e.product) === norm(want)) : undefined;
  if (asked) return { entry: asked, matched: true };
  const names = flow ? [flow.product, flow.title].map(norm).filter(Boolean) : [];
  const hit = entries.find((e) => names.some((n) => norm(e.product) === n || norm(e.product).includes(n) || n.includes(norm(e.product))));
  return hit ? { entry: hit, matched: true } : { entry: entries[0]!, matched: false };
}

const balloon = (n: number, theirs = false) => `<a class="balloon-ref" href="/intent#b${n}" title="${theirs ? 'The holder’s own statement' : 'A statement supplied by research'}">${n}</a>`;
const cite = (f: Finding) => `<a href="${esc(f.source.url)}" rel="noopener">${esc(f.source.title)}</a>${f.source.publisher ? `, ${esc(f.source.publisher)}` : ''}, read ${esc(f.source.read)}`;

function findingCard(e: BriefEntry, f: Finding): string {
  const reqs = f.requires.map((r) => {
    const at = e.requirements.find((x) => x.id === r.id);
    const where = at?.balloon ? `${at.theirs ? 'the holder already said it: balloon ' : 'on the schematic as balloon '}${balloon(at.balloon, at.theirs)}` : 'not on the schematic';
    return `<li><span>${esc(r.text)}${r.tolerance ? `, held to ${esc(r.tolerance)}` : ''}</span> <span class="small muted">(${r.slot === 'measures' ? 'measure' : 'constraint'}${r.mark ? `, ${r.mark}` : ''}; ${where})</span></li>`;
  });
  const peer = 'well' in f ? (f as Peer) : null;
  return `<li class="finding" id="f-${esc(f.id)}"><h3>${esc(f.name)}</h3><p class="small muted">Source: ${cite(f)}</p><p>${esc(f.says)}</p>${
    peer ? `<div class="wellshort"><div><h4>Does well</h4><ul>${peer.well.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div><div><h4>Falls short</h4><ul>${peer.short.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>` : ''
  }${reqs.length ? `<h4>Requires of the product</h4><ul class="reqs">${reqs.join('')}</ul>` : ''}</li>`;
}

function fitCard(e: BriefEntry, c: ResearchBrief['fit'][number]): string {
  const t = e.fit.find((x) => x.id === c.id);
  const from = (id: string) => esc(findingOf(e.brief, id)?.name ?? id);
  const list = (h: string, xs: typeof c.adopted) => (xs.length ? `<h4>${h}</h4><ul>${xs.map((a) => `<li><strong>From ${from(a.from)}:</strong> ${esc(a.what)}. ${esc(a.why)}</li>`).join('')}</ul>` : '');
  const where = t?.balloons.length ? `On the schematic: balloon${t.balloons.length === 1 ? '' : 's'} ${t.balloons.map((b) => balloon(b)).join(', ')}.` : 'Reaches no balloon.';
  return `<li class="finding" id="${esc(c.id)}"><h3>${esc(c.choice)}</h3><p>${esc(c.why)}</p>${list('Adopted', c.adopted)}${list('Deliberately different', c.different)}<p class="small ${t?.loose.length ? 'bad-line' : 'muted'}">${where}${t?.loose.length ? ` Not found on the schematic: ${t.loose.map(esc).join('; ')}.` : ''}</p></li>`;
}

/** The page body for one entry. `matched` says whether it is the focused product's own brief. */
export function briefBody(e: BriefEntry | null, matched: boolean, focus: string | null, all: readonly BriefEntry[] = e ? [e] : []): string {
  if (!e)
    return `<section class="sheet"><p><strong>No research brief is on record yet.</strong> A brief is kept with an intent's workspace as <code>research.json</code>: a researcher seat submits one with <code>research_submit</code>, or a person adds one with <code>intent research brief.json --workspace dir</code>. The Intent studio's review grades R&amp;D as failing until there is one.</p></section>`;
  const b = e.brief;
  const held = e.checks.filter((c) => c.holds).length;
  const reqs = e.requirements.length;
  const onSchematic = e.requirements.filter((r) => r.balloon !== null).length;
  const choose = all.length > 1 ? `<p class="small">Other briefs: ${all.filter((x) => x !== e).map((x) => `<a href="?product=${encodeURIComponent(x.product)}">${esc(x.product)}</a>`).join(' · ')}</p>` : '';
  const head = `<section class="sheet brief-head" aria-label="The brief in focus">${
    matched || !focus ? '' : `<p><strong>${esc(focus)} has no research brief yet.</strong> Shown instead: the brief for ${esc(e.product)}. R&amp;D fails in the review until the product in focus has its own.</p>`
  }<p class="big">${esc(e.grade)}</p><p class="verdict">${esc(b.product)}</p><p class="small muted">Researched by ${esc(b.by)}, completed ${esc(b.date)}. ${held} of ${e.checks.length} R&amp;D checks hold; ${onSchematic} of ${reqs} requirements are on the schematic. Kept in <code>${esc(e.workspace)}/research.json</code>.</p>${choose}</section>`;
  const sheets = SECTIONS.map((sec) => {
    const id = `h-r-${sec.key}`;
    const count = sec.key === 'fit' ? b.fit.length : sec.key === 'questions' ? b.questions.length : b[sec.key].length;
    const body =
      sec.key === 'fit'
        ? `<ul class="findings">${b.fit.map((c) => fitCard(e, c)).join('')}</ul>`
        : sec.key === 'questions'
          ? `<div class="tbl-wrap" tabindex="0" role="region" aria-label="Open questions"><table class="swim"><thead><tr><th scope="col">Question</th><th scope="col">What the answer changes</th><th scope="col">From</th></tr></thead><tbody>${b.questions.map((q) => `<tr><th scope="row">${esc(q.text)}</th><td>${esc(q.why)}</td><td>${q.from.map((f) => `<a href="#f-${esc(f)}">${esc(findingOf(b, f)?.name ?? f)}</a>`).join('; ')}</td></tr>`).join('')}</tbody></table></div><p class="small muted">Only the holder answers these.</p>`
          : `<ul class="findings">${b[sec.key].map((f) => findingCard(e, f)).join('')}</ul>`;
    return `<section class="sheet" aria-labelledby="${id}" data-tab="${esc(sec.tab)}" data-slug="${sec.key}" data-count="${count}"${count ? '' : ' data-state="bad"'}><h2 id="${id}">${esc(sec.title)}</h2><p class="small muted">${esc(sec.asks)}</p>${count ? body : '<p class="muted">Nothing found yet.</p>'}</section>`;
  });
  const check = `<section class="sheet" aria-labelledby="h-r-check" data-tab="The R&amp;D check" data-slug="check" data-count="${held} of ${e.checks.length}" data-state="${held === e.checks.length ? 'ok' : ''}"><h2 id="h-r-check">The R&amp;D check: ${esc(e.grade)}</h2><p class="small muted">The review grades the brief by rule before the holder signs, as one rater among the others in the Intent studio.</p><ul class="needs">${e.checks.map((c) => `<li><span class="lamp ${c.holds ? 'pass' : 'unk'}" role="img" aria-label="${c.holds ? 'holds' : 'does not hold'}">${c.holds ? '✓' : '○'}</span><span>${esc(c.text)}${c.holds ? '' : `<span class="small muted"> ${esc(c.why)}</span>`}</span></li>`).join('')}</ul></section>`;
  return [head, ...sheets, check].join('\n');
}
