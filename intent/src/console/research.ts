/**
 * R&D: the research brief for the product in focus. The briefs are read from the repository when the site is built
 * and served beside the page as briefs.json; the product in focus picks which one is drawn, and ?product= names one.
 */
import './sections.ts';
import { loadFeed } from './feed.ts';
import { flowInFocus, handoff, paintLine } from './line.ts';
import { factoryFlows, studioFlow, type Flow } from './pipeline.ts';
import { briefBody, pickBrief, type BriefEntry } from './rnd.ts';
import { $ } from './shell.ts';

const studioRaw = () => {
  try {
    return localStorage.getItem('intent-studio:v1');
  } catch {
    return null;
  }
};

async function briefs(): Promise<BriefEntry[] | null> {
  try {
    const r = await fetch('/research/briefs.json', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as BriefEntry[]) : null;
  } catch {
    return null;
  }
}

async function start() {
  document.documentElement.classList.add('js');
  const [feed, entries] = await Promise.all([loadFeed(), briefs()]);
  const s = studioFlow(studioRaw(), feed);
  const flows: Flow[] = [...(feed ? factoryFlows(feed) : []), ...(s ? [s] : [])];
  const flow = flowInFocus(flows);
  paintLine(flow);
  const want = new URLSearchParams(location.search).get('product');
  const { entry, matched } = pickBrief(entries ?? [], flow, want);
  $('rnd-body').innerHTML = entries ? briefBody(entry, matched, flow?.product ?? null, entries) : '<section class="sheet"><p><strong>The research briefs have not been published yet.</strong> They arrive with the next build of this site, read from the repository.</p></section>';
  $('handoff-slot').innerHTML = handoff('research', !!entry && matched, 'Product engineering designs from the signed intent package and this brief: every requirement it raised is on the schematic with its source, and every fit-for-purpose claim reaches a balloon.');
}

void start();
