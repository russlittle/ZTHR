/**
 * A console page's parts, as tabs. Every console page is a stack of sheets, each under its own heading; a long stack
 * hides most of itself below the first screen. Once a page has two or more, this turns the stack into tabs: the
 * sheets that carry a heading become tab panels, each tab says what is in it (a count, or where it stands), and only
 * the one chosen shows. A sheet without a heading, such as the measure at the top, stays in view above the tabs.
 *
 * The address keeps the tab (#needs, #journeys), so a tab can be linked and Back returns to the one before. A link to
 * anything inside a sheet opens that sheet's tab. "All on one page" puts the stack back, for reading straight through
 * or searching the page. The pages draw themselves after they load and redraw on a choice, so the tabs follow the page
 * as it changes, and keep the tab that was open.
 */

const MIN = 2;
let chosen: string | null = null;
let all = false;
let built = '';

interface Part {
  el: HTMLElement;
  slug: string;
  label: string;
  count: string;
  cls: string;
}

const slugOf = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join('-') || 'part';

/** The words on a tab: the sheet's own short name, or its heading up to a colon. */
const labelOf = (el: HTMLElement, h: HTMLElement) => el.dataset['tab'] ?? (h.textContent ?? '').trim().split(/:\s/)[0]!.replace(/\s+/g, ' ');

/** What a tab says about its sheet: the count the page gives it, or, for a sheet that is one table, its rows. */
function countOf(el: HTMLElement): string {
  if (el.dataset['count'] !== undefined) return el.dataset['count'];
  const tables = el.querySelectorAll('table');
  if (tables.length === 1) return String(tables[0]!.querySelectorAll('tbody tr').length);
  return '';
}

function parts(): Part[] {
  const found = [...document.querySelectorAll<HTMLElement>('main section.sheet, .area-standing section.sheet, section.area-standing')].filter((el) => !el.closest('.drawer, [data-tabs=off]') && !el.classList.contains('measure') && el.querySelector(':scope > h2'));
  const top = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
  const used = new Set<string>();
  return top.map((el) => {
    const h = el.querySelector<HTMLElement>(':scope > h2')!;
    const label = labelOf(el, h);
    let slug = el.dataset['slug'] ?? slugOf(label);
    while (used.has(slug) || (document.getElementById(slug) && document.getElementById(slug) !== el)) slug = `${slug}-part`;
    used.add(slug);
    if (!el.id) el.id = `part-${slug}`;
    return { el, slug, label, count: countOf(el), cls: el.dataset['state'] ?? '' };
  });
}

function wrap(): HTMLElement {
  let w = document.getElementById('ptabs');
  if (!w) {
    w = document.createElement('div');
    w.id = 'ptabs';
    w.className = 'ptabs-wrap';
  }
  return w;
}

function select(list: Part[], slug: string | null, how: 'push' | 'replace' | 'none') {
  const pick = all ? null : (list.find((p) => p.slug === slug) ?? list.find((p) => p.el.dataset['default'] !== undefined) ?? list[0]!);
  // Only a person's choice is remembered: a default made before the page finished drawing must not stick.
  if (pick && (how !== 'none' || slug === pick.slug)) chosen = pick.slug;
  for (const p of list) {
    const on = !pick || p === pick;
    p.el.hidden = !on;
    const t = document.getElementById(`pt-${p.slug}`);
    t?.setAttribute('aria-selected', String(p === pick));
    t?.setAttribute('tabindex', p === pick || (!pick && p === list[0]) ? '0' : '-1');
  }
  document.getElementById('pt-all')?.setAttribute('aria-pressed', String(all));
  // On a phone the tabs scroll sideways: keep the open one in sight.
  const on = pick && document.getElementById(`pt-${pick.slug}`);
  const strip = on?.parentElement;
  if (on && strip && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.offsetLeft - 24);
  document.body.classList.toggle('ptabs-all', all);
  const hash = all ? '#all' : `#${pick!.slug}`;
  if (how !== 'none' && location.hash !== hash) history[how === 'push' ? 'pushState' : 'replaceState']?.(null, '', `${location.pathname}${location.search}${hash}`);
}

/** A hash names a tab, "all", or something inside a sheet: open what it names. */
function fromHash(list: Part[]): boolean {
  const h = decodeURIComponent(location.hash.slice(1));
  if (!h) return false;
  if (h === 'all') {
    all = true;
    select(list, null, 'none');
    return true;
  }
  const tab = list.find((p) => p.slug === h);
  if (tab) {
    all = false;
    select(list, tab.slug, 'none');
    return true;
  }
  const target = document.getElementById(h);
  const holder = target && list.find((p) => p.el.contains(target));
  if (holder) {
    all = false;
    select(list, holder.slug, 'none');
    requestAnimationFrame(() => target!.scrollIntoView({ block: 'start' }));
    return true;
  }
  return false;
}

let list: Part[] = [];

function apply() {
  list = parts();
  const w = document.getElementById('ptabs');
  if (list.length < MIN) {
    w?.remove();
    for (const p of list) p.el.hidden = false;
    built = '';
    return;
  }
  const strip = wrap();
  const sig = list.map((p) => `${p.slug}|${p.label}|${p.count}|${p.cls}`).join('\n');
  if (sig !== built || !strip.isConnected) {
    built = sig;
    strip.innerHTML = `<div class="ptabs" role="tablist" aria-label="On this page">${list
      .map((p) => `<a role="tab" class="ptab" id="pt-${p.slug}" href="#${p.slug}" aria-controls="${p.el.id}"><span class="pt-name">${esc(p.label)}</span>${p.count ? `<span class="pt-n${p.cls ? ` ${p.cls}` : ''}">${esc(p.count)}</span>` : ''}</a>`)
      .join('')}</div><button type="button" class="pt-all" id="pt-all" aria-pressed="false">All on one page</button>`;
  }
  // The strip sits over the first sheet, under whatever leads the page (the measure); if that would put it below the
  // first screen, it opens the page's main part instead, so the way to every part is always in sight.
  // Each place is decided from where things are now, and the strip moves only when the place changes, so it never flips.
  const first = list[0]!.el;
  const main = document.querySelector('main');
  if (!strip.isConnected) first.before(strip);
  const atFirst = strip.nextElementSibling === first;
  const y = (atFirst ? strip : first).getBoundingClientRect().top + scrollY;
  const top = !!main && y > innerHeight * 0.85;
  if (top && main.firstElementChild !== strip) main.prepend(strip);
  else if (!top && !atFirst) first.before(strip);
  for (const p of list) {
    p.el.setAttribute('role', 'tabpanel');
    p.el.setAttribute('aria-labelledby', `pt-${p.slug}`);
  }
  if (!fromHash(list)) select(list, chosen, 'none');
}

const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

let queued = false;
function soon() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    apply();
  });
}

function start() {
  document.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const tab = t.closest<HTMLElement>('.ptab');
    if (tab) {
      e.preventDefault();
      all = false;
      select(list, tab.id.slice(3), 'push');
      return;
    }
    if (t.closest('#pt-all')) {
      all = !all;
      select(list, chosen, 'push');
      return;
    }
    // A link to something on this page inside a closed tab opens that tab first.
    const a = t.closest<HTMLAnchorElement>('a[href*="#"]');
    if (a && a.pathname === location.pathname && a.hash) {
      const target = document.getElementById(decodeURIComponent(a.hash.slice(1)));
      const holder = target && list.find((p) => p.el.contains(target) && p.el.hidden);
      if (holder) {
        all = false;
        select(list, holder.slug, 'none');
      }
    }
  });
  document.addEventListener('keydown', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.ptab');
    if (!t) return;
    const tabs = [...document.querySelectorAll<HTMLElement>('.ptab')];
    const k = tabs.indexOf(t);
    const to = e.key === 'ArrowRight' ? tabs[(k + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(k - 1 + tabs.length) % tabs.length] : e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1) : e.key === ' ' ? t : null;
    if (!to) return;
    e.preventDefault();
    all = false;
    select(list, to.id.slice(3), 'replace');
    to.focus();
    to.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  window.addEventListener('popstate', () => {
    if (!fromHash(list)) {
      all = false;
      select(list, null, 'none');
    }
  });
  window.addEventListener('hashchange', () => fromHash(list));
  let w = innerWidth;
  window.addEventListener('resize', () => {
    if (innerWidth === w) return;
    w = innerWidth;
    soon();
  });
  new MutationObserver((ms) => {
    if (ms.some((m) => !(m.target instanceof Element && m.target.closest('#ptabs')))) soon();
  }).observe(document.body, { childList: true, subtree: true });
  apply();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
}
