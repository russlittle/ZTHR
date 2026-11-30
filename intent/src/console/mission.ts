/**
 * Mission control: the whole plant on one screen, live. The records the site build gathered (/mission/mission.json)
 * are computed into the overview in this browser, for every product together or for one (?product=<slug>), with the
 * same functions, so the fleet and a product can never disagree. The page reads the records again every minute and
 * moves a product's crate when its records move it; the product open in this browser's studio is read as it changes.
 */
import './sections.ts';
import { loadFeed } from './feed.ts';
import { factoryFlows, preparedFrom, studioFlow } from './pipeline.ts';
import { flowInFocus, paintLine } from './line.ts';
import { lines } from './products.ts';
import { ageOf, detailOf, missionOf, movesOf, parseRecords, type Mission, type ProductIn, type Records } from './mission-data.ts';
import { LAMP, plantSvg, stationWords, type Layout } from './missionPlant.ts';
import { blockPanel, board, costPanel, flowPanel, holdsWords, leversPanel, productPanel, pullPanel, qualityPanel, strip } from './missionPanels.ts';
import { drawer, $ } from './shell.ts';

export const RECORDS_URL = '/mission/mission.json';
const SEEN = 'zthr-mission:seen';
const POLL_MS = 60_000;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let records: Records | null = null;
let focus: string | null = null;
let last: Mission | null = null;
let checkedAt = 0;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const layout = (): Layout => (matchMedia('(max-width: 760px)').matches ? 'tall' : 'wide');

function studioRaw(): string | null {
  try {
    return localStorage.getItem('intent-studio:v1');
  } catch {
    return null;
  }
}

/** The product open in this browser's studio, as a product of the plant: it stands at the intent studio. */
function browserProduct(): ProductIn | null {
  const got = preparedFrom(studioRaw());
  if (!got) return null;
  const { s, p } = got;
  const readings = (s.readings ?? []) as { family?: string }[];
  const rel = s.releases ?? [];
  return { slug: 'this-browser', name: s.product?.trim() || p.model.title || 'Your intent', title: 'Open in this browser’s Intent studio', browser: true, intent: { readings: readings.length, families: readings.map((r) => r.family ?? 'unknown'), questions: p.questions.length, signed: !!s.signed, revisions: rel.length, since: null, src: { label: 'this browser', path: '/intent' } }, walk: null, research: null, floor: null, journeys: null, qa: null, release: null, inService: false, gaps: null, spend: [], lastActivity: new Date().toISOString() };
}

const withBrowser = (r: Records): Records => {
  const b = browserProduct();
  return b ? { ...r, products: [...r.products.filter((p) => !p.browser), b] } : r;
};

async function fetchRecords(): Promise<Records | null> {
  try {
    const res = await fetch(RECORDS_URL, { cache: 'no-store' });
    return res.ok ? parseRecords(await res.json()) : null;
  } catch {
    return null;
  }
}

function seen(): Mission | null {
  try {
    const raw = localStorage.getItem(SEEN);
    return raw ? (JSON.parse(raw) as Mission) : null;
  } catch {
    return null;
  }
}
function remember(m: Mission) {
  try {
    if (!m.focus) localStorage.setItem(SEEN, JSON.stringify({ products: m.products.map((p) => ({ slug: p.slug, station: p.station, state: p.state, example: p.example })) }));
  } catch {
    /* a browser that keeps nothing still shows the plant */
  }
}

function scopeBar(m: Mission, all: Mission): string {
  const real = all.products.filter((p) => !p.example);
  const chips = real.map((p) => `<button type="button" class="token-chip ${LAMP[p.state].cls}${m.focus === p.slug ? ' on' : ''}" aria-pressed="${m.focus === p.slug}" data-product="${esc(p.slug)}"><span class="lp ${LAMP[p.state].cls}" aria-hidden="true"></span>${esc(p.name)}<span class="sr">, ${LAMP[p.state].word} at ${esc(all.stations.find((s) => s.key === p.station)?.label ?? p.station)}</span></button>`).join('');
  const head = m.focus
    ? `<p class="scope-h"><button type="button" class="btn quiet back" data-fleet="1">← The whole fleet</button> <strong>${esc(m.products[0]?.name ?? '')}</strong> <span class="muted">${esc(m.products[0]?.title ?? '')}</span></p>`
    : `<p class="scope-h"><strong>The whole fleet</strong> <span class="muted">${real.length} product${real.length === 1 ? '' : 's'}${all.products.length > real.length ? ` and ${all.products.length - real.length} studio examples` : ''}. Pick one to see the plant for it alone.</span></p>`;
  return `${head}<div class="tokens" role="group" aria-label="Products">${chips}</div>`;
}

function plantView(m: Mission, now: number): string {
  const d = plantSvg(m, layout(), still());
  const top = m.bottlenecks[0];
  const words = m.stations.map((s) => `<li><a href="${esc(s.href)}">${esc(s.label)}</a>: ${esc(stationWords(s))}${s.products.length ? ` (${s.products.map((x) => esc(m.products.find((p) => p.slug === x)?.name ?? x)).join(', ')})` : ''}${s.oldest ? `, oldest waiting ${esc(ageOf(s.oldest, now))}` : ''}.</li>`).join('');
  return `<div class="pv-head"><h2 id="h-plant">${m.focus ? 'The line, for this product' : 'The line, live'}</h2><p class="live" id="live-line">Records of ${esc(new Date(m.builtAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}${m.revision ? ` (<code>${esc(m.revision)}</code>)` : ''}; read again ${checkedAt ? `at ${new Date(checkedAt).toLocaleTimeString('en-US', { timeStyle: 'short' })}` : 'every minute'}.</p></div>
${board(m)}
<div class="yard${still() ? ' still' : ''}" id="yard">${d.svg}</div>
<ul class="legend" aria-label="What the lamps mean">${(['working', 'waiting', 'blocked', 'idle'] as const).map((k) => `<li><span class="lp ${LAMP[k].cls}" aria-hidden="true"></span>${LAMP[k].sym} ${k === 'working' ? 'Working: a record in the last day' : k === 'waiting' ? 'Waiting on a person or a check' : k === 'blocked' ? 'Blocked: cannot move until cleared' : 'Idle: nothing here'}</li>`).join('')}<li><span class="belt-key" aria-hidden="true"></span>A belt runs only where work is moving; red into a blocked station</li></ul>
<details class="words"><summary>The line in words</summary><ol>${words}</ol></details>
${top ? `<div class="callout" role="note"><p class="ct">Pull this first</p><p><strong>${esc(top.title)}</strong>: holds ${esc(holdsWords(top.holds))}.</p><p><a class="btn primary" href="${esc(top.href)}">${esc(top.action)}</a> <a class="linklike" href="#pull-first">All ${m.bottlenecks.length}, ranked</a></p></div>` : ''}
${strip(m)}`;
}

function render(animateFrom: Mission | null) {
  if (!records) return;
  const r = withBrowser(records);
  const now = Date.now();
  const all = missionOf(r, null, now);
  const m = focus ? missionOf(r, focus, now) : all;
  if (focus && !m.focus) focus = null;
  $('scope').innerHTML = scopeBar(m, all);
  $('block-view').innerHTML = blockPanel(m);
  $('plant-view').innerHTML = plantView(m, now);
  const d = m.focus ? detailOf(r, m.focus) : null;
  $('body').innerHTML = [...(d ? [productPanel(d, now)] : []), pullPanel(m), flowPanel(m, now), qualityPanel(m), costPanel(m), leversPanel(m)].join('');
  countUp();
  document.title = `${m.focus ? `${m.products[0]?.name} · ` : ''}Mission control · ZTHR`;
  move(animateFrom, m);
  last = m;
  if (!m.focus) remember(m);
}

/** The board's figures count up from zero when they are drawn; with reduced motion they are simply there. */
function countUp() {
  if (still()) return;
  const els = [...document.querySelectorAll<HTMLElement>('.board .cnt')];
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 900);
    const e = 1 - (1 - k) ** 3;
    for (const el of els) el.textContent = Math.round(Number(el.dataset['to']) * e).toLocaleString('en-US');
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Crates whose station changed since the last reading travel there; with reduced motion they are marked instead. */
function move(before: Mission | null, after: Mission) {
  const moves = movesOf(before, after).filter((x) => x.from && x.from !== x.to);
  if (!moves.length) return;
  const d = plantSvg(after, layout(), true).at;
  const said: string[] = [];
  for (const mv of moves) {
    const el = document.querySelector<SVGGElement>(`[data-token="${CSS.escape(mv.slug)}"]`);
    const a = d[mv.from!];
    const b = d[mv.to];
    said.push(`${mv.name} moved from ${after.stations.find((s) => s.key === mv.from)?.label ?? mv.from} to ${after.stations.find((s) => s.key === mv.to)?.label ?? mv.to}`);
    if (!el || !a || !b) continue;
    el.classList.add('moved');
    if (still()) continue;
    el.style.transform = `translate(${a[0] - b[0]}px, ${a[1] - b[1]}px)`;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        el.classList.add('travel');
        el.style.transform = 'translate(0px, 0px)';
      }),
    );
  }
  $('announce').textContent = `Since the last reading: ${said.join('; ')}.`;
}

async function poll() {
  const r = await fetchRecords();
  checkedAt = Date.now();
  if (r && (!records || r.builtAt !== records.builtAt)) {
    const before = last;
    records = r;
    render(before);
  } else {
    const l = document.getElementById('live-line');
    if (l && records) l.innerHTML = `Records of ${esc(new Date(records.builtAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}${records.revision ? ` (<code>${esc(records.revision)}</code>)` : ''}; read again at ${new Date(checkedAt).toLocaleTimeString('en-US', { timeStyle: 'short' })}, unchanged.`;
  }
}

const readFocus = () => new URLSearchParams(location.search).get('product');

function setFocus(slug: string | null) {
  focus = slug;
  const q = new URLSearchParams(location.search);
  if (slug) q.set('product', slug);
  else q.delete('product');
  history.pushState(null, '', `${location.pathname}${q.toString() ? `?${q}` : ''}${location.hash}`);
  render(null);
  (document.querySelector<HTMLElement>(slug ? `[data-product="${CSS.escape(slug)}"]` : '[data-product]') ?? $('scope')).focus();
}

function stationDetail(key: string, from: HTMLElement) {
  if (!last) return;
  const s = last.stations.find((x) => x.key === key);
  if (key === 'maintenance') {
    drawer.open('Night crew', `<p>${last.crew.queue.toLocaleString('en-US')} work orders in the queue; ${last.crew.done} accepted; ${last.crew.shifts} shifts logged. ${last.crew.blocked ? 'Blocked: no model seat has a recorded call.' : ''}</p><p><a class="btn" href="/maintenance">Open maintenance</a></p>`, from);
    return;
  }
  if (!s) return;
  const ps = last.products.filter((p) => p.station === key && !p.example);
  drawer.open(s.label, `<p><span class="lp ${LAMP[s.state].cls}" aria-hidden="true"></span>${esc(stationWords(s))}.</p>${ps.length ? `<ul>${ps.map((p) => `<li><button type="button" class="linklike" data-product="${esc(p.slug)}">${esc(p.name)}</button>: ${p.waits.map((w) => esc(w.what.replace(/`/g, ''))).join('; ') || LAMP[p.state].word}</li>`).join('')}</ul>` : '<p>Nothing at this station.</p>'}<p><a class="btn" href="${esc(s.href)}">Open ${esc(s.label)}</a></p>`, from);
}

async function start() {
  document.documentElement.classList.add('js');
  focus = readFocus();
  const [r, feed] = await Promise.all([fetchRecords(), loadFeed()]);
  const studio = studioFlow(studioRaw(), feed);
  paintLine(flowInFocus([...(feed ? factoryFlows(feed) : []), ...(studio ? [studio] : [])]));
  $('handoff-slot').innerHTML = `<section class="handoff" aria-label="Where to start"><p>${lines().length ? 'Open a product line to start a product, or pick one up where it stands.' : 'Define a product line: who it serves and the defaults its products start from.'}</p><a class="btn quiet" href="/lines">${lines().length ? 'Open a product line' : 'Define a product line'}</a></section>`;
  if (!r) {
    $('plant-view').innerHTML = `<p><strong>The plant’s records are not published here yet.</strong> The site build writes them to <code>${RECORDS_URL}</code> from the repository; this page reads them again every minute.</p>`;
  } else {
    records = r;
    checkedAt = Date.now();
    const before = seen();
    render(before ? ({ ...missionOf(withBrowser(r)), products: before.products } as Mission) : null);
  }
  setInterval(() => void poll(), POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void poll();
  });
  matchMedia('(max-width: 760px)').addEventListener('change', () => render(null));
  window.addEventListener('popstate', () => {
    focus = readFocus();
    render(null);
  });
  window.addEventListener('storage', (e) => {
    if (e.key === 'intent-studio:v1') render(last);
  });
  document.body.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const p = t.closest<HTMLElement>('[data-product], [data-fleet], [data-token], [data-station]');
    if (!p) return;
    if (p.dataset['fleet']) return setFocus(null);
    const slug = p.dataset['product'] ?? p.dataset['token'];
    if (slug) {
      if (p.closest('#drawer')) drawer.close();
      return setFocus(slug === focus && p.dataset['token'] ? null : slug);
    }
    if (p.dataset['station']) stationDetail(p.dataset['station'], p);
  });
}

void start();
