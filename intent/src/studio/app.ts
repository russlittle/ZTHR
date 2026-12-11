/**
 * The intent studio: the whole front door in one page. The person writes, speaks or drops their intent; Claude
 * and any other model read it; every difference and gap is a redline answered in a tap; the schematic fills in
 * as they go; a revision is released as the package the factory builds to. The engine is the same one the
 * command line runs, so a release made here and one made there are the same bytes.
 */
import { checkReading, type Ballooned, type Question, type Slot } from '../frame.ts';
import { field } from '../form.ts';
import { htmlToMarkdown, isHtml } from '../intake/html.ts';
import { prepare, type Given, type Prepared } from '../pipeline.ts';
import { STAGES, type Stage } from '../progress.ts';
import { readingPrompt } from '../prompt.ts';
import { ranked } from '../readback.ts';
import { release } from '../release.ts';
import { zip } from '../zip.ts';
import { graph, type Graph } from '../graph.ts';
import { suggestJourneys, type OwnJourney } from '../journeys.ts';
import { buildView, specSheet, outcomesView, informationView, complianceView, operationsView, informationRollup, reviewView, type TrailStep, datumStructure, relationshipView, type RelViewMode, detail, entities, inspectionPlan, intentBoard, intentMap, intentOutline, intentTable, lineDetail, releasePreview, icon } from './views.ts';
import { manifest, type Manifest, type Source } from '../manifest.ts';
import { review, type Review } from '../review.ts';
import type { Tune } from '../pipeline.ts';
import { sha256 } from '../hash.ts';
import { settle, type Options } from '../interfaces.ts';
import { framework } from '../outcomes.ts';
import { schemaOf } from '../schema.ts';
import { scopeOf } from '../compliance.ts';
import { handoff, paintLine, setFocus } from '../console/line.ts';
import housekeepingData from '../../catalog/housekeeping.json' with { type: 'json' };

const HOUSEKEEPING = new Set((housekeepingData as { parts: { name: string }[] }).parts.map((x) => x.name));
import { studioFlow } from '../console/pipeline.ts';
import { openProduct, stash } from '../console/products.ts';
import { intentTitle } from '../title.ts';
import { untouchedExample } from './example.ts';
import { exampleBySlug, exampleCopy, examplePicker, openedMessage } from './examples.ts';
import { studioStage } from './stage.ts';
import { pickCopy } from './sync.ts';

// ---------------------------------------------------------------- platform capabilities, each optional

type Use = (name: string) => Promise<unknown>;
const claudeUse: Use = (name) => {
  const c = (window as unknown as { claude?: { use: Use } }).claude;
  return c ? c.use(name).catch(() => null) : Promise.resolve(null);
};

// ---------------------------------------------------------------- state

interface Issued {
  readonly revision: number;
  readonly reason: string | null;
  readonly package: string;
  readonly ready: boolean;
  readonly datum: { revision: number; statements: Ballooned[] };
  readonly balloons: Record<string, number>;
  /** What it was built from, so the same bytes can be rebuilt on any later visit. */
  readonly inputs?: { path: string; words: string; readings: unknown[]; answers: Record<string, Given>; journeys?: { accepted: string[]; own: OwnJourney[] }; options?: Options; provided?: { path: string; text: string }; people?: { holder?: { name: string; role: string }; tune?: Record<string, Tune> } };
}
interface State {
  v: 1;
  path: string;
  words: string;
  readings: unknown[];
  answers: Record<string, Given>;
  releases: Issued[];
  showAll: boolean;
  /** The person's signature on one exact datum: change a word and it lapses. */
  signed: { datum: string; at: string; by?: string } | null;
  /** Who holds the intent, and the product (part family) it belongs to. */
  holder: { name: string; role: string };
  product: string;
  /** How each person who will use it is tuned. */
  tune: Record<string, Tune>;
  /** The factory spec sheet: which interfaces are switched on. */
  options: Options;
  /** Answers the person took on the suggestion without being sure: carried as assumptions to revisit. */
  unsure: Record<string, true>;
  /** The question each answer was given to, so an answer can be shown and changed later. */
  asked: Record<string, string>;
  /** Questions put to the back for now: still open, just not in the way. */
  skipped: string[];
  /** Journeys the person added from the suggestions, and their own. */
  journeys: { accepted: string[]; own: OwnJourney[] };
  view: View;
  expanded: string[];
  previewFile: string;
  planFilter: string;
  zoom: number;
  wide: boolean;
  buildFilter: Source | 'all';
  /** Intent map layout: top-down by default so it is never half cut off, with wide and compact options. */
  mapLayout?: 'board' | 'outline' | 'table' | 'topdown' | 'wide' | 'compact';
  /** Which relationship view is shown (diagram, matrix, or connections list). */
  relView?: RelViewMode;
  /** The record open on the Information view. */
  record?: string | null;
  /** A schema the team already has, brought in as a Prisma file: kept as provided. */
  provided?: { path: string; text: string } | null;
  /** When this work last changed, so the newer of this browser's copy and the workspace's is the one kept. */
  savedAt?: string;
}
type View = 'map' | 'review' | 'outcomes' | 'information' | 'compliance' | 'operations' | 'structure' | 'plan' | 'build' | 'preview' | 'parts';
/** The studio serves two departments from one state: the intent studio says what it must do, engineering specifies it. */
const DEPT: 'intent' | 'engineering' = document.body.dataset['dept'] === 'engineering' ? 'engineering' : 'intent';
const DEPT_VIEWS: Record<typeof DEPT, readonly View[]> = {
  intent: ['map', 'review', 'parts', 'structure'],
  engineering: ['outcomes', 'information', 'compliance', 'operations', 'plan', 'build', 'preview'],
};
const ALL_VIEWS: readonly { key: View; label: string; ico: string }[] = [
  { key: 'map', label: 'Intent map', ico: 'end' },
  { key: 'review', label: 'Review', ico: 'scenario' },
  { key: 'outcomes', label: 'Outcomes', ico: 'gauge' },
  { key: 'information', label: 'Information', ico: 'group' },
  { key: 'compliance', label: 'Compliance', ico: 'control' },
  { key: 'operations', label: 'Operations', ico: 'gauge' },
  { key: 'structure', label: 'Spec structure', ico: 'group' },
  { key: 'plan', label: 'Inspection plan', ico: 'gauge' },
  { key: 'build', label: 'Build manifest', ico: 'group' },
  { key: 'preview', label: 'Release preview', ico: 'scenario' },
  { key: 'parts', label: 'Spec items', ico: 'statement' },
];
const VIEWS = DEPT_VIEWS[DEPT].map((k) => ALL_VIEWS.find((v) => v.key === k)!);
/** Which department shows a view, so a link to it from the other one goes there. */
const homeOf = (v: View): typeof DEPT => (DEPT_VIEWS.engineering.includes(v) ? 'engineering' : 'intent');
const empty = (): State => ({ v: 1, path: 'intent.md', words: '', readings: [], answers: {}, releases: [], showAll: false, signed: null, unsure: {}, asked: {}, skipped: [], journeys: { accepted: [], own: [] }, view: 'map', expanded: [], previewFile: 'schematic.md', planFilter: 'all', zoom: 0, wide: false, buildFilter: 'all', holder: { name: '', role: '' }, product: '', tune: {}, options: {} });
let state: State = empty();
let prepared: Prepared | null = null;
let lastBalloons = new Set<number>();

const cssEsc = (v: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\\]\[]/g, '\\$&'));
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const say = (id: string, text: string, bad = false) => {
  const el = $(id);
  el.textContent = text;
  el.classList.toggle('bad', bad);
};

// ---------------------------------------------------------------- saving: the person's own private space, or this browser

const LOCAL = 'intent-studio:v1';
let remote: { set(d: Record<string, unknown>): Promise<void>; get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }> } | null = null;
let saving = false;
let pending = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave() {
  state.savedAt = new Date().toISOString();
  try {
    localStorage.setItem(LOCAL, JSON.stringify(state));
  } catch {
    /* a browser that keeps nothing still works for this visit */
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 1200);
}
async function flush() {
  if (!remote) return;
  if (saving) {
    pending = true;
    return;
  }
  saving = true;
  try {
    await remote.set({ v: 1, json: JSON.stringify(state) });
    say('words-status', 'Saved to your private space.');
  } catch {
    say('words-status', 'Saved in this browser only.');
  } finally {
    saving = false;
    if (pending) {
      pending = false;
      void flush();
    }
  }
}

// ---------------------------------------------------------------- the engine, run on every change

function compute(): Prepared {
  const last = state.releases.at(-1);
  return prepare({
    files: [{ path: state.path, text: state.words }, ...(state.provided ? [state.provided] : [])],
    readings: state.readings,
    answers: state.answers,
    journeys: state.journeys,
    people: { ...(state.holder.name || state.holder.role ? { holder: state.holder } : {}), tune: state.tune },
    options: state.options,
    ...(last ? { prior: last.balloons } : {}),
  });
}

/** One change on the spec sheet, as a new options object. */
function specChange(o: Options, key: string, t: HTMLInputElement | HTMLSelectElement): Options {
  const checked = (t as HTMLInputElement).checked;
  const toggle = (list: readonly string[] | undefined, v: string) => (checked ? [...new Set([...(list ?? []), v])] : (list ?? []).filter((x) => x !== v));
  switch (key) {
    case 'api-reach': return { ...o, api: { ...o.api, reach: t.value as 'off' | 'all' | 'some' } };
    case 'api-feature': return { ...o, api: { ...o.api, features: toggle(o.api?.features, t.value) } };
    case 'api-events': return { ...o, api: { ...o.api, events: checked } };
    case 'api-agents': return { ...o, api: { ...o.api, agents: checked } };
    case 'training-reach': return { ...o, training: { ...o.training, reach: t.value as 'off' | 'all' | 'some' } };
    case 'training-feature': return { ...o, training: { ...o.training, features: toggle(o.training?.features, t.value) } };
    case 'query': return { ...o, admin: { query: t.value as 'off' | 'non-production' | 'everywhere' } };
    case 'tickets': return { ...o, connect: { ...o.connect, tickets: t.value as never } };
    case 'wiki': return { ...o, connect: { ...o.connect, wiki: t.value as never } };
    case 'feed': return { ...o, connect: { ...o.connect, feed: checked } };
    case 'feedback': return { ...o, feedback: t.value as 'everywhere' | 'testing' | 'off' };
    case 'compliance': return { ...o, compliance: toggle(o.compliance, t.value) };
    case 'usage': return { ...o, usage: t.value as 'off' | 'counts' | 'consented' };
    case 'chat': return { ...o, connect: { ...o.connect, chat: t.value } };
    case 'feedTo': return { ...o, connect: { ...o.connect, feedTo: t.value } };
    case 'identity': return { ...o, connect: { ...o.connect, identity: t.value } };
    default: return o;
  }
}

const built = new WeakMap<Prepared, Map<string, ReturnType<typeof release>>>();
function currentRelease(p: Prepared, reason?: string) {
  const last = state.releases.at(-1);
  const key = `${last?.revision ?? 0}:${reason ?? ''}`;
  const m = built.get(p) ?? new Map<string, ReturnType<typeof release>>();
  built.set(p, m);
  const hit = m.get(key);
  if (hit) return hit;
  const out = buildRelease(p, last, reason);
  m.set(key, out);
  return out;
}
function buildRelease(p: Prepared, last: Issued | undefined, reason?: string) {
  return release(p, { revision: (last?.revision ?? 0) + 1, ...(last ? { prior: { revision: last.revision, datum: last.datum } } : {}), ...(reason ? { reason } : {}) });
}

/** The same rule the built-in examples are held to when they open: see stage.ts. */
function stage(p: Prepared): Stage {
  return studioStage(p, state, datumHash(p));
}

function datumHash(p: Prepared): string {
  return sha256(currentRelease(p, 'check').files['datum.json']!);
}
function isSigned(p: Prepared): boolean {
  return !!state.signed && !p.questions.length && !p.unread.length && state.signed.datum === datumHash(p);
}


function render(fromAnswer = false) {
  prepared = compute();
  const has = !!state.words.trim();
  const wordsEl = document.getElementById('words') as HTMLTextAreaElement | null;
  if (wordsEl) {
    wordsEl.placeholder = has || state.releases.length ? '' : 'Describe what you want in plain words, or try an example below.';
  }
  const exBtn = document.getElementById('example');
  if (exBtn) {
    exBtn.classList.toggle('primary', !has);
    exBtn.classList.toggle('quiet', has);
  }
  const wordsBox = document.getElementById('words-box');
  if (wordsBox) {
    let banner = wordsBox.querySelector<HTMLElement>('.demo-banner');
    if (has && untouchedExample(state)) {
      if (!banner) {
        banner = document.createElement('div');
        banner.className = 'demo-banner';
        banner.innerHTML = '<span>Showing demo text (an untouched example).</span><button type="button" class="btn quiet small" data-clear-demo>Clear demo text</button>';
        wordsEl?.parentElement?.insertBefore(banner, wordsEl);
      }
    } else banner?.remove();
  }
  document.body.classList.toggle('has-words', has);
  lastGraph = graph(prepared);
  lastManifest = manifest(prepared);
  lastReview = review(prepared);
  lastRelease = currentRelease(prepared, state.releases.length ? 'preview' : undefined);
  lastFiles = lastRelease.files;
  if (!DEPT_VIEWS[DEPT].includes(state.view)) state.view = DEPT_VIEWS[DEPT][0]!;
  renderReadings(prepared);
  renderRedlines(prepared, fromAnswer);
  renderSheet(prepared);
  renderRelease(prepared);
  renderChain(prepared);
  if (DEPT === 'engineering') renderEngineering(prepared);
  renderSteps(prepared);
  if (goSign) {
    goSign = false;
    showTab('sign');
    document.getElementById('sign')?.focus();
  }
  setFocus(state.product || productTitle(prepared));
  // The lamps need the whole flow worked out again, so they follow typing at a walk, not on every key.
  clearTimeout(paintTimer);
  paintTimer = setTimeout(() => paintLine(studioFlow(JSON.stringify(state), null)), 600);
  renderHandoff(prepared);
}

const productTitle = (p: Prepared) => intentTitle({ heading: p.model.title, path: state.path, product: state.product, end: p.model.end, words: state.words });

/** The one action that sends the work on: from the studio to engineering once signed, from engineering to the factory once released. */
function renderHandoff(p: Prepared) {
  const el = document.getElementById('handoff-slot');
  if (!el) return;
  if (DEPT === 'intent') {
    const signed = isSigned(p);
    el.innerHTML = state.words.trim() ? handoff('intent', signed, signed ? 'The intent package is signed. Product engineering turns it into the product spec: outcomes, data, compliance, operations, measures and tests.' : `Product engineering can preview it now; it works from what you sign. ${p.questions.length ? `${p.questions.length} question${p.questions.length === 1 ? '' : 's'} still open.` : 'Sign it in the Sign tab when it says what you mean.'}`) : '';
  } else {
    const last = state.releases.at(-1);
    el.innerHTML = handoff('design', !!last?.ready, last?.ready ? `Revision ${last.revision} is released. Manufacturing engineering builds the build package from it.` : 'Release the product spec when the checklist holds; manufacturing engineering works only from a released revision.');
  }
}

let lastRelease: ReturnType<typeof release> | null = null;
let paintTimer: ReturnType<typeof setTimeout> | undefined;

/** Engineering's checklist: every part of a complete specification, whether it holds, and the view that shows it. */
function renderEngineering(p: Prepared) {
  const el = document.getElementById('eng-panel');
  if (!el || !lastManifest || !lastRelease) return;
  const fw = framework(p, lastManifest);
  const info = schemaOf(p);
  const sc = scopeOf(p, info);
  const gs = lastGraph?.nodes.filter((x) => x.lane === 'instruments').length ?? 0;
  const measures = p.statements.filter((x) => x.slot === 'measures');
  const unread = measures.filter((x) => !x.tolerance || /unread/.test(x.tolerance)).length;
  const compliance = lastRelease.problems.filter((x) => /complian|card|sensitive|control/i.test(x));
  const o = settle(state.options);
  const signed = isSigned(p);
  const row = (ok: boolean | null, title: string, text: string, view: View) => `<li class="ck ${ok === null ? 'ck-info' : ok ? 'ck-ok' : 'ck-open'}"><span class="ck-mark" aria-hidden="true">${ok === null ? '•' : ok ? '✓' : '!'}</span><div><strong>${title}</strong><span class="sr">${ok === null ? '' : ok ? ': holds' : ': open'}</span><p>${text}</p><button type="button" class="btn quiet" data-view="${view}">Open ${esc(ALL_VIEWS.find((v) => v.key === view)!.label.toLowerCase())}</button></div></li>`;
  const missing = fw.outcomes.reduce((a, x) => a + x.missing.length, 0);
  el.innerHTML = `<h2 id="h-eng">Engineering checklist</h2>
<p class="lede">${signed ? 'Specifying the signed intent package.' : `<strong>Not signed yet.</strong> This is a preview of the unsigned intent package; <a href="/intent">sign it in the studio</a> before it is built.`}</p>
<ol class="cklist">
${row(missing === 0 && fw.outcomes.length > 0, 'Outcomes', fw.outcomes.length ? `${fw.outcomes.length} outcome${fw.outcomes.length === 1 ? '' : 's'}, each with how it is assessed, its criteria, a passing target and its evidence.${missing ? ` ${missing} item${missing === 1 ? '' : 's'} missing.` : ''}` : 'No outcome stated yet: say what will be true when it works.', 'outcomes')}
${row(info.unread.length === 0, 'Information', `${info.entities.length} record${info.entities.length === 1 ? '' : 's'}, ${info.entities.reduce((a, e) => a + e.fields.length, 0)} fields and ${info.rules.length} integrity rules, signed with the schematic.${info.unread.length ? ` ${info.unread.length} sentence${info.unread.length === 1 ? '' : 's'} not read.` : ''}`, 'information')}
${row(compliance.length === 0, 'Compliance', `${sc.inScope.length ? `In scope: ${esc(sc.inScope.map((x) => x.id.toUpperCase()).join(', '))}.` : 'No framework in scope.'}${sc.suggested.length ? ` Suggested: ${esc(sc.suggested.map((x) => x.id.toUpperCase()).join(', '))}.` : ''}${compliance.length ? ` ${compliance.length} problem${compliance.length === 1 ? '' : 's'}.` : ''}`, 'compliance')}
${row(null, 'Operations', 'Service levels from the schematic, the delivery stages and their gates, alerts and the runbook.', 'operations')}
${row(unread === 0 && gs > 0, 'Measures and tests', `${gs} gauge${gs === 1 ? '' : 's'} and ${measures.length} measure${measures.length === 1 ? '' : 's'}${unread ? `; ${unread} without a tolerance a machine can read` : ', each with a tolerance a machine can check'}.`, 'plan')}
${row(lastManifest.gaps.length === 0, 'Spec sheet and build manifest', `${lastManifest.lines.length} lines. API ${o.api.reach}, sign-in ${o.connect.identity}, report a problem ${o.feedback}.${lastManifest.gaps.length ? ` ${lastManifest.gaps.length} balloon${lastManifest.gaps.length === 1 ? '' : 's'} nothing builds.` : ''}`, 'build')}
${(() => {
  const hk = lastManifest.lines.filter((l) => HOUSEKEEPING.has(l.part));
  const coded = hk.filter((l) => l.library.length > 0);
  return row(null, 'Housekeeping', `${hk.length} housekeeping part${hk.length === 1 ? '' : 's'} on the manifest (paging, conflicts, retries, retention, expiries and the rest), ${coded.length} started from tested blocks. The factory designs only what is different.`, 'build');
})()}
${row(lastRelease.problems.length === 0 && p.questions.length === 0, 'The package', `${Object.keys(lastFiles).length} files.${lastRelease.problems.length ? ` ${lastRelease.problems.length} problem${lastRelease.problems.length === 1 ? '' : 's'} before it is ready.` : ' Ready to release when signed.'}`, 'preview')}
</ol>`;
}

/** The chain at the top: what these words have become so far, each step a way into the view that shows it. */
function renderChain(p: Prepared) {
  const el = $('chain');
  if (!state.words.trim() || !lastGraph || !lastManifest) {
    el.className = 'chain promise';
    el.innerHTML = [
      ['Your words', 'rough is fine'],
      ['A numbered schematic', 'every statement traced to its source'],
      ['A few questions', 'only the ones that change the build'],
      ['A build manifest', 'what exists, and what gets made'],
      ['Journeys that prove it', 'walked as a person would'],
    ]
      .map(([n, w]) => `<li><span class="link" role="presentation"><span class="n">${n}</span><span class="w">${w}</span></span></li>`)
      .join('');
    return;
  }
  el.className = 'chain';
  const checks = lastGraph.nodes.filter((n) => n.lane === 'instruments').length;
  const m = lastManifest;
  const made = m.counts['make: catalogued'] + m.counts['make: new'];
  const journeys = lastGraph.nodes.filter((n) => n.kind === 'gauge').length;
  const q = p.questions.length;
  const suggested = suggestJourneys(p).filter((x) => !state.journeys.accepted.includes(x.id)).length;
  const step = (n: string | number, w: string, go: string, cls = '', more = '') => `<li><button type="button" class="link ${cls}" data-chain="${go}"${more ? ` title="${more}"` : ''}><span class="n">${n}</span><span class="w">${w}</span>${more ? `<span class="sr">, ${more}</span>` : ''}</button></li>`;
  el.innerHTML = [
    step(p.statements.length, `numbered statement${p.statements.length === 1 ? '' : 's'}`, 'map'),
    (() => {
      const r = informationRollup(schemaOf(p));
      return step(r.records, `record${r.records === 1 ? '' : 's'} kept${r.unread ? `, ${r.unread} sentence${r.unread === 1 ? '' : 's'} not read` : ''}`, 'information', r.unread ? 'red' : '');
    })(),
    (() => {
      const info = schemaOf(p);
      const sc = scopeOf(p, info);
      const sensitive = info.entities.reduce((a, e) => a + e.fields.filter((f) => ['contact', 'financial', 'private', 'health'].includes(f.sensitivity)).length, 0);
      const open = sc.suggested.filter((x) => x.id !== 'soc2').length;
      return step(sc.inScope.length, `framework${sc.inScope.length === 1 ? '' : 's'} in scope${open ? `, ${open} suggested` : ''}`, 'compliance', open ? 'red' : '', `${sensitive} sensitive field${sensitive === 1 ? '' : 's'} governed`);
    })(),
    step(checks, 'tests and checks', 'plan'),
    step(m.lines.length, `parts, ${made} to make`, 'build'),
    step(journeys, `journey${journeys === 1 ? '' : 's'} to prove it`, 'plan', '', suggested ? `${suggested} more suggested` : ''),
  ].join('');
}

// ---------------------------------------------------------------- the stepper

/** The work, as tabs: each step of it, with where it stands. The tab you are on owns the column beside the sheet. */
type Tab = 'words' | 'readings' | 'redlines' | 'sheet' | 'sign' | 'checklist' | 'release';
interface TabDef {
  key: Tab;
  panel: string;
  n: number;
  name: string;
}
const TABS: readonly TabDef[] =
  DEPT === 'engineering'
    ? [
        { key: 'checklist', panel: 'eng-panel', n: 1, name: 'Checklist' },
        { key: 'sheet', panel: 'sheet', n: 2, name: 'Specification' },
        { key: 'release', panel: 'release', n: 3, name: 'Release' },
      ]
    : [
        { key: 'words', panel: 'words-box', n: 1, name: 'Describe goal' },
        { key: 'readings', panel: 'readings-box', n: 2, name: 'AI review' },
        { key: 'redlines', panel: 'redlines-panel', n: 3, name: 'Open questions' },
        { key: 'sheet', panel: 'sheet', n: 4, name: 'Spec map' },
        { key: 'sign', panel: 'release', n: 5, name: 'Approve & lock' },
      ];
const tabOfHash = (): Tab | null => {
  const h = location.hash.slice(1);
  return TABS.some((t) => t.key === h) ? (h as Tab) : null;
};
let tab: Tab | null = tabOfHash();
/** The last tab beside the sheet, for the way back from the sheet on its own. */
let workTab: Tab = DEPT === 'engineering' ? 'checklist' : 'words';
let goSign = false;

/** The tab where the work stands: what the next thing to do is. */
function stageTab(p: Prepared, s: Stage = stage(p), signed = s === 'signed' || s === 'released'): Tab {
  if (DEPT === 'engineering') return signed && !document.querySelector('#eng-panel .ck-open') ? 'release' : 'checklist';
  if (!state.words.trim()) return 'words';
  if (s === 'read' && !sample) return p.questions.length ? 'redlines' : 'sign';
  return s === 'read' ? 'readings' : s === 'questions' ? 'redlines' : s === 'rough' ? 'words' : 'sign';
}

function showTab(t: Tab, how: 'push' | 'replace' | 'none' = 'none') {
  if (!TABS.some((x) => x.key === t)) return;
  tab = t;
  if (t !== 'sheet') workTab = t;
  if (how !== 'none' && location.hash !== `#${t}`) history[how === 'push' ? 'pushState' : 'replaceState']?.(null, '', `${location.pathname}${location.search}#${t}`);
  applyTab();
}

function applyTab() {
  const t = tab ?? 'words';
  document.body.dataset['tab'] = t;
  for (const d of TABS) {
    const b = document.getElementById(`wt-${d.key}`);
    b?.setAttribute('aria-selected', String(d.key === t));
    b?.setAttribute('tabindex', d.key === t ? '0' : '-1');
    if (d.panel !== 'sheet') document.getElementById(d.panel)?.classList.toggle('off', d.key !== t);
  }
  // On a phone the tabs scroll sideways: keep the one you are on in sight.
  const on = document.getElementById(`wt-${t}`);
  const strip = on?.parentElement;
  if (on && strip && strip.scrollWidth > strip.clientWidth) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.offsetLeft - 24);
  // The column scrolls on its own: a new job starts at its top.
  const col = document.getElementById('col-work');
  if (col) col.scrollTop = 0;
  const wide = document.querySelector<HTMLElement>('[data-wide]');
  if (wide) {
    wide.setAttribute('aria-pressed', String(t === 'sheet'));
    wide.textContent = t === 'sheet' ? `Back to ${TABS.find((x) => x.key === workTab)!.name.toLowerCase()}` : 'Full width';
  }
}

function renderSteps(p: Prepared) {
  const s = stage(p);
  const i = STAGES.findIndex((x) => x.key === s);
  document.body.dataset['step'] = String(i + 1);
  document.body.dataset['view'] = state.view;
  const has = !!state.words.trim();
  const wordsEl = document.getElementById('words') as HTMLTextAreaElement | null;
  if (wordsEl) {
    wordsEl.placeholder = has || state.releases.length ? '' : 'Describe what you want in plain words, or try an example below.';
  }
  const exBtn = document.getElementById('example');
  if (exBtn) {
    exBtn.classList.toggle('primary', !has);
    exBtn.classList.toggle('quiet', has);
  }
  const wordsBox = document.getElementById('words-box');
  if (wordsBox) {
    let banner = wordsBox.querySelector<HTMLElement>('.demo-banner');
    if (has && untouchedExample(state)) {
      if (!banner) {
        banner = document.createElement('div');
        banner.className = 'demo-banner';
        banner.innerHTML = '<span>Showing demo text (an untouched example).</span><button type="button" class="btn quiet small" data-clear-demo>Clear demo text</button>';
        wordsEl?.parentElement?.insertBefore(banner, wordsEl);
      }
    } else banner?.remove();
  }
  const signed = isSigned(p);
  const released = s === 'released';
  if (!tab || (!has && tab !== 'words' && DEPT === 'intent')) tab = stageTab(p, s, signed);
  const lines = state.words.split('\n').filter((l) => l.trim()).length;
  const readings = state.readings.filter((r) => checkReading(r).ok).length;
  const q = p.questions.length;
  const last = state.releases.at(-1);
  const ready = !q && !p.unread.length;
  const openChecks = document.querySelectorAll('#eng-panel .ck-open').length;
  // What each tab says about itself: a count, or where it stands, so nothing in a closed tab is out of sight.
  const meta = (k: Tab): { text: string; cls?: string; done?: boolean; off?: boolean } => {
    if (DEPT === 'intent' && !has && k !== 'words') return { text: 'after your words', off: true };
    switch (k) {
      case 'words':
        return has ? { text: `${lines} line${lines === 1 ? '' : 's'}`, done: true } : { text: 'start here' };
      case 'readings':
        return (p.unread.length && sample)
          ? { text: `${p.unread.length} sentence${p.unread.length === 1 ? '' : 's'} need${p.unread.length === 1 ? 's' : ''} AI review`, cls: 'red' }
          : { text: readings ? `${readings} reading${readings === 1 ? '' : 's'}` : 'optional', done: true };
      case 'redlines':
        return q ? { text: `${q} to settle`, cls: 'red' } : { text: 'all settled', cls: 'ok', done: true };
      case 'sheet':
        return { text: `${p.statements.length} statement${p.statements.length === 1 ? '' : 's'}`, done: signed || !!last?.ready };
      case 'sign':
        return released && last ? { text: `revision ${last.revision} released`, cls: 'ok', done: true } : signed ? { text: 'signed', cls: 'ok', done: true } : ready ? { text: 'ready to sign' } : { text: 'not ready yet' };
      case 'checklist':
        return openChecks ? { text: `${openChecks} open`, cls: 'red' } : { text: 'all hold', cls: 'ok', done: true };
      case 'release':
        return last?.ready ? { text: `revision ${last.revision} released`, cls: 'ok', done: true } : signed ? { text: `revision ${(last?.revision ?? 0) + 1} ready` } : { text: 'not signed yet' };
    }
  };
  const now = released ? null : stageTab(p, s, signed);
  const tabs = TABS.map((d) => {
    const m = meta(d.key);
    const cls = m.done && d.key !== now ? 'done' : d.key === now ? 'now' : '';
    const mark = m.done && d.key !== now ? '✓' : String(d.n);
    return `<a role="tab" class="wtab ${cls}" id="wt-${d.key}" href="#${d.key}" aria-controls="${d.panel}" aria-selected="${d.key === tab}" tabindex="${d.key === tab ? 0 : -1}"${m.off ? ' aria-disabled="true"' : ''}><span class="dot" aria-hidden="true">${mark}</span><span class="name">${d.name}</span><span class="meta${m.cls ? ` ${m.cls}` : ''}">${m.text}${d.key === now && has ? '<span class="sr">, the next step</span>' : ''}</span></a>`;
  }).join('');
  // The one thing to do next, named clearly with a plain-English hint of what it opens and why.
  const next = ((): string => {
    const wrap = (btn: string, hint: string) => `<div class="next-act">${btn}<span class="next-hint">${esc(hint)}</span></div>`;
    if (DEPT === 'engineering') {
      if (!has) return wrap('<a class="btn primary" href="/intent#words">Write intent in Studio →</a>', 'Start by describing the goal in Intent Studio');
      if (!signed) return wrap('<a class="btn" href="/intent#sign">Sign spec in Studio →</a>', 'Holder signature is required before engineering release');
      if (openChecks) return wrap(`<button type="button" class="btn primary" data-go="checklist" title="Review ${openChecks} open engineering check(s)">Resolve ${openChecks} checklist item${openChecks === 1 ? '' : 's'} →</button>`, `Opens Checklist: verify ${openChecks} remaining item${openChecks === 1 ? '' : 's'} before release`);
      return released
        ? wrap('<a class="btn primary" href="/process">Open manufacturing engineering →</a>', 'Spec is released; continue to process & tooling setup')
        : wrap(`<button type="button" class="btn primary" data-go="release" data-focus="issue">Release revision ${(last?.revision ?? 0) + 1} →</button>`, 'All checks pass; package and publish this revision');
    }
    if (!has) return wrap('<button type="button" class="btn primary" data-go="words" data-focus="example" title="Load a sample specification into Step 1">Load a sample intent →</button>', 'Try a pre-filled example in Step 1 to explore');
    if (s === 'read' && sample) return wrap(`<button type="button" class="btn primary" data-go="readings" data-focus="read-claude">Review ${p.unread.length} unclear sentence${p.unread.length === 1 ? '' : 's'} with AI →</button>`, 'Opens Step 2 (Readings) to interpret prose rules could not parse');
    if (s === 'questions' || (s === 'read' && q > 0)) return wrap(`<button type="button" class="btn primary" data-go="redlines" data-focus="redlines" title="Open Step 3 (Redlines) to settle ${q} open decision(s)">Resolve ${q === 1 ? '1 open decision' : `${q} open decisions`} →</button>`, `Step 3 (Redlines): settle ${q === 1 ? 'this ambiguity' : 'these ambiguities'} before build`);
    if (s === 'readback' || s === 'read') return wrap('<button type="button" class="btn primary" data-go="sign" data-focus="sign" title="Open Step 5 (Sign) to review and lock this intent">Review &amp; sign spec →</button>', 'Step 5 (Sign): confirm assumptions and lock for engineering');
    return wrap('<a class="btn primary" href="/engineering">Open product engineering →</a>', 'Intent is signed; inspect parts, checks, and release');
  })();
  const doing = has ? STAGES[i]!.doing : DEPT === 'engineering' ? 'No intent yet: it is written and signed in the intent studio.' : 'Start with a few rough lines, or try an example.';
  $('steps').innerHTML = `<div class="wtabs" role="tablist" aria-label="${DEPT === 'engineering' ? 'Product engineering' : 'The work, step by step'}">${tabs}</div><div class="doing-row"><p class="doing" id="doing"><span class="of">${has ? `${STAGES[i]!.label}.` : 'Not started.'}</span> ${esc(doing)}</p>${next}</div>`;
  applyTab();
}

// ---------------------------------------------------------------- readings

const SUGGESTED_MODELS: ReadonlyArray<{ id: string; label: string; recommended?: boolean }> = [
  { id: 'claude', label: 'Claude', recommended: true },
  { id: 'gpt', label: 'GPT', recommended: true },
  { id: 'gemini', label: 'Gemini', recommended: true },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'llama', label: 'Llama' },
];
const SUGGESTED_IDS = new Set(SUGGESTED_MODELS.map((m) => m.id));
let selectedFamily = 'gemini';
let railCollapsed = false;

function setRailCollapsed(next: boolean) {
  railCollapsed = next;
  document.body.classList.toggle('rail-collapsed', railCollapsed);
  state.zoom = 0;
}

function familyLabel(fam: string): string {
  const clean = fam.replace(/^sample-/, '').toLowerCase();
  const hit = SUGGESTED_MODELS.find((m) => m.id === clean);
  if (hit) return fam.startsWith('sample-') ? `${hit.label} (sample)` : hit.label;
  return fam;
}

function renderReadings(p: Prepared) {
  const customItems = state.readings
    .map((r, i) => ({ r, i, c: checkReading(r) }))
    .filter(({ r, c }) => !c.ok || !SUGGESTED_IDS.has((r as { family?: string }).family ?? ''))
    .map(({ r, i, c }) => {
      const fam = typeof r === 'object' && r !== null && typeof (r as { family?: unknown }).family === 'string' ? (r as { family: string }).family : 'unknown';
      const label = familyLabel(fam);
      return `<li><span class="fam">Reviewed by ${esc(label)}</span>: ${c.ok ? 'ready' : `not usable (${esc(c.problems.join('; '))})`} <button class="btn quiet" type="button" data-remove-reading="${i}">Remove</button></li>`;
    });
  const readingsEl = $('readings');
  readingsEl.innerHTML = customItems.join('');
  readingsEl.hidden = customItems.length === 0;
  const families = new Set(state.readings.filter((r) => checkReading(r).ok).map((r) => (r as { family: string }).family));
  const optTag = document.getElementById('readings-opt-tag');
  if (optTag) optTag.textContent = p.unread.length ? `${p.unread.length} unclear` : 'Optional';
  const ledeEl = document.getElementById('readings-lede');
  if (ledeEl) {
    ledeEl.textContent = p.unread.length
      ? `${p.unread.length} sentence${p.unread.length === 1 ? '' : 's'} couldn’t be parsed by built-in rules. This static page has no AI API keys, so copy the prompt below into an external model or skip to #3 Redlines.`
      : 'Your words are already parsed by built-in rules — no AI reading is needed to build your plan. Add external model readings only for extra cross-checking (Pattern B20).';
  }
  const previewEl = document.getElementById('prompt-preview');
  if (previewEl && prepared) {
    previewEl.textContent = readingPrompt(prepared.model, selectedFamily).slice(0, 500) + '…';
    previewEl.hidden = false;
  }
  const metaEl = document.getElementById('readings-meta');
  if (metaEl) {
    metaEl.textContent = families.size >= 3
      ? `${families.size}/3 ✓`
      : families.size >= 2
        ? `${families.size}/3 (2 min ✓)`
        : `${families.size}/3 (2 min)`;
  }
  const checklistEl = document.getElementById('model-checklist');
  if (checklistEl) {
    const canClaude = !document.getElementById('read-claude')?.hasAttribute('hidden');
    checklistEl.innerHTML = SUGGESTED_MODELS.map((m) => {
      const done = families.has(m.id);
      const target = !done && selectedFamily === m.id;
      const idx = done ? state.readings.findIndex((r) => checkReading(r).ok && (r as { family: string }).family === m.id) : -1;
      const statusIcon = done ? '<span aria-hidden="true">✓</span>' : '<span aria-hidden="true">○</span>';
      if (done) {
        return `<li><div class="model-opt is-done">${statusIcon}<span class="m-name">${esc(m.label)}</span><span class="done-badge">Reviewed by ${esc(m.label)}</span>${idx >= 0 ? `<button class="m-rm" type="button" data-remove-reading="${idx}">Remove ${esc(m.label)}</button>` : ''}</div></li>`;
      }
      if (m.id === 'deepseek') {
        return `<li><div class="model-opt${target ? ' is-target' : ''}">${statusIcon}<span class="m-name">${esc(m.label)}</span><span class="rec-badge">Integrated</span><button class="btn quiet small" type="button" data-read-deepseek="1">Read with DeepSeek</button></div></li>`;
      }
      if (m.id === 'claude' && canClaude) {
        return `<li><div class="model-opt${target ? ' is-target' : ''}">${statusIcon}<span class="m-name">${esc(m.label)}</span><button class="btn quiet small" type="button" data-select-family="claude">Read with Claude</button></div></li>`;
      }
      const keyTip = 'You need to setup production keys';
      return `<li><div class="model-opt is-disabled" title="${keyTip}">${statusIcon}<span class="m-name">${esc(m.label)}</span><span class="key-badge" title="${keyTip}">Needs production keys</span><button class="btn quiet small" type="button" disabled title="${keyTip}">Locked</button></div></li>`;
    }).join('');
  }
  if (p.unread.length && state.words.trim()) say('read-status', families.size === 1 ? '1 family read. Add another (3 recommended) so agreement becomes fact.' : '');
}

// ---------------------------------------------------------------- redlines

/** The question open in the detail beside the list. */
let selQ: string | null = null;
/** For a pick-any question, the five shown now: humans choose well from about five, never a wall. */
const GROUP = 5;
const groupAt = new Map<string, number>();

/** A question as one short line: the question itself, with whose reading it came from set apart. */
function shortQ(q: Question): { title: string; src: string; about: string } {
  const src = /\s*\(([^()]*reading[^()]*)\)\.?\s*$/.exec(q.text);
  let t = src ? q.text.slice(0, src.index) : q.text;
  t = t.replace(/\s*Pick any it got right\.?$/, '').trim();
  // A long quotation is what the question is about, not the question: it goes under it, and the question stays one line.
  let about = '';
  const lead = /^For "([^"]{40,})":\s*(.)/.exec(t);
  const inner = /"([^"]{40,})"/.exec(t);
  if (lead) {
    about = lead[1]!;
    t = lead[2]!.toUpperCase() + t.slice(lead[0].length);
  } else if (inner) {
    about = inner[1]!;
    t = t.replace(inner[0], 'this');
  }
  return { title: t, src: src ? src[1]!.replace(/^one reading so far, by (\w+)$/, 'from $1’s reading') : '', about };
}
/** Questions of one kind asked of many items (how close for each measure, what share for each outcome) are one family. */
const familyOf = (q: Pick<Question, 'id'>): string => /^pair:(tolerance|achieved|confirm):/.exec(q.id)?.[0] ?? q.id;
const kindOf = (q: Question): string => {
  const a = q.answer;
  if (!a || a.kind === 'text') return 'in your words';
  if (a.kind === 'confirm') return 'yes, or say it better';
  if (a.kind === 'multi') return `tick what is right of ${a.options.length}`;
  return `one of ${a.options.length}`;
};

function renderRedlines(p: Prepared, fromAnswer: boolean) {
  const form = $('redlines');
  const panel = $('redlines-panel');
  if (!state.words.trim()) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  // Every open question is in the list at once, most important first: the list is short lines, so all fit.
  const budget = 99;
  const later = new Set(state.skipped);
  const now = ranked(p.questions.filter((q) => !later.has(q.id)), budget);
  const back = ranked(p.questions.filter((q) => later.has(q.id)), Math.max(0, budget - now.ask.length));
  const ask = [...now.ask, ...back.ask];
  const held = p.questions.length - ask.length;
  const settled = Object.keys(state.answers).length;
  const total = settled + p.questions.length;
  $('h-redlines').textContent = ask.length ? 'Redlines: questions to settle' : 'No redlines left';
  $('redlines-count').innerHTML = total ? `<span>${settled} settled, ${p.questions.length} to go</span><span class="meter" aria-hidden="true"><span style="width:${Math.round((settled / total) * 100)}%"></span></span>` : '';
  $('redlines-lede').textContent = 'Everything that would change what gets built is settled. Check the schematic, then sign it.';
  $('redlines-lede').hidden = !!ask.length;
  // The one open beside the list: the one chosen, or after an answer the next one down.
  const before = selQ;
  if (!selQ || !ask.some((q) => q.id === selQ)) {
    const was = before ? lastAsk.indexOf(before) : -1;
    selQ = ask[Math.max(0, Math.min(was, ask.length - 1))]?.id ?? null;
  }
  lastAsk = ask.map((q) => q.id);
  // Questions of one kind asked of many items are one row, with how many: the list stays a glance, not a wall.
  const fam = new Map<string, Question[]>();
  for (const q of ask) fam.set(familyOf(q), [...(fam.get(familyOf(q)) ?? []), q]);
  const selFam = selQ ? familyOf({ id: selQ }) : '';
  $('qlist').innerHTML =
    [...fam.values()]
      .map((qs, i) => {
        const q = qs[0]!;
        const t = shortQ(q);
        const k = qs.findIndex((x) => x.id === selQ);
        const many = qs.length > 1 ? `${qs.length} like this; ` : '';
        return `<li><button type="button" class="qrow" data-qsel="${esc(k >= 0 ? selQ! : q.id)}" aria-current="${familyOf(q) === selFam}"><span class="qn" aria-hidden="true">${i + 1}</span><span class="qt">${esc(t.title)}</span><span class="qc">${esc(many + kindOf(q))}</span></button></li>`;
      })
      .join('') +
    (held ? `<li class="held">${held} smaller can wait. <button class="btn quiet" type="button" id="show-all">Show all</button></li>` : '') +
    (state.showAll && p.questions.length > 5 ? '<li class="held"><button class="btn quiet" type="button" id="show-fewer">Show the most important five</button></li>' : '');
  // In the studio nothing is pre-chosen: a recommended option is marked, and one tap takes it.
  form.innerHTML = ask
    .map((q) => {
      const rec = q.answer && 'recommended' in q.answer ? q.answer.recommended : undefined;
      const unsure = rec
        ? `<button class="btn quiet unsure" type="button" data-unsure="${esc(q.id)}" data-pick="${esc(rec)}">Not sure yet: use the recommended answer</button>`
        : later.has(q.id) || ask.length < 2
          ? ''
          : `<button class="btn quiet unsure" type="button" data-skip="${esc(q.id)}">Skip for now</button>`;
      const multi = q.answer?.kind === 'multi';
      const confirm = multi ? `<div class="confirm-row"><button class="btn primary" type="button" data-confirm="${esc(q.id)}">Confirm what you ticked</button>${unsure}</div>` : unsure;
      const t = shortQ(q);
      const sibs = fam.get(familyOf(q))!;
      const n = [...fam.keys()].indexOf(familyOf(q)) + 1;
      const pos = sibs.length > 1 ? `${n}.${sibs.indexOf(q) + 1}` : n;
      const html = field({ ...q, text: t.title }, pos)
        .replace(/ checked>/g, '>')
        .replace(/(<legend[^>]*>[\s\S]*?)<\/legend>/, `$1${t.src ? `<span class="qsrc">${esc(t.src)}</span>` : ''}</legend>${t.about ? `<p class="about">${esc(t.about)}</p>` : ''}`)
        .replace(/<\/fieldset>(?![\s\S]*<\/fieldset>)/, `${confirm}</fieldset>`);
      return `<div class="qcard" data-qid="${esc(q.id)}"${q.id === selQ ? '' : ' hidden'}>${html}</div>`;
    })
    .join('');
  for (const fs of form.querySelectorAll<HTMLFieldSetElement>('.qcard > fieldset')) {
    const q = ask.find((x) => x.id === fs.closest<HTMLElement>('.qcard')!.dataset['qid']);
    if (q) recommend(fs, q);
    chunk(fs);
  }
  syncBranches();
  renderAnswers();
  if (fromAnswer && !ask.length) {
    say('redlines-status', 'All settled. Check the schematic, then sign it.');
    goSign = DEPT === 'intent';
    return;
  }
  if (fromAnswer) {
    say('redlines-status', `Settled. ${p.questions.length} to go.`);
    focusQ();
  }
}
let lastAsk: string[] = [];
/** The question as asked, without its number or whose reading it came from. */
const askedText = (fs: Element | null): string => {
  const l = fs?.querySelector('legend')?.cloneNode(true) as HTMLElement | undefined;
  l?.querySelectorAll('.n, .qsrc').forEach((x) => x.remove());
  return l?.textContent?.trim() ?? '';
};

/** Long lists of options come five at a time, with all or none of the five in one tap where several can be right. */
function chunk(fs: HTMLFieldSetElement) {
  const opts = [...fs.querySelectorAll<HTMLElement>(':scope > .opt:not(.other)')];
  const id = fs.closest<HTMLElement>('.qcard')?.dataset['qid'] ?? '';
  const multi = !!fs.querySelector(':scope > .opt input[type=checkbox]');
  if (opts.length <= GROUP && !multi) return;
  const groups = Math.ceil(opts.length / GROUP);
  const g = Math.min(groupAt.get(id) ?? 0, groups - 1);
  opts.forEach((o, k) => {
    o.dataset['g'] = String(Math.floor(k / GROUP));
    o.hidden = Math.floor(k / GROUP) !== g;
  });
  const from = g * GROUP + 1;
  const to = Math.min(opts.length, from + GROUP - 1);
  const bar = document.createElement('div');
  bar.className = 'gbar';
  bar.innerHTML = `<span class="gpos">${groups > 1 ? `${from} to ${to} of ${opts.length}` : `${opts.length} from the reading`}</span>${multi ? '<button class="btn quiet" type="button" data-gall="1">All of these</button><button class="btn quiet" type="button" data-gall="0">None of these</button>' : ''}${groups > 1 ? `<button class="btn" type="button" data-gmove="-1"${g === 0 ? ' disabled' : ''}>Previous five</button><button class="btn" type="button" data-gmove="1"${g === groups - 1 ? ' disabled' : ''}>Next five</button>` : ''}`;
  opts[0]?.before(bar);
  tally(fs);
}

/**
 * What the studio would answer, shown as a recommendation with why and whose reading said it. A pick-any question
 * comes with the reading's items ticked, to untick what it got wrong; nothing is the person's answer until confirmed.
 */
function recommend(fs: HTMLFieldSetElement, q: Question) {
  const sg = q.suggest;
  if (!sg) return;
  const a = q.answer;
  const multi = a?.kind === 'multi';
  // Which reading said an option is shown only where more than one reading spoke: the split is the point.
  const families = new Set(Object.values(sg.from ?? {}).flat()).size;
  const valueOf = (i: HTMLInputElement) => (i.value === '__yes__' && a?.kind === 'confirm' ? a.proposal : i.value);
  for (const opt of fs.querySelectorAll<HTMLElement>(':scope > .opt:not(.other)')) {
    const input = opt.querySelector<HTMLInputElement>('input');
    const label = opt.querySelector('label');
    if (!input || !label) continue;
    const v = valueOf(input);
    const fam = sg.from?.[v];
    if (fam?.length && a?.kind !== 'confirm' && families > 1) label.insertAdjacentHTML('beforeend', ` <span class="fam">${esc(fam.join(' and '))}</span>`);
    if (sg.picks.includes(v)) {
      opt.classList.add('recd');
      if (multi) input.checked = true;
      else if (!label.querySelector('.rec')) label.insertAdjacentHTML('beforeend', ' <span class="rec">recommended</span>');
    }
  }
  const like = familyOf(q) === q.id ? 0 : lastAsk.filter((id) => id !== q.id && familyOf({ id }) === familyOf(q)).length;
  const take = !multi && sg.picks.length ? ` <button class="btn quiet" type="button" data-take="${esc(sg.picks[0]!)}">Take it</button>${like ? `<button class="btn quiet" type="button" data-take-all="${esc(familyOf(q))}">Take it for all ${like + 1} like this</button>` : ''}` : '';
  const hint = fs.querySelector(':scope > .hint');
  (hint ?? fs.querySelector('legend'))?.insertAdjacentHTML('afterend', `<p class="sugg${sg.picks.length ? '' : ' split'}"><strong>${sg.picks.length ? 'Recommended.' : 'No recommendation.'}</strong> ${esc(sg.why)}.${take}</p>`);
}

/** A pick-any question waits for Confirm, so every right item can be ticked in one pass. */
function tally(fs: Element) {
  const b = fs.querySelector<HTMLButtonElement>('[data-confirm]');
  if (!b) return;
  const n = fs.querySelectorAll(':scope > .opt input[type=checkbox]:checked:not([value=__other__])').length;
  const other = !!fs.querySelector<HTMLInputElement>(':scope > .opt .other-text')?.value.trim() && !!fs.querySelector<HTMLInputElement>(':scope > .opt input[value=__other__]:checked');
  b.textContent = n || other ? `Confirm ${n} ticked${other ? ' and your own' : ''}` : 'Confirm: none of these is right';
}

function selectQ(id: string, focus = true) {
  selQ = id;
  for (const c of $('redlines').querySelectorAll<HTMLElement>('.qcard')) c.hidden = c.dataset['qid'] !== id;
  for (const r of $('qlist').querySelectorAll<HTMLElement>('.qrow')) r.setAttribute('aria-current', String(r.dataset['qsel'] === id));
  if (focus) focusQ();
}
function focusQ() {
  const card = $('redlines').querySelector<HTMLElement>(`.qcard:not([hidden])`);
  const first = card?.querySelector<HTMLElement>('fieldset:not(.nested) .opt:not([hidden]) input, fieldset:not(.nested) textarea');
  first?.focus({ preventScroll: true });
  if (card && card.getBoundingClientRect().top < 0) card.scrollIntoView?.({ block: 'start' });
}
function moveQ(by: number) {
  const i = lastAsk.indexOf(selQ ?? '');
  const to = lastAsk[(i + by + lastAsk.length) % lastAsk.length];
  if (to) selectQ(to);
}

function renderAnswers() {
  const ids = Object.keys(state.answers);
  const box = $('answers');
  box.hidden = !ids.length;
  if (!ids.length) return;
  const show = (g: Given) => [g.pick, ...(g.picks ?? []), g.yes ? 'Yes' : undefined, g.other].filter(Boolean);
  box.innerHTML = `<h3>Settled (${ids.length})</h3><ul>${ids
    .map((id) => {
      const v = show(state.answers[id]!);
      const said = v.length > 1 ? `${v.length} ticked` : (v[0] ?? '');
      return `<li><span class="q" title="${esc(`${state.asked[id] ?? id}: ${v.join('; ')}`)}">${esc((state.asked[id] ?? id).replace(/\s*Pick any it got right.*$/, '').replace(/\s*\([^()]*reading[^()]*\)\.?$/, ''))} <strong>${esc(said)}</strong>${state.unsure[id] ? ' <span class="state assumed">not sure yet</span>' : ''}</span><button class="btn quiet" type="button" data-undo="${esc(id)}">Change</button></li>`;
    })
    .join('')}</ul>`;
}

function syncBranches() {
  const form = $('redlines');
  form.querySelectorAll<HTMLElement>('.follow[data-when]').forEach((f) => {
    const on = document.getElementById(f.dataset['when'] ?? '') as HTMLInputElement | null;
    f.hidden = !on?.checked;
  });
  form.querySelectorAll<HTMLElement>('.follow[data-when-any]').forEach((f) => {
    const fs = form.querySelector(`fieldset[data-q="${f.dataset['whenAny']}"]`);
    f.hidden = !fs?.querySelector(':scope > .opt input:checked');
  });
}

/** The answer one fieldset holds now: picks, a yes, or the person's own words. */
function gather(fs: Element): { id: string; given: Given | null } | null {
  const named = fs.querySelector<HTMLInputElement | HTMLTextAreaElement>(':scope > .opt [name], :scope > textarea');
  if (!named) return null;
  const given: { pick?: string; picks?: string[]; yes?: boolean; other?: string } = {};
  const picks: string[] = [];
  fs.querySelectorAll<HTMLInputElement>(':scope > .opt input[type=radio]:checked, :scope > .opt input[type=checkbox]:checked').forEach((i) => {
    if (i.value === '__yes__') given.yes = true;
    else if (i.value === '__other__') {
      const t = fs.querySelector<HTMLInputElement>(':scope > .opt .other-text')?.value.trim();
      if (t) given.other = t;
    } else picks.push(i.value);
  });
  const area = fs.querySelector<HTMLTextAreaElement>(':scope > textarea');
  if (area?.value.trim()) given.other = area.value.trim();
  if (picks.length) {
    if (fs.querySelector(':scope > .opt input[type=checkbox]')) given.picks = picks;
    else given.pick = picks[0]!;
  }
  return { id: named.name, given: Object.keys(given).length ? given : null };
}

// ---------------------------------------------------------------- the schematic

const HEAD: Record<Slot, string> = {
  problem: 'The problem',
  why: 'Why it matters',
  outcome: 'When it works',
  people: 'Who it is for, and who else it reaches',
  constraints: 'What it must do, and must never do',
  measures: 'How everyone will know it worked',
  nonGoals: 'Left out on purpose',
  prerequisites: 'What it will also need',
  implications: 'What else this affects',
  assumptions: 'Taken as given',
};

function source(s: Ballooned): string {
  switch (s.supplied.kind) {
    case 'person':
      return s.supplied.origin ? `your words, line ${s.supplied.origin.line}` : 'your answer';
    case 'parse':
      return `both readings (${s.supplied.families.join(' and ')})`;
    case 'lexicon':
      return `from your word "${s.words ?? s.supplied.term}"`;
    case 'derived':
      return `follows from "${s.words ?? ''}"`;
    case 'part':
      return `the ${s.supplied.part} part`;
  }
}

function stmt(s: Ballooned, fresh: boolean): string {
  const state = s.state === 'confirmed' ? 'yours' : s.state === 'assumed' ? 'a reading: change it if wrong' : s.state === 'default' ? 'a default' : 'open';
  const tol = s.tolerance && s.tolerance !== 'exactly as stated' ? `, held to ${esc(s.tolerance)}` : '';
  const quote = s.words && s.words !== s.text && s.supplied.kind !== 'person' ? ` <span class="words-q">You said "${esc(s.words)}".</span>` : '';
  return `<div class="stmt${fresh ? ' stamp' : ''}" id="b${s.balloon}"><span class="balloon" aria-label="Balloon ${s.balloon}">${s.balloon}</span><div>${esc(s.text)}${tol}${s.mark ? `<span class="mark ${s.mark}">${s.mark}</span>` : ''}<span class="src"><span class="state ${s.state}">${state}</span> · ${esc(source(s))}.${quote} <button class="btn link" type="button" data-not-quite="${s.balloon}" aria-label="Not quite: correct balloon ${s.balloon}">Not quite?</button></span></div></div>`;
}

function renderSheet(p: Prepared) {
  const now = new Set(p.statements.map((s) => s.balloon));
  const fresh = new Set([...now].filter((b) => !lastBalloons.has(b)));
  const first = lastBalloons.size === 0;
  lastBalloons = now;
  const sheet = $('sheet');
  const zones = `<div class="zones top" aria-hidden="true">${[8, 7, 6, 5, 4, 3, 2, 1].map((n) => `<span>${n}</span>`).join('')}</div><div class="zones side" aria-hidden="true">${['D', 'C', 'B', 'A'].map((n) => `<span>${n}</span>`).join('')}</div>`;
  const revs = state.releases.length
    ? state.releases
        .map((r) => `<tr><td>${r.revision}</td><td>${esc(r.reason ?? 'First release')}</td><td>${r.ready ? 'released' : 'draft'}</td></tr>`)
        .join('')
    : '<tr><td colspan="3">Not released yet</td></tr>';
  const head = `<div class="sheet-head"><div><h2 id="sheet-title"><span class="proc" data-step="4">4</span>${esc(productTitle(p))}</h2>${p.model.end ? `<p class="end"><strong>To what end:</strong> ${esc(p.model.end)}</p>` : ''}</div><div class="revblock"><table><thead><tr><th>Rev</th><th>Why</th><th>Status</th></tr></thead><tbody>${revs}</tbody></table></div></div>`;
  if (!state.words.trim()) {
    sheet.innerHTML = `${zones}${head}<p class="empty">The schematic fills in here as you write: every statement numbered, with where it came from. Start with a few rough lines, or try an example.</p>${titleBlock(p)}`;
    return;
  }
  const feel = p.statements.filter((s) => s.supplied.kind === 'lexicon' && s.slot === 'constraints');
  const sections: string[] = [];
  const order: Slot[] = ['problem', 'why', 'outcome', 'people', 'constraints', 'measures', 'nonGoals', 'prerequisites', 'implications', 'assumptions'];
  for (const slot of order) {
    const items = p.statements.filter((s) => s.slot === slot && !(s.supplied.kind === 'lexicon' && s.slot === 'constraints'));
    if (items.length) sections.push(`<section><h3>${HEAD[slot]}</h3>${items.map((s) => stmt(s, !first && fresh.has(s.balloon))).join('')}</section>`);
    if (slot === 'people' && feel.length) sections.push(`<section><h3>How it should feel</h3>${feel.map((s) => stmt(s, !first && fresh.has(s.balloon))).join('')}</section>`);
  }
  const notes = p.model.notes.length ? `<section class="notes"><h3>Engineering notes: how, for now</h3><ul>${p.model.notes.map((n) => `<li>${esc(n.text)} <span class="src">${n.stance === 'ideal' ? 'the ideal' : 'the practical choice now'}${n.reason ? '' : '; no reason given'}</span></li>`).join('')}</ul></section>` : '';
  const variants = p.model.variants.length ? `<section class="variants"><h3>Variants</h3><ul>${p.model.variants.map((v) => `<li><strong>${esc(v.id)}</strong>: ${esc(v.text)}. <span class="src">${v.effectivity ? `Applies to ${esc(v.effectivity)}` : 'Where it applies: not stated'}</span></li>`).join('')}</ul></section>` : '';
  const changed = Object.entries(p.title).filter(([, e]) => e.from !== 'default');
  const defaults = changed.length ? `<section><h3>Defaults for everything above</h3><ul>${changed.map(([k, e]) => `<li><strong>${esc(k)}</strong>: ${esc(e.value)}${e.from.startsWith('"') ? ` <span class="src">because you said ${esc(e.from)}</span>` : ''}</li>`).join('')}</ul></section>` : '';
  const parts = `${sections.join('')}${notes}${variants}${defaults}`;
  const canvas = document.getElementById('canvas');
  const keep = canvas ? { left: canvas.scrollLeft, top: canvas.scrollTop } : null;
  const tabs = `<div class="tabs" role="tablist" aria-label="Views of the schematic">${VIEWS.map((v) => `<button type="button" role="tab" id="tab-${v.key}" aria-controls="view" aria-selected="${state.view === v.key}" tabindex="${state.view === v.key ? 0 : -1}" data-view="${v.key}">${icon(v.ico)}<span>${v.label}</span>${tabCount(p, v.key)}</button>`).join('')}</div>`;
  sheet.innerHTML = `${zones}${head}${tabs}<div class="view v-${state.view}" id="view" role="tabpanel" aria-labelledby="tab-${state.view}">${viewBody(p, parts)}</div>${titleBlock(p)}`;
  const svg = document.querySelector<SVGSVGElement>('#canvas svg');
  if (svg) {
    if (lastViewShown !== state.view) svg.classList.add('enter');
    const natural = Number(svg.getAttribute('width'));
    const room = (document.getElementById('canvas')?.clientWidth ?? natural) - 2;
    const isVert = svg.classList.contains('vertical');
    const z = state.zoom === 0
      ? Math.max(isVert ? 0.65 : 0.72, room / natural)
      : state.zoom;
    svg.style.width = state.zoom === 0 ? '100%' : `${natural * z}px`;
    const label = document.querySelector('[data-zoom="0"]');
    if (label) label.textContent = state.zoom === 0 ? `Fit ${Math.round(z * 100)}%` : `${Math.round(z * 100)}%`;
  }
  lastViewShown = state.view;
  const c2 = document.getElementById('canvas');
  if (c2 && keep) {
    c2.scrollLeft = keep.left;
    c2.scrollTop = keep.top;
  }
  if (drawerFor) openDrawer(drawerFor, false);
}

// ---------------------------------------------------------------- the views

let lastGraph: Graph | null = null;
let lastManifest: Manifest | null = null;
let lastReview: Review | null = null;
let lastViewShown: View | null = null;
const narrow = () => typeof window !== 'undefined' && window.innerWidth < 700;
let wasNarrow = narrow();
let lastFiles: Readonly<Record<string, string>> = {};
let drawerFor: { kind: 'node' | 'entity' | 'line'; id: string } | null = null;

/** Who has shaped this intent, and when: the holder's words, each reading, the answers, the signature, each release. */
function trailOf(p: Prepared): TrailStep[] {
  const holder = state.holder.name || 'The person who holds it';
  const lines = state.words.split('\n').filter((l) => l.trim()).length;
  const fams = state.readings.filter((r) => checkReading(r).ok).map((r) => (r as { family: string }).family);
  const out: TrailStep[] = [{ who: holder, what: `wrote the intent in their own words: ${lines} line${lines === 1 ? '' : 's'}${state.holder.role ? `, as ${state.holder.role}` : ''}` }];
  if (fams.length) out.push({ who: fams.join(' and '), what: `read it independently${fams.some((f) => f.startsWith('sample-')) ? ' (hand-written samples for the example)' : ''}; where they agreed it went on the schematic for confirming, where they differed it became a question` });
  out.push({ who: 'The rules', what: `added ${p.statements.filter((s) => s.supplied.kind === 'derived' || s.supplied.kind === 'lexicon').length} statements from your words, each showing which words it came from` });
  const answered = Object.keys(state.answers).length;
  if (answered) out.push({ who: holder, what: `settled ${answered} question${answered === 1 ? '' : 's'}${Object.keys(state.unsure).length ? `, ${Object.keys(state.unsure).length} on the recommended answer for now` : ''}` });
  const tuned = Object.keys(state.tune).filter((k) => Object.values(state.tune[k] ?? {}).some(Boolean));
  if (tuned.length) out.push({ who: holder, what: `tuned ${tuned.join(' and ')} to how they will really use it` });
  if (state.journeys.accepted.length || state.journeys.own.length) out.push({ who: holder, what: `added ${state.journeys.accepted.length + state.journeys.own.length} journeys to the inspection plan` });
  if (state.signed) out.push({ who: state.signed.by || holder, what: 'signed the schematic as what they mean', when: new Date(state.signed.at).toLocaleString() });
  for (const r of state.releases) out.push({ who: state.signed?.by || holder, what: `released revision ${r.revision}${r.reason ? `: ${r.reason}` : ''}${r.ready ? '' : ' as a draft'}` });
  return out;
}

function tabCount(p: Prepared, v: View): string {
  if (!lastGraph) return '';
  const n = v === 'map' ? lastGraph.nodes.length : v === 'plan' ? lastGraph.nodes.filter((x) => x.lane === 'instruments').length : v === 'preview' ? Object.keys(lastFiles).length : v === 'build' ? (lastManifest?.lines.length ?? 0) : v === 'review' ? 0 : v === 'outcomes' ? p.statements.filter((x) => x.slot === 'outcome').length : v === 'information' ? schemaOf(p).entities.length : v === 'parts' ? p.statements.length : 0;
  return n ? `<span class="tab-n">${n}</span>` : '';
}

function priorFiles(): { files: Readonly<Record<string, string>>; rev: number } | null {
  const last = state.releases.at(-1);
  if (!last) return null;
  const f = packages.get(last.revision) ?? rebuild(last.revision);
  return f ? { files: f, rev: last.revision } : null;
}

function people(p: Prepared): string[] {
  return [...new Set(p.statements.filter((s) => s.slot === 'people').map((s) => s.text.replace(/\s*\(.*\)$/, '')))];
}

function viewBody(p: Prepared, parts: string): string {
  const g = lastGraph!;
  const railBtn = `<button type="button" class="btn quiet rail-collapse-btn" data-rail-toggle aria-pressed="${railCollapsed}" title="${railCollapsed ? 'Show left work panel' : 'Collapse left work panel'}">${railCollapsed ? '▶ Show panel' : '◀ Hide panel'}</button>`;
  const wide = `<button type="button" class="btn quiet wide-toggle" data-wide aria-pressed="${tab === 'sheet'}">${tab === 'sheet' ? `Back to ${TABS.find((x) => x.key === workTab)!.name.toLowerCase()}` : 'Full width'}</button>`;
  const zoom = `${railBtn}${wide}<div class="zoom" role="group" aria-label="Zoom"><button type="button" class="btn quiet" data-zoom="-1" aria-label="Zoom out">−</button><button type="button" class="btn quiet" data-zoom="0" aria-label="Fit to width, or full size">Fit</button><button type="button" class="btn quiet" data-zoom="1" aria-label="Zoom in">+</button></div>`;
  switch (state.view) {
    case 'map': {
      const rawLayout = state.mapLayout ?? 'board';
      const layout = rawLayout === 'compact' ? 'topdown' : rawLayout;
      const vertical = layout !== 'wide';
      const expanded = new Set(state.expanded);
      const layoutTabs = ([
        ['board', 'Board'],
        ['outline', 'Outline'],
        ['table', 'Table'],
        ['topdown', 'Top-down SVG'],
        ['wide', 'Wide SVG'],
      ] as const)
        .map(([k, label]) => `<button type="button" class="btn quiet small" data-map-layout="${k}" aria-pressed="${layout === k}">${label}</button>`)
        .join('');
      const mapBar = `<div class="rel-bar"><div class="rel-tabs" role="group" aria-label="Visualization method">${layoutTabs}</div><div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="btn quiet small" data-export-svg>Export SVG</button><button type="button" class="btn quiet small" data-export-md>Export Spec</button><button type="button" class="btn quiet small" data-export-json>Export JSON</button><button type="button" class="btn quiet small" data-map-fullscreen>Full screen</button></div></div>`;
      const isSvg = layout === 'topdown' || layout === 'wide';
      const controls = isSvg ? zoom : `${railBtn}${wide}`;
      const body = layout === 'board'
        ? intentBoard(g, expanded)
        : layout === 'outline'
          ? intentOutline(g)
          : layout === 'table'
            ? intentTable(g)
            : intentMap(g, { expanded, focus: null, vertical });
      const lede = layout === 'board'
        ? 'All five lanes side by side. Tap any card to inspect where it came from and what checks it.'
        : layout === 'outline'
          ? 'Collapsible tree by lane and section. Tap any item to inspect or expand.'
          : layout === 'table'
            ? 'Structured matrix of every statement, lane, origin, and open question. Tap any row to inspect.'
            : vertical
              ? 'Top-down 3-column schematic. Tap any box to see where it came from and what checks it.'
              : 'Read right to left for how, left to right for why. Select any box to see where it came from and what checks it; hover to trace its lines.';
      const legend = `<ul class="legend" aria-label="Key"><li><span class="lg solid"></span>yours</li><li><span class="lg dashed"></span>read from your words</li><li><span class="lg dotted"></span>a default</li><li><svg width="26" height="14" aria-hidden="true"><path class="cloud" d="M2 12a4 4 0 0 1 4-8a5 5 0 0 1 9 0a4 4 0 0 1 9 4"/></svg>open question</li><li><span class="mini-balloon">7</span>balloon</li>${['gauge', 'forbidden', 'ratchet', 'scenario', 'control'].map((k) => `<li>${icon(k)}${k === 'gauge' ? 'journey' : k === 'forbidden' ? 'never' : k}</li>`).join('')}</ul>`;
      return `<div class="view-bar"><p class="view-lede">${lede}</p>${controls}</div>${mapBar}${legend}<div class="canvas" id="canvas" tabindex="-1" style="--z:${state.zoom}">${body}</div><dialog class="rel-modal" id="map-modal" aria-label="Intent map full screen"><div class="rel-modal-head"><strong>Intent map</strong><button type="button" class="btn quiet small" data-map-close>Close</button></div><div id="map-modal-body"></div></dialog>`;
    }
    case 'structure': {
      const valid = state.readings.filter((r) => checkReading(r).ok) as { family: string }[];
      const es = entities(g, {
        sources: p.model.sources.length,
        readings: valid.length,
        families: valid.map((r) => r.family),
        revisions: state.releases.length,
        files: Object.keys(lastFiles).length,
        defaults: Object.keys(p.title).length,
        notes: p.model.notes.length,
        variants: p.model.variants.length,
        questions: p.questions.length,
        suggested: suggestJourneys(p).filter((x) => !state.journeys.accepted.includes(x.id)).length,
      });
      return `<div class="view-bar"><p class="view-lede">The parts of this intent, how many of each, and how they relate. One statement, many journeys; each part opens its list.</p>${zoom}</div>${relationshipView(es, state.relView ?? 'diagram', null)}<dialog class="rel-modal" id="rel-modal" aria-label="Relationship view full screen"><div class="rel-modal-head"><strong>Relationships</strong><button type="button" class="btn quiet small" data-rel-close>Close</button></div><div id="rel-modal-body"></div></dialog>`;
    }
    case 'plan':
      return inspectionPlan(g, suggestJourneys(p), new Set(state.journeys.accepted), state.planFilter, people(p));
    case 'review':
      return reviewView(lastReview!, state.holder, state.tune, trailOf(p), state.product);
    case 'compliance':
      return complianceView(p, schemaOf(p));
    case 'operations':
      return operationsView(p);
    case 'information':
      return informationView(schemaOf(p), state.record ?? null, state.provided ? `<p class="provided-bar">Kept as provided: <code>${esc(state.provided.path)}</code> <button type="button" class="btn quiet" data-provided-remove>Remove it</button></p>` : `<p class="provided-bar"><label class="btn quiet" for="file">Bring in a Prisma schema your team already has</label></p>`, (state.releases.at(-1)?.datum as { information?: import('../schema.ts').Schema } | undefined)?.information ?? null, (state.releases.at(-1)?.revision ?? 0) + 1);
    case 'outcomes':
      return outcomesView(framework(p, lastManifest!), p.questions);
    case 'build':
      return (() => { const sc = scopeOf(p, schemaOf(p)); return specSheet(lastManifest!, settle(state.options), sc.suggested.map((x) => x.id), sc.inScope.filter((x) => x.why.startsWith('Named')).map((x) => x.id)); })() + buildView(lastManifest!, state.buildFilter, p.model.title && p.model.title !== state.path ? p.model.title : 'this intent', `${wide}<div class="zoom" role="group" aria-label="Zoom"><button type="button" class="btn quiet" data-zoom="-1" aria-label="Zoom out">−</button><button type="button" class="btn quiet" data-zoom="0" aria-label="Fit to width, or full size">Fit</button><button type="button" class="btn quiet" data-zoom="1" aria-label="Zoom in">+</button></div>`);
    case 'preview': {
      const prior = priorFiles();
      const open = lastFiles[state.previewFile] !== undefined ? state.previewFile : 'schematic.md';
      return `<div class="view-bar"><p class="view-lede">Every file the release will carry, exactly as the factory will read it. ${prior ? `Changes since revision ${prior.rev} are marked.` : 'Nothing is issued until you release it.'}</p>${wide}</div>${releasePreview(lastFiles, prior?.files ?? null, open, prior?.rev ?? null)}`;
    }
    default:
      return parts;
  }
}

/** Trace one box's lines without redrawing: everything not touching it fades. */
function highlight(id: string | null) {
  const svg = document.querySelector<SVGElement>('#canvas svg');
  if (!svg) return;
  svg.classList.toggle('tracing', !!id);
  const near = new Set<string>(id ? [id] : []);
  svg.querySelectorAll<SVGElement>('[data-a]').forEach((e) => {
    const on = !!id && (e.dataset['a'] === id || e.dataset['b'] === id);
    e.classList.toggle('on', on);
    if (on) {
      near.add(e.dataset['a']!);
      near.add(e.dataset['b']!);
    }
  });
  svg.querySelectorAll<SVGElement>('[data-node], [data-entity]').forEach((e) => e.classList.toggle('near', near.has(e.dataset['node'] ?? e.dataset['entity'] ?? '')));
}

function openDrawer(what: { kind: 'node' | 'entity' | 'line'; id: string }, focus = true) {
  if (!lastGraph || !prepared) return;
  const d = $('drawer');
  let title = '';
  let html = '';
  if (what.kind === 'line') {
    const r = lastManifest && lineDetail(lastManifest, Number(what.id));
    if (!r) {
      closeDrawer();
      return;
    }
    ({ title, html } = r);
  } else if (what.kind === 'node') {
    const r = detail(lastGraph, what.id, lastFiles);
    if (!r) {
      closeDrawer();
      return;
    }
    ({ title, html } = r);
  } else {
    const r = entityList(what.id);
    title = r.title;
    html = r.html;
  }
  drawerFor = what;
  $('dr-title').textContent = title;
  $('dr-body').innerHTML = html;
  d.hidden = false;
  document.body.classList.add('drawer-open');
  if (focus) $('dr-close').focus();
}

const GLOSSARY: readonly [string, string, string][] = [
  ['Intent', 'What you mean the software to do, and why, in your own words, before anyone decides how.', 'The design intent behind a part.'],
  ['The schematic', 'Your intent organised, like a spec but laid out to be read at a glance: the end in mind, the problem, the people, the outcomes, the measures and the rules, each numbered.', 'An engineering drawing or schematic: the controlled definition everything is made and inspected to.'],
  ['Datum', 'The fixed reference everything is measured from. Here it is your intent: every check is taken against it.', 'A datum feature on an engineering drawing.'],
  ['Balloon', 'The number on each statement. It stays with the statement through every revision, so a test, a part or a change can point at it.', 'Balloon numbers on an engineering drawing, used by the inspection report.'],
  ['Redline', 'A question only you can settle: where readings disagree, a rule has a missing case, or a measure has no tolerance.', 'A checker’s red mark on a print.'],
  ['Revision cloud', 'The red outline around anything with an open question.', 'The cloud drawn round a changed or questioned area.'],
  ['Tolerance', 'How close is close enough for a measure. It becomes the starting floor the factory must hold.', 'The allowed variation on a dimension.'],
  ['Gauge, or journey', 'A person’s goal walked as they would walk it, inside a budget of steps and time, with what must never happen.', 'A go/no-go gauge.'],
  ['Ratchet', 'A measure that may only get better: once held, the floor never drops without a person signing for it.', 'A ratchet that turns one way only.'],
  ['Control plan', 'Every critical or significant statement, and the controls it needs before it ships.', 'The control plan for special characteristics.'],
  ['Build manifest', 'The bill of materials the factory starts from: each part from the library, extended, catalogued to make, or made new.', 'A bill of materials with make-or-buy codes.'],
  ['Release', 'The signed schematic issued as the product spec, with a revision number and a reason, that manufacturing engineering builds from.', 'Release of a drawing under document control.'],
];

function openGlossary() {
  drawerFor = null;
  $('dr-title').textContent = 'The words we use';
  $('dr-body').innerHTML = `<p class="muted">The studio borrows the vocabulary of engineering drawings and schematics, because it has kept made things matching their intent for a century. Each term, in plain words, and the drafting term it comes from.</p><dl class="gloss">${GLOSSARY.map(([t, d, m]) => `<dt>${esc(t)}</dt><dd>${esc(d)}<br><span class="mfg">From: ${esc(m)}</span></dd>`).join('')}</dl>`;
  $('drawer').hidden = false;
  document.body.classList.add('drawer-open');
  $('dr-close').focus();
}

function closeDrawerQuiet() {
  drawerFor = null;
  $('drawer').hidden = true;
  document.body.classList.remove('drawer-open');
}

function closeDrawer() {
  const was = drawerFor;
  drawerFor = null;
  $('drawer').hidden = true;
  document.body.classList.remove('drawer-open');
  if (was) document.querySelector<HTMLElement>(`[data-node="${cssEsc(was.kind === 'line' ? `line:${was.id}` : was.id)}"], [data-entity="${cssEsc(was.id)}"]`)?.focus();
}

function entityList(id: string): { title: string; html: string } {
  const g = lastGraph!;
  const p = prepared!;
  const list = (items: { id?: string; label: string; balloon?: number; file?: string }[]) =>
    items.length
      ? `<ul class="rel-list">${items.map((i) => `<li>${i.id ? `<button type="button" class="link-row" data-node="${esc(i.id)}">${i.balloon ? `<span class="mini-balloon">${i.balloon}</span>` : ''}${esc(i.label)}</button>` : i.file ? `<button type="button" class="chip file" data-file="${esc(i.file)}">${esc(i.label)}</button>` : esc(i.label)}</li>`).join('')}</ul>`
      : '<p class="note">None yet.</p>';
  const nodes = (k: string) => g.nodes.filter((n) => n.kind === k).map((n) => ({ id: n.id, label: n.label, ...(n.balloon ? { balloon: n.balloon } : {}) }));
  switch (id) {
    case 'statement': {
      const by = new Map<string, Ballooned[]>();
      for (const s of p.statements) by.set(HEAD[s.slot], [...(by.get(HEAD[s.slot]) ?? []), s]);
      return { title: `Statements (${p.statements.length})`, html: [...by.entries()].map(([h, ss]) => `<h4>${esc(h)} (${ss.length})</h4>${list(ss.map((s) => ({ id: `b${s.balloon}`, label: s.text, balloon: s.balloon })))}`).join('') };
    }
    case 'question':
      return { title: `Open questions (${p.questions.length})`, html: p.questions.length ? `<ul class="open-list">${p.questions.map((q) => `<li>${esc(q.text)} <button type="button" class="btn quiet" data-answer="${esc(q.id)}">Answer it</button></li>`).join('')}</ul>` : '<p class="note">None open.</p>' };
    case 'source':
      return { title: 'Sources', html: list(p.model.sources.map((x) => ({ label: `${x.path} (${x.form}), sha-256 ${x.sha256.slice(0, 12)}` }))) };
    case 'reading':
      return { title: 'Readings', html: list(state.readings.map((r) => ({ label: checkReading(r).ok ? `${(r as { family: string }).family}: usable` : 'not usable' }))) + '<p class="note">Add readings in the Readings panel.</p>' };
    case 'default':
      return { title: 'Title block defaults', html: list(Object.entries(p.title).map(([k, e]) => ({ label: `${k}: ${e.value}${e.from !== 'default' ? ` (because you said ${e.from})` : ''}` }))) };
    case 'note':
      return { title: 'Engineering notes and variants', html: list([...p.model.notes.map((n) => ({ label: n.text })), ...p.model.variants.map((v) => ({ label: `${v.id}: ${v.text}` }))]) };
    case 'revision':
      return { title: 'Revisions', html: list(state.releases.map((r) => ({ label: `Revision ${r.revision}, ${r.ready ? 'released' : 'draft'}: ${r.reason ?? 'first release'}` }))) };
    case 'file':
      return { title: `Package files (${Object.keys(lastFiles).length})`, html: list(Object.keys(lastFiles).sort().map((f) => ({ label: f, file: f }))) };
    case 'end':
      return { title: 'The end in mind', html: list(nodes('end')) };
    case 'intent':
      return { title: p.model.title || 'This intent', html: `<p>${p.statements.length} statements, ${g.nodes.filter((n) => n.lane === 'instruments').length} checks, ${p.questions.length} open questions.</p>` };
    default:
      return { title: { gauge: 'Journey gauges', forbidden: 'Forbidden outcomes', ratchet: 'Ratchets', scenario: 'Scenario tests', control: 'Controls' }[id] ?? id, html: list(nodes(id)) };
  }
}

function setView(v: View, focusTab = true) {
  if (homeOf(v) !== DEPT) {
    state.view = v;
    scheduleSave();
    location.href = homeOf(v) === 'engineering' ? '/engineering' : '/intent';
    return;
  }
  state.view = v;
  scheduleSave();
  render();
  if (focusTab) document.getElementById(`tab-${v}`)?.focus();
}

function titleBlock(p: Prepared): string {
  const last = state.releases.at(-1);
  const s = STAGES.find((x) => x.key === stage(p))!;
  return `<div class="titleblock" aria-label="Title block"><div class="wide"><span class="k">Title</span>${esc(productTitle(p))}</div><div><span class="k">Next revision</span>${(last?.revision ?? 0) + 1}</div><div><span class="k">Status</span>${esc(s.label)}</div><div><span class="k">Balloons</span>${p.statements.length}</div><div><span class="k">Open redlines</span>${state.words.trim() ? p.questions.length : 0}</div><div class="wide"><span class="k">Signed</span>${isSigned(p) ? `by you, ${esc(new Date(state.signed!.at).toLocaleString())}` : 'not yet'}</div><div class="wide"><span class="k">Last package</span><span class="hash">${last ? esc(last.package.slice(0, 16)) : 'none yet'}</span></div></div>`;
}

/**
 * Correcting the schematic goes back to the datum: the person's own words. A statement from a line of theirs
 * opens that line; one read or derived from a word opens where the word is; anything else gets a new line.
 */
function notQuite(balloon: number) {
  const s = prepared!.statements.find((x) => x.balloon === balloon);
  if (!s) return;
  const w = $('words') as HTMLTextAreaElement;
  const lines = w.value.split('\n');
  let line = s.supplied.kind === 'person' && s.supplied.origin ? s.supplied.origin.line - 1 : -1;
  if (line < 0 && s.words) line = lines.findIndex((l) => l.toLowerCase().includes(s.words!.toLowerCase()));
  const why =
    s.supplied.kind === 'derived'
      ? `Balloon ${balloon} follows by rule from your words, so change the words it follows from, or add a line that says otherwise.`
      : s.supplied.kind === 'parse'
        ? `Both readings took this from your words. Add a line that says what you mean instead.`
        : `Edit your words: the schematic follows them.`;
  if (line >= 0) {
    const start = lines.slice(0, line).join('\n').length + (line ? 1 : 0);
    w.focus();
    w.setSelectionRange(start, start + lines[line]!.length);
  } else {
    w.value = `${w.value.replace(/\s*$/, '')}\n- `;
    w.focus();
    w.setSelectionRange(w.value.length, w.value.length);
  }
  say('words-status', `${why} The schematic updates as you type.`);
}

// ---------------------------------------------------------------- release

let downloads: { save(r: { filename: string; data: Blob | string }): Promise<{ status: string }> } | null = null;

function renderRelease(p: Prepared) {
  const panel = $('release');
  if (!state.words.trim()) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const last = state.releases.at(-1);
  const draft = currentRelease(p, 'check');
  const problems = [...new Set([...p.unread, ...draft.problems.filter((x) => !/must say why/.test(x)), ...(p.questions.length ? [`${p.questions.length} redline${p.questions.length === 1 ? '' : 's'} to clear`] : [])])];
  const ready = problems.length === 0;
  const next = (last?.revision ?? 0) + 1;
  const eng = DEPT === 'engineering';
  panel.innerHTML = `<h2 id="h-release"><span class="proc" data-step="5">${eng ? 6 : 5}</span>${eng ? 'Release the package' : 'Sign it'}</h2>
<p class="lede">${eng ? 'The release hands the product spec to manufacturing engineering: the schematic, the specification, the gauges in the factory’s own format, the control plan, working ranges and starting ratchets, pending tests, and the knowledge bundle. Manufacturing engineering builds the build package from it.' : 'Your signature says the schematic means what you mean. Product engineering then specifies it in full and releases the product spec.'}</p>
${(() => {
  const keys = Object.keys(state.unsure);
  if (!keys.length) return '';
  const items = keys.map((id) => {
    const a = state.answers[id];
    const said = a ? ([a.pick, ...(a.picks ?? []), a.yes ? 'Yes' : undefined, a.other].filter(Boolean).join(', ') || 'recommended') : 'recommended';
    const q = (state.asked[id] ?? id).replace(/\s*Pick any it got right.*$/, '');
    return `<li><span>${esc(q)} <strong>${esc(said)}</strong> <span class="state assumed">assumption</span></span><span class="a-acts"><button type="button" class="btn quiet small" data-confirm-assumption="${esc(id)}">Confirm</button><button type="button" class="btn quiet small" data-reject-assumption="${esc(id)}">Reject</button></span></li>`;
  }).join('');
  return `<section class="assumptions-review"><h3>Assumptions to confirm (${keys.length})</h3><p class="note">Answers taken on a suggestion are marked as assumptions until you confirm or reject them.</p><ul class="assumptions">${items}</ul></section>`;
})()}
${ready ? '<p class="ok"><strong>Ready to release.</strong> Nothing that changes what gets built is open.</p>' : `<p class="todo"><strong>Not ready yet.</strong> You can still issue a draft revision to share or keep.</p><ol>${problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>`}
${lastReview ? `<div class="bom-mini"><p><strong>Review: ${lastReview.overall} overall.</strong> ${lastReview.panel.map((x) => `${esc(x.name)} ${x.grade}`).join(', ')}; ${lastReview.people.map((x) => `${esc(x.name)} ${x.grade}`).join(', ')}.</p><button class="btn" type="button" data-view="review">Open the review</button></div>` : ''}
${(() => {
  const r = informationRollup(schemaOf(p));
  return `<div class="bom-mini"><p><strong>It keeps ${r.records} records</strong> with ${r.fields} fields, ${r.yours} in your words, held by ${r.rules} integrity rules. They are signed with the schematic.${r.unread ? ` <strong class="red">${r.unread} sentence${r.unread === 1 ? '' : 's'} not read.</strong>` : ''}</p><button class="btn" type="button" data-view="information">Open the data sheets</button></div>`;
})()}
${lastManifest ? `<div class="bom-mini"><p><strong>The factory will start from ${lastManifest.lines.length} parts:</strong> ${lastManifest.counts.stock + lastManifest.counts.modify} from the library, ${lastManifest.counts['make: catalogued']} catalogued parts to make, ${lastManifest.counts['make: new']} new for this intent.${lastManifest.gaps.length ? ` <strong class="red">${lastManifest.gaps.length} balloon${lastManifest.gaps.length === 1 ? '' : 's'} nothing builds.</strong>` : ''}</p><button class="btn" type="button" data-view="build">Preview the build</button></div>` : ''}
${!eng && ready ? `<div class="sign"><label class="opt"><input type="checkbox" id="sign"${isSigned(p) ? ' checked' : ''}> <span><strong>I have checked the schematic and the build manifest. It says what I mean.</strong> Your signature holds for this exact schematic; change a word and it needs signing again.</span></label></div>` : ''}
${!eng && isSigned(p) ? `<p class="ok"><strong>Signed.</strong> <a href="/engineering">Engineering</a> specifies it and releases the package.</p>` : ''}
${eng ? `<p class="${isSigned(p) ? 'ok' : 'todo'}">${isSigned(p) ? `<strong>Signed</strong>${state.signed?.by ? ` by ${esc(state.signed.by)}` : ''}, ${esc(new Date(state.signed!.at).toLocaleString())}.` : '<strong>Not signed.</strong> The person who holds the intent signs it in the <a href="/intent">intent studio</a>; until then only a draft can be issued.'}</p>` : ''}
${eng && last ? `<label for="reason"><strong>Why this revision?</strong> Required after the first.</label><input type="text" id="reason" autocomplete="off" placeholder="For example: staff confirmed as college counseling">` : ''}
${eng ? `<div class="row"><button class="btn primary" type="button" id="issue"${ready && !isSigned(p) ? ' aria-describedby="sign-first"' : ''}>${ready && isSigned(p) ? `Release revision ${next}` : `Issue draft revision ${next}`}</button>${ready && !isSigned(p) ? '<span class="note" id="sign-first">It needs the holder’s signature to be released.</span>' : ''}</div>` : ''}
<p class="status" id="release-status" role="status"></p>
${last?.ready ? `<div class="next-steps"><strong>What happens next</strong><ol><li>Download the package and give it to the factory. Its journey cards go into the factory's proposals; nothing an agent writes can lock them.</li><li>A person signs the journeys in. From then on they judge every build, and a change to your intent cannot quietly change what they judge.</li><li>The factory designs from the build manifest, then loops: build, then test, cheapest check first. Types and unit tests, then scenarios, gates and ratchets, then the journeys walked in the state graph, all by rule; a model is opened only to make or repair what a check has named, and only once the cheaper checks before it pass. It goes round until every test and every journey passes.</li><li>Each phase is released only when its journeys pass. <a href="https://zthr.ai/mission">Mission control</a> shows the measure: journeys walked and passing.</li></ol></div>` : ''}
${state.releases.length ? `<h3>Revisions</h3><ul class="history">${state.releases
    .slice()
    .reverse()
    .map((r) => `<li>Revision ${r.revision}, ${r.ready ? 'released' : 'draft'}: ${esc(r.reason ?? 'first release')} <span class="hash">${esc(r.package.slice(0, 12))}</span> <button class="btn quiet" type="button" data-download="${r.revision}">Download the package</button></li>`)
    .join('')}</ul>` : ''}`;
}

function issue() {
  if (!prepared) return;
  const last = state.releases.at(-1);
  const reason = ($('reason') as HTMLInputElement | null)?.value.trim() ?? '';
  if (last && !reason) {
    say('release-status', 'Say why this revision exists first. Every revision after the first carries its reason.', true);
    ($('reason') as HTMLInputElement).focus();
    return;
  }
  const blocking = !prepared.questions.length && !prepared.unread.length && !isSigned(prepared);
  if (blocking) {
    say('release-status', DEPT === 'engineering' ? 'The holder signs the schematic in the intent studio first. A release carries their signature.' : 'Tick "I have checked the schematic" first. A release carries your signature.', true);
    ($('sign') as HTMLInputElement | null)?.focus();
    return;
  }
  const r = currentRelease(prepared, reason || undefined);
  const m = JSON.parse(r.files['manifest.json']!) as { package: string; ready: boolean; revision: number };
  state.releases.push({ revision: m.revision, reason: reason || null, package: m.package, ready: m.ready && isSigned(prepared), datum: JSON.parse(r.files['datum.json']!), balloons: JSON.parse(r.files['balloons.json']!), inputs: { path: state.path, words: state.words, readings: JSON.parse(JSON.stringify(state.readings)), answers: JSON.parse(JSON.stringify(state.answers)), journeys: JSON.parse(JSON.stringify(state.journeys)), options: JSON.parse(JSON.stringify(state.options)), ...(state.provided ? { provided: state.provided } : {}), people: JSON.parse(JSON.stringify({ ...(state.holder.name || state.holder.role ? { holder: state.holder } : {}), tune: state.tune })) } });
  packages.set(m.revision, r.files);
  scheduleSave();
  render();
  say('release-status', `Revision ${m.revision} ${state.releases.at(-1)!.ready ? 'released' : 'issued as a draft'}. Package ${m.package.slice(0, 12)}.`);
}

/** Packages are rebuilt from the saved revision on demand; the engine is deterministic, so the bytes match. */
const packages = new Map<number, Readonly<Record<string, string>>>();

/** Rebuild a saved revision from its inputs; only bytes that hash to the recorded package are handed over. */
function rebuild(rev: number): Readonly<Record<string, string>> | null {
  const k = state.releases.findIndex((r) => r.revision === rev);
  const r = state.releases[k];
  if (!r?.inputs) return null;
  const before = state.releases[k - 1];
  const p = prepare({ files: [{ path: r.inputs.path, text: r.inputs.words }, ...(r.inputs.provided ? [r.inputs.provided] : [])], readings: r.inputs.readings, answers: r.inputs.answers, ...(r.inputs.journeys ? { journeys: r.inputs.journeys } : {}), ...(r.inputs.options ? { options: r.inputs.options } : {}), ...(r.inputs.people ? { people: r.inputs.people } : {}), ...(before ? { prior: before.balloons } : {}) });
  const out = release(p, { revision: rev, ...(before ? { prior: { revision: before.revision, datum: before.datum }, reason: r.reason ?? '' } : {}) });
  if (JSON.parse(out.files['manifest.json']!).package !== r.package) return null;
  packages.set(rev, out.files);
  return out.files;
}

async function download(rev: number) {
  if (!prepared) return;
  const files = packages.get(rev) ?? rebuild(rev);
  if (!files) {
    say('release-status', `Revision ${rev} could not be rebuilt to the same bytes, so it is not offered. Issue a new revision.`, true);
    return;
  }
  const title = (prepared.model.title || 'intent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'intent';
  try {
    const bytes = zip(files, `${title}-rev-${rev}`);
    const blob = new Blob([bytes as BlobPart], { type: 'application/zip' });
    if (downloads) await downloads.save({ filename: `${title}-rev-${rev}.zip`, data: blob });
    else {
      // On a plain web page the browser saves it.
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${title}-rev-${rev}.zip`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }
    say('release-status', `Revision ${rev} saved.`);
  } catch (e) {
    const code = (e as { code?: string }).code;
    say('release-status', code === 'declined' ? 'Not saved.' : 'This view cannot save files. Open the studio in a browser to download the package.', code !== 'declined');
  }
}

// ---------------------------------------------------------------- reading with Claude, and with any other model

let sample: ((input: string, opts?: Record<string, unknown>) => Promise<{ text: string }>) | null = null;

function parseJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  return JSON.parse(a >= 0 && b > a ? t.slice(a, b + 1) : t);
}

async function readWithDeepSeek() {
  if (!prepared) return;
  const btn = document.getElementById('read-deepseek') as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  const access = window.zthrAccess;
  if (!access) {
    say('read-status', 'Sign in with your invitation to use the DeepSeek reader.', true);
    if (btn) btn.disabled = false;
    return;
  }
  say('read-status', 'DeepSeek is reading your words…');
  try {
    // The reader checks the invitation itself, from this sign-in: the page's origin alone opens nothing.
    const token = await access.idToken();
    const res = await fetch('https://intake-fsy7whk33q-uc.a.run.app/v1/read', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ family: 'deepseek', prompt: readingPrompt(prepared.model, 'deepseek') }),
    });
    const data = (await res.json()) as { text?: string; error?: string };
    if (!res.ok || !data.text) {
      say('read-status', data.error || `DeepSeek reader returned ${res.status}. Try again.`, true);
      return;
    }
    const value = parseJson(data.text);
    const c = checkReading(value);
    if (!c.ok) {
      say('read-status', `DeepSeek's reading did not match the schema (${c.problems.join('; ')}), so it counts as unknown. Try again.`, true);
      return;
    }
    state.readings = [...state.readings.filter((x) => (x as { family?: string }).family !== 'deepseek'), { ...c.reading, family: 'deepseek' }];
    scheduleSave();
    render();
    say('read-status', 'DeepSeek has read it (integrated Vertex AI reader).');
  } catch {
    say('read-status', 'Could not reach the DeepSeek reader right now. You can paste a JSON reading below or try again.', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function readWithClaude() {
  if (!sample || !prepared) return;
  const btn = $<HTMLButtonElement>('read-claude');
  btn.disabled = true;
  say('read-status', 'Claude is reading your words…');
  try {
    const r = await sample(readingPrompt(prepared.model, 'claude'), { modelTier: 'default' });
    const value = parseJson(r.text);
    const c = checkReading(value);
    if (!c.ok) {
      say('read-status', `Claude's reading did not match the schema (${c.problems.join('; ')}), so it counts as unknown. Try again.`, true);
      return;
    }
    state.readings = [...state.readings.filter((x) => (x as { family?: string }).family !== 'claude'), { ...c.reading, family: 'claude' }];
    scheduleSave();
    render();
    say('read-status', 'Claude has read it. Its reading shows as proposals to confirm until a second family reads it too.');
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'not_granted') btn.hidden = true;
    say('read-status', code === 'rate_limited' ? 'Claude is busy. Try again in a moment.' : code === 'not_granted' ? 'Reading with Claude is not allowed in this view.' : 'Claude could not read it this time. Try again.', true);
  } finally {
    btn.disabled = false;
  }
}

// ---------------------------------------------------------------- speaking instead of typing

interface Dictation {
  start(): Promise<void>;
  stop(): Promise<void>;
  onFinal(f: (e: { text: string }) => void): void;
  onPartial(f: (e: { text: string }) => void): void;
  onState(f: (e: { state: string; reason?: string }) => void): void;
}
let dictation: Dictation | null = null;
let listening = false;

// ---------------------------------------------------------------- wiring

function setWords(text: string, path = 'intent.md') {
  state.words = text;
  state.path = path;
  ($('words') as HTMLTextAreaElement).value = text;
  scheduleSave();
  render();
}

async function openFile(f: File) {
  const raw = await f.text();
  if (/\.prisma$/i.test(f.name)) {
    state.provided = { path: f.name, text: raw };
    state.view = 'information';
    scheduleSave();
    render();
    say('words-status', `Brought in ${f.name}: what your team already keeps. It is on the Information view, kept as provided.`);
    return;
  }
  const html = isHtml(f.name, raw);
  setWords(html ? htmlToMarkdown(raw) : raw, html ? f.name.replace(/\.x?html?$/i, '.md') : f.name);
  say('words-status', html ? `Read ${f.name} as a page and turned it into text you can edit.` : `Read ${f.name}.`);
}

function wire() {
  document.documentElement.classList.add('js');
  const words = $('words') as HTMLTextAreaElement;
  let typing: ReturnType<typeof setTimeout> | undefined;
  words.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      state.words = words.value;
      scheduleSave();
      render();
    }, 300);
  });
  // The work tabs: a click or Enter follows the link, and the address keeps the tab, so it can be shared and Back works.
  $('steps').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.wtab');
    if (t) {
      e.preventDefault();
      if (t.getAttribute('aria-disabled') === 'true') {
        say('words-status', 'Write a few lines first, or try an example: the other steps work from your words.');
        showTab('words', 'push');
        $('words').focus();
        return;
      }
      showTab(t.id.slice(3) as Tab, 'push');
      return;
    }
    const go = (e.target as HTMLElement).closest<HTMLElement>('[data-go]');
    if (!go) return;
    showTab(go.dataset['go'] as Tab, 'push');
    const f = go.dataset['focus'];
    if (f === 'redlines') {
      focusQ();
      return;
    }
    const el = f ? document.getElementById(f) : null;
    if (el && !el.hidden) {
      el.focus({ preventScroll: true });
      el.scrollIntoView?.({ block: 'center' });
    } else document.getElementById(`wt-${go.dataset['go']}`)?.focus();
  });
  // Arrow keys move between tabs and open the one they land on, as a tab list does.
  $('steps').addEventListener('keydown', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('.wtab');
    if (!t) return;
    const all = [...document.querySelectorAll<HTMLElement>('.wtab:not([aria-disabled=true])')];
    const k = all.indexOf(t);
    const to = e.key === 'ArrowRight' ? all[(k + 1) % all.length] : e.key === 'ArrowLeft' ? all[(k - 1 + all.length) % all.length] : e.key === 'Home' ? all[0] : e.key === 'End' ? all.at(-1) : e.key === ' ' ? t : null;
    if (!to) return;
    e.preventDefault();
    showTab(to.id.slice(3) as Tab, 'replace');
    document.getElementById(to.id)?.focus();
  });
  window.addEventListener('popstate', () => {
    const t = tabOfHash();
    if (t) showTab(t);
  });
  $('chain').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-chain]');
    if (!t) return;
    const go = t.dataset['chain']!;
    if (go === 'example') {
      showTab('words', 'push');
      $('example').click();
    } else if (go === 'words') {
      showTab('words', 'push');
      $('words').focus();
    } else if (go === 'redlines') {
      showTab('redlines', 'push');
      focusQ();
    } else if (go === 'release') {
      showTab(DEPT === 'engineering' ? 'release' : 'sign', 'push');
    } else {
      setView(go as View, false);
      $('sheet').scrollIntoView?.({ block: 'start' });
      document.getElementById(`tab-${go}`)?.focus({ preventScroll: true });
    }
  });
  $('glossary-open').addEventListener('click', () => openGlossary());
  $('example').addEventListener('click', () => togglePicker());
  $('example-picker').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-example]');
    if (b) openExample(b.dataset['example']!);
  });
  $('example-picker').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      togglePicker(false);
      $('example').focus();
    }
  });
  $('start-new').addEventListener('click', () => {
    if (state.words.trim() && !untouchedExample(state)) {
      // Nothing is lost: this product is kept whole in the library, ready to open again from Product lines.
      // An example nobody changed is not the person's product, so it is not kept as one.
      scheduleSave();
      stash();
    }
    state = empty();
    lastBalloons = new Set();
    packages.clear();
    setWords('');
    // Saved to the workspace at once, so a page opened next does not find the one before and bring it back.
    clearTimeout(saveTimer);
    void flush();
    say('words-status', 'Started a new intent. The one before is kept in Product lines.');
    ($('words') as HTMLTextAreaElement).focus();
  });
  $('file').addEventListener('change', (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void openFile(f);
  });
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) void openFile(f);
  });
  $('redlines').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.classList.contains('other-text')) {
      const radio = document.getElementById(t.dataset['for'] ?? '') as HTMLInputElement | null;
      if (radio && t.value.trim()) radio.checked = true;
    }
    syncBranches();
    const fs = t.closest('fieldset');
    if (!fs) return;
    // A pick-any question waits for Confirm, so every right item is ticked in one pass.
    if (fs.querySelector(':scope [data-confirm]')) {
      tally(fs);
      return;
    }
    // A branch's own choice waits for its follow-ups; anything else is applied at once.
    const g = gather(fs);
    if (!g) return;
    if (g.given) {
      state.answers[g.id] = g.given;
      state.asked[g.id] = askedText(fs) || g.id;
      delete state.unsure[g.id];
    } else delete state.answers[g.id];
    scheduleSave();
    render(true);
  });
  $('redlines').addEventListener('submit', (e) => e.preventDefault());
  $('redlines').addEventListener('input', (e) => {
    const fs = (e.target as HTMLElement).closest('fieldset');
    if (fs && (e.target as HTMLElement).classList.contains('other-text')) {
      const radio = document.getElementById((e.target as HTMLInputElement).dataset['for'] ?? '') as HTMLInputElement | null;
      if (radio && fs.querySelector(':scope [data-confirm]')) {
        radio.checked = !!(e.target as HTMLInputElement).value.trim();
        tally(fs);
      }
    }
  });
  const confirmQ = (fs: Element) => {
    let g = gather(fs);
    // Nothing ticked, confirmed: the person says none of these is right. That is their answer, and nothing goes on.
    if (g && !g.given && fs.querySelector(':scope > .opt input[type=checkbox]')) g = { id: g.id, given: { picks: [] } };
    if (!g?.given) return;
    selQ = g.id;
    state.answers[g.id] = g.given;
    state.asked[g.id] = askedText(fs) || g.id;
    delete state.unsure[g.id];
    scheduleSave();
    render(true);
  };
  $('qlist').addEventListener('click', (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>('[data-qsel]');
    if (r) selectQ(r.dataset['qsel']!);
  });
  $('qlist').addEventListener('keydown', (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>('[data-qsel]');
    if (!r) return;
    const rows = [...$('qlist').querySelectorAll<HTMLElement>('[data-qsel]')];
    const k = rows.indexOf(r);
    const to = e.key === 'ArrowDown' || e.key === 'j' ? rows[k + 1] : e.key === 'ArrowUp' || e.key === 'k' ? rows[k - 1] : null;
    if (!to) return;
    e.preventDefault();
    selectQ(to.dataset['qsel']!, false);
    to.focus();
  });
  $('redlines').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const fsOf = t.closest('fieldset');
    if (t.dataset['confirm'] && fsOf) {
      confirmQ(fsOf);
      return;
    }
    if (t.dataset['takeAll'] !== undefined && prepared) {
      // One tap settles every open question of this kind on its recommendation, marked as an assumption to confirm on Sign.
      const kin = prepared.questions.filter((q) => familyOf(q) === t.dataset['takeAll'] && q.suggest?.picks.length);
      for (const q of kin) {
        state.answers[q.id] = { pick: q.suggest!.picks[0]! };
        state.asked[q.id] = q.text;
        state.unsure[q.id] = true;
      }
      scheduleSave();
      render(true);
      say('redlines-status', `${kin.length} taken as assumptions. Confirm or reject them on the Sign tab.`);
      return;
    }
    if (t.dataset['take'] !== undefined && fsOf) {
      const want = t.dataset['take'];
      const yes = fsOf.querySelector<HTMLInputElement>(':scope > .opt input[value="__yes__"]');
      const pick = [...fsOf.querySelectorAll<HTMLInputElement>(':scope > .opt input[type=radio]')].find((i) => i.value === want) ?? yes;
      const qId = fsOf.closest<HTMLElement>('.qcard')?.dataset['qid'] ?? pick?.name;
      pick?.click();
      if (qId) {
        state.unsure[qId] = true;
        scheduleSave();
        render(true);
      }
      return;
    }
    if (t.dataset['gall'] !== undefined && fsOf) {
      for (const i of fsOf.querySelectorAll<HTMLInputElement>(':scope > .opt:not([hidden]):not(.other) input[type=checkbox]')) i.checked = t.dataset['gall'] === '1';
      tally(fsOf);
      return;
    }
    if (t.dataset['gmove'] && fsOf) {
      const id = t.closest<HTMLElement>('.qcard')?.dataset['qid'] ?? '';
      groupAt.set(id, Math.max(0, (groupAt.get(id) ?? 0) + Number(t.dataset['gmove'])));
      fsOf.querySelector(':scope > .gbar')?.remove();
      chunk(fsOf as HTMLFieldSetElement);
      fsOf.querySelector<HTMLElement>(':scope > .opt:not([hidden]) input')?.focus();
      return;
    }
    const sk = t.dataset['skip'];
    if (sk) {
      state.skipped = [...state.skipped.filter((x) => x !== sk), sk];
      scheduleSave();
      render(true);
      say('redlines-status', 'Moved to the end. It stays open until you answer it.');
      return;
    }
    const u = t.dataset['unsure'];
    if (u) {
      state.answers[u] = { pick: t.dataset['pick']! };
      state.unsure[u] = true;
      state.asked[u] = askedText(t.closest('fieldset')) || u;
      scheduleSave();
      render(true);
      return;
    }
    if (t.id === 'show-all') {
      state.showAll = true;
      render();
    } else if (t.id === 'show-fewer') {
      state.showAll = false;
      render();
    }
  });
  $('answers').addEventListener('click', (e) => {
    const id = (e.target as HTMLElement).dataset['undo'];
    if (!id) return;
    delete state.answers[id];
    delete state.unsure[id];
    selQ = id;
    scheduleSave();
    render();
    focusQ();
    say('redlines-status', 'Answer cleared. Choose again.');
  });
  $('redlines').addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.matches('textarea, input[type=text]') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'j' || e.key === 'k') {
      e.preventDefault();
      moveQ(e.key === 'j' ? 1 : -1);
      return;
    }
    const fs = t.closest('fieldset');
    if (e.key === 'Enter' && fs?.querySelector(':scope [data-confirm]') && !t.matches('button')) {
      e.preventDefault();
      confirmQ(fs);
      return;
    }
    if (e.key === 'Enter' && fs && !t.matches('button')) {
      const take = fs.querySelector<HTMLElement>(':scope > .sugg [data-take]');
      if (take) {
        e.preventDefault();
        take.click();
        return;
      }
    }
    if (!/^[1-9]$/.test(e.key)) return;
    const opts = fs ? [...fs.querySelectorAll<HTMLInputElement>(':scope > .opt:not([hidden]) > input[type=radio], :scope > .opt:not([hidden]) > input[type=checkbox]')] : [];
    const o = opts[Number(e.key) - 1];
    if (!o) return;
    e.preventDefault();
    o.click();
  });
  $('release').addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-confirm-assumption], [data-reject-assumption]');
    if (!t) return;
    const ca = t.dataset['confirmAssumption'];
    if (ca) {
      delete state.unsure[ca];
      scheduleSave();
      render();
      return;
    }
    const ra = t.dataset['rejectAssumption'];
    if (ra) {
      delete state.unsure[ra];
      delete state.answers[ra];
      scheduleSave();
      render();
    }
  });
  const onPick = (e: Event) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-not-quite], [data-node], [data-entity], [data-view], [data-file], [data-zoom], [data-journey], [data-add-first], [data-filter], [data-answer], [data-wide], [data-rail-toggle], [data-src], [data-baseline], [data-add-words], [data-record], [data-provided-remove], [data-comp-add], [data-rel-view], [data-rel-fullscreen], [data-rel-close], [data-map-layout], [data-map-fullscreen], [data-map-close], [data-export-svg], [data-export-md], [data-export-json], [data-clear-demo]');
    if (!t) return;
    const d = t.dataset;
    if (d['railToggle'] !== undefined) {
      setRailCollapsed(!railCollapsed);
      render();
      return;
    }
    if (!prepared) return;
    const dl = (name: string, text: string, type: string) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type }));
      a.download = name;
      a.click();
    };
    if (d['exportSvg'] !== undefined) {
      const svgText = document.querySelector('#canvas svg')?.outerHTML
        ?? (lastGraph ? intentMap(lastGraph, { expanded: new Set(state.expanded), focus: null, vertical: true }) : '');
      if (svgText) dl('intent-map.svg', svgText, 'image/svg+xml');
      return;
    }
    if (d['exportMd'] !== undefined) {
      const md = lastFiles['schematic.md'] ?? lastFiles['intent.md'] ?? state.words;
      dl('intent-spec.md', md, 'text/markdown');
      return;
    }
    if (d['exportJson'] !== undefined) {
      const js = lastFiles['datum.json'] ?? JSON.stringify({ prepared, files: lastFiles }, null, 2);
      dl('intent-datum.json', js, 'application/json');
      return;
    }
    if (d['clearDemo'] !== undefined) {
      state.words = '';
      state.readings = [];
      state.answers = {};
      state.unsure = {};
      state.asked = {};
      state.skipped = [];
      state.signed = null;
      scheduleSave();
      render();
      ($('words') as HTMLTextAreaElement).focus();
      return;
    }
    if (d['mapLayout'] !== undefined) {
      state.mapLayout = d['mapLayout'] as 'board' | 'outline' | 'table' | 'topdown' | 'wide';
      state.zoom = 0;
      scheduleSave();
      render();
      return;
    }
    if (d['mapFullscreen'] !== undefined) {
      const modal = document.getElementById('map-modal') as HTMLDialogElement | null;
      const body = document.getElementById('map-modal-body');
      const src = document.querySelector('#view .canvas');
      if (modal && body && src) {
        body.innerHTML = src.outerHTML;
        modal.showModal?.();
      }
      return;
    }
    if (d['mapClose'] !== undefined) {
      (document.getElementById('map-modal') as HTMLDialogElement | null)?.close?.();
      return;
    }
    if (d['relView'] !== undefined) {
      state.relView = d['relView'] as RelViewMode;
      scheduleSave();
      render();
      return;
    }
    if (d['relFullscreen'] !== undefined) {
      const modal = document.getElementById('rel-modal') as HTMLDialogElement | null;
      const body = document.getElementById('rel-modal-body');
      const src = document.querySelector('#view .canvas, #view .rel-view-body');
      if (modal && body && src) {
        body.innerHTML = src.outerHTML;
        modal.showModal?.();
      }
      return;
    }
    if (d['relClose'] !== undefined) {
      (document.getElementById('rel-modal') as HTMLDialogElement | null)?.close?.();
      return;
    }
    if (d['compAdd'] !== undefined) {
      state.options = { ...state.options, compliance: [...new Set([...(state.options.compliance ?? []), d['compAdd']!])] };
      scheduleSave();
      render();
      return;
    }
    if (d['providedRemove'] !== undefined) {
      state.provided = null;
      scheduleSave();
      render();
      return;
    }
    if (d['record'] !== undefined) {
      state.record = state.record === d['record'] && t.closest('svg') ? null : d['record'];
      scheduleSave();
      render();
      const card = document.getElementById(`rec-${d['record']}`);
      if (state.record && card) {
        card.scrollIntoView?.({ block: 'start' });
        card.querySelector<HTMLElement>('h4')?.setAttribute('tabindex', '-1');
        card.querySelector<HTMLElement>('h4')?.focus({ preventScroll: true });
      }
      return;
    }
    if (d['addWords'] !== undefined) {
      closeDrawerQuiet();
      showTab('words', 'push');
      const box = $('words-box');
      const w = $('words') as HTMLTextAreaElement;
      w.value = `${w.value.replace(/\s*$/, '')}\n${d['addWords']}`;
      w.focus();
      w.setSelectionRange(w.value.length, w.value.length);
      box.scrollIntoView?.({ block: 'start' });
      say('words-status', 'Added to your words. Finish the line; the schematic updates as you type.');
      return;
    }
    if (d['baseline'] !== undefined && lastManifest) {
      const m = lastManifest;
      drawerFor = null;
      $('dr-title').textContent = m.baseline.name;
      $('dr-body').innerHTML = `<p>${esc(m.baseline.what)}</p><p class="muted small">A team sets its own minimum in <code>catalog/baseline.json</code>: one line per part, with why. Every app that team builds inherits it, and the fleet maintains it.</p><ul class="rel-list">${m.lines.filter((l) => l.floor).map((l) => `<li><button type="button" class="link-row" data-node="line:${l.find}"><span class="findref">${l.find}</span>${esc(l.part)}</button></li>`).join('')}</ul>`;
      $('drawer').hidden = false;
      document.body.classList.add('drawer-open');
      $('dr-close').focus();
      return;
    }
    if (d['src']) {
      state.buildFilter = d['src'] as Source | 'all';
      scheduleSave();
      render();
      document.querySelector<HTMLElement>(`[data-src="${cssEsc(d['src'])}"]`)?.focus();
      return;
    }
    if (d['wide'] !== undefined) {
      showTab(tab === 'sheet' ? workTab : 'sheet', 'push');
      document.querySelector<HTMLElement>('[data-wide]')?.focus();
      return;
    }
    if (d['notQuite']) {
      closeDrawerQuiet();
      notQuite(Number(d['notQuite']));
    } else if (d['view']) setView(d['view'] as View);
    else if (d['node']) {
      if (d['node'].startsWith('group:')) {
        state.expanded = state.expanded.includes(d['node']) ? state.expanded.filter((x) => x !== d['node']) : [...state.expanded, d['node']];
        scheduleSave();
        render();
        document.querySelector<HTMLElement>(`[data-node="${cssEsc(d['node'])}"]`)?.focus();
        return;
      }
      if (d['node'].startsWith('line:')) openDrawer({ kind: 'line', id: d['node'].slice(5) });
      else openDrawer({ kind: 'node', id: d['node'] });
    } else if (d['entity']) openDrawer({ kind: 'entity', id: d['entity'] });
    else if (d['file'] !== undefined) {
      const f = d['file'];
      const real = lastFiles[f] !== undefined ? f : Object.keys(lastFiles).sort().find((x) => x.startsWith(f)) ?? 'schematic.md';
      state.previewFile = real;
      closeDrawerQuiet();
      setView('preview', false);
      document.querySelector<HTMLElement>(`.file-row[data-file="${cssEsc(real)}"]`)?.focus();
    } else if (d['zoom'] !== undefined) {
      const z = Number(d['zoom']);
      const svgNow = document.querySelector<SVGSVGElement>('#canvas svg');
      const current = svgNow ? svgNow.getBoundingClientRect().width / Number(svgNow.getAttribute('width')) : 1;
      state.zoom = z === 0 ? (state.zoom === 0 ? 1 : 0) : Math.min(2, Math.max(0.4, Math.round((current + z * 0.15) * 20) / 20));
      scheduleSave();
      render();
      document.querySelector<HTMLElement>(`[data-zoom="${z}"]`)?.focus();
    } else if (d['journey']) {
      const id = d['journey'];
      state.journeys.accepted = state.journeys.accepted.includes(id) ? state.journeys.accepted.filter((x) => x !== id) : [...state.journeys.accepted, id];
      scheduleSave();
      render();
      document.querySelector<HTMLElement>(`[data-journey="${cssEsc(id)}"]`)?.focus();
      say('words-status', state.journeys.accepted.includes(id) ? 'Journey added to the package.' : 'Journey taken out of the package.');
    } else if (d['addFirst'] !== undefined) {
      const first = suggestJourneys(prepared).filter((x) => x.priority === 'first').map((x) => x.id);
      state.journeys.accepted = [...new Set([...state.journeys.accepted, ...first])];
      scheduleSave();
      render();
      document.getElementById('h-suggest')?.scrollIntoView?.({ block: 'start' });
    } else if (d['filter']) {
      state.planFilter = d['filter'];
      render();
      document.querySelector<HTMLElement>(`[data-filter="${cssEsc(d['filter'])}"]`)?.focus();
    } else if (d['answer']) {
      closeDrawerQuiet();
      const id = d['answer'];
      if (!$('redlines').querySelector(`[name="${cssEsc(id)}"]`)) {
        state.showAll = true;
        render();
      }
      const el = $('redlines').querySelector<HTMLElement>(`[name="${cssEsc(id)}"]`);
      el?.closest('fieldset')?.scrollIntoView?.({ block: 'center' });
      el?.focus();
    }
  };
  $('sheet').addEventListener('click', onPick);
  $('words-box')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-clear-demo]')) onPick(e);
  });
  $('sheet').addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.dataset['tune']) {
      const who = t.dataset['tune'];
      const key = t.dataset['key'] as keyof Tune;
      const cur: Record<string, string> = { ...(state.tune[who] as Record<string, string> | undefined) };
      if (t.value) cur[key] = t.value;
      else delete cur[key];
      state.tune = { ...state.tune, [who]: cur as Tune };
    } else if (t.id === 'holder-name') state.holder = { ...state.holder, name: t.value.trim() };
    else if (t.id === 'holder-role') state.holder = { ...state.holder, role: t.value.trim() };
    else if (t.id === 'product-name') state.product = t.value.trim();
    else if (t.dataset['opt']) state.options = specChange(state.options, t.dataset['opt'], t);
    else return;
    scheduleSave();
    const id = t.id;
    render();
    document.getElementById(id)?.focus();
  });
  $('release').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-view]')) onPick(e);
  });
  $('drawer').addEventListener('click', onPick);
  $('sheet').addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if ((e.key === 'Enter' || e.key === ' ') && t.matches('[data-node][role=button], [data-entity][role=button], [data-record][role=button]')) {
      e.preventDefault();
      onPick(e);
    }
    if (t.getAttribute('role') === 'tab' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      const i = VIEWS.findIndex((v) => v.key === state.view);
      const n = e.key === 'Home' ? 0 : e.key === 'End' ? VIEWS.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + VIEWS.length) % VIEWS.length;
      setView(VIEWS[n]!.key);
    }
  });
  const trace = (e: Event) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('#canvas [data-node], #canvas [data-entity]');
    highlight(t ? (t.dataset['node'] ?? t.dataset['entity'] ?? null) : null);
  };
  $('sheet').addEventListener('mouseover', trace);
  $('sheet').addEventListener('focusin', trace);
  $('sheet').addEventListener('mouseleave', () => highlight(null));
  $('sheet').addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    if (f.id !== 'own-journey') return;
    e.preventDefault();
    const goal = (document.getElementById('own-goal') as HTMLInputElement).value.trim();
    const persona = (document.getElementById('own-who') as HTMLSelectElement).value;
    if (goal.length < 10) {
      say('words-status', 'Say a little more about the journey: at least a short sentence.', true);
      return;
    }
    state.journeys.own = [...state.journeys.own, { goal, persona }];
    scheduleSave();
    render();
    say('words-status', 'Your journey is in the package.');
    document.getElementById('own-goal')?.focus();
  });
  $('dr-close').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drawerFor) closeDrawer();
  });
  // The hiring questions take as many answers as there are: Enter adds one, as its own labelled line, and opens the next.
  let manyFor: HTMLButtonElement | null = null;
  const manyLines = () => {
    const pre = manyFor?.dataset['starter'] ?? '';
    return state.words.split('\n').map((l, i) => ({ l, i })).filter((x) => pre && x.l.startsWith(`${pre} `) && x.l.slice(pre.length).trim());
  };
  const paintMany = () => {
    const pre = manyFor?.dataset['starter'] ?? '';
    $('many-list').innerHTML = manyLines()
      .map((x) => `<li><span>${esc(x.l.slice(pre.length).trim())}</span><button class="btn quiet" type="button" data-many-remove="${x.i}" aria-label="Remove ${esc(x.l.slice(pre.length).trim())}">Remove</button></li>`)
      .join('');
  };
  const setWordsNow = (v: string) => {
    ($('words') as HTMLTextAreaElement).value = v;
    state.words = v;
    scheduleSave();
    render();
  };
  const addMany = () => {
    const input = $('many-in') as HTMLInputElement;
    const v = input.value.trim().replace(/\s+/g, ' ');
    if (!v || !manyFor) return;
    setWordsNow(`${state.words}${state.words && !state.words.endsWith('\n') ? '\n' : ''}${manyFor.dataset['starter']} ${v}\n`);
    input.value = '';
    paintMany();
    say('words-status', `Added. ${manyLines().length} so far; type the next, or Done.`);
    input.focus();
  };
  const closeMany = () => {
    manyFor?.setAttribute('aria-expanded', 'false');
    const back = manyFor;
    manyFor = null;
    $('many').hidden = true;
    back?.focus();
  };
  for (const starter of document.querySelectorAll<HTMLButtonElement>('[data-starter]')) {
    starter.setAttribute('aria-expanded', 'false');
    starter.setAttribute('aria-controls', 'many');
    starter.addEventListener('click', () => {
      if (manyFor === starter) return closeMany();
      manyFor?.setAttribute('aria-expanded', 'false');
      manyFor = starter;
      starter.setAttribute('aria-expanded', 'true');
      $('many-q').textContent = starter.textContent ?? '';
      $('many').hidden = false;
      paintMany();
      ($('many-in') as HTMLInputElement).focus();
    });
  }
  $('many-in').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (($('many-in') as HTMLInputElement).value.trim()) addMany();
      else closeMany();
    } else if (e.key === 'Escape') closeMany();
  });
  $('many-add').addEventListener('click', addMany);
  $('many-done').addEventListener('click', closeMany);
  $('many-list').addEventListener('click', (e) => {
    const i = (e.target as HTMLElement).dataset['manyRemove'];
    if (i === undefined) return;
    setWordsNow(state.words.split('\n').filter((_, k) => k !== Number(i)).join('\n'));
    paintMany();
    ($('many-in') as HTMLInputElement).focus();
  });
  $('readings').addEventListener('click', (e) => {
    const i = (e.target as HTMLElement).dataset['removeReading'];
    if (i === undefined) return;
    state.readings.splice(Number(i), 1);
    scheduleSave();
    render();
  });
  document.getElementById('readings-help-btn')?.addEventListener('click', () => {
    (document.getElementById('readings-help-modal') as HTMLDialogElement | null)?.showModal();
  });
  document.getElementById('readings-help-close')?.addEventListener('click', () => {
    (document.getElementById('readings-help-modal') as HTMLDialogElement | null)?.close();
  });
  document.getElementById('rail-collapse')?.addEventListener('click', () => {
    setRailCollapsed(true);
    render();
  });
  document.getElementById('rail-expand')?.addEventListener('click', () => {
    setRailCollapsed(false);
    render();
  });
  document.getElementById('model-checklist')?.addEventListener('click', (e) => {
    const rm = (e.target as HTMLElement).closest<HTMLElement>('[data-remove-reading]');
    if (rm) {
      e.preventDefault();
      state.readings.splice(Number(rm.dataset['removeReading']), 1);
      scheduleSave();
      render();
      return;
    }
    const ds = (e.target as HTMLElement).closest<HTMLElement>('[data-read-deepseek]');
    if (ds) {
      void readWithDeepSeek();
      return;
    }
    const sel = (e.target as HTMLElement).closest<HTMLElement>('[data-select-family]');
    if (!sel) return;
    const fam = sel.dataset['selectFamily'];
    if (!fam) return;
    if (fam === 'claude' && !document.getElementById('read-claude')?.hasAttribute('hidden')) {
      void readWithClaude();
      return;
    }
    selectedFamily = fam;
    const details = document.getElementById('other-reading-details') as HTMLDetailsElement | null;
    if (details) details.open = true;
    const copyBtn = document.getElementById('copy-prompt');
    if (copyBtn) copyBtn.textContent = `Copy request for ${familyLabel(fam)}`;
    const pasteBox = document.getElementById('paste-reading') as HTMLTextAreaElement | null;
    if (pasteBox) pasteBox.placeholder = `{"family": "${fam}", ...}`;
    render();
    say('read-status', `Ready for ${familyLabel(fam)}: click "Copy request for ${familyLabel(fam)}" and paste its JSON below.`);
  });
  $('copy-prompt').addEventListener('click', async () => {
    if (!prepared) return;
    try {
      await navigator.clipboard.writeText(readingPrompt(prepared.model, selectedFamily));
      say('read-status', `Copied request for ${selectedFamily}. Paste it into ${selectedFamily}, then paste its JSON answer below.`);
    } catch {
      say('read-status', 'Copying is not allowed here. Select the text in your words box instead.', true);
    }
  });
  $('add-reading').addEventListener('click', () => {
    const box = $('paste-reading') as HTMLTextAreaElement;
    try {
      const value = parseJson(box.value);
      const c = checkReading(value);
      if (!c.ok) {
        say('read-status', `That reading does not match the schema (${c.problems.join('; ')}).`, true);
        return;
      }
      if (state.readings.some((r) => (r as { family?: string }).family === c.reading.family)) {
        say('read-status', `There is already a reading from ${c.reading.family}. Two readings must come from different families.`, true);
        return;
      }
      state.readings.push(c.reading);
      box.value = '';
      scheduleSave();
      render();
      say('read-status', `Added the reading from ${c.reading.family}.`);
    } catch {
      say('read-status', 'That is not JSON. Paste the model\'s whole answer.', true);
    }
  });
  document.getElementById('read-deepseek')?.addEventListener('click', () => void readWithDeepSeek());
  $('read-claude').addEventListener('click', () => void readWithClaude());
  $('release').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.id === 'issue') issue();
    if (t.id === 'sign' && prepared) {
      state.signed = (t as HTMLInputElement).checked ? { datum: datumHash(prepared), at: new Date().toISOString(), ...(state.holder.name ? { by: state.holder.name } : {}) } : null;
      scheduleSave();
      render();
      $('sign').focus();
    }
    const d = t.dataset['download'];
    if (d) void download(Number(d));
  });
  $('mic').addEventListener('click', () => {
    if (!dictation) return;
    if (listening) {
      void dictation.stop();
      return;
    }
    dictation.start().catch((e: { code?: string }) => {
      if (e.code === 'not_granted') $('mic').hidden = true;
      say('words-status', e.code === 'not_granted' ? 'Speaking is off here. Typing works the same.' : 'Could not start listening. Try again.', true);
    });
  });
}

/** No browser dialogs in a sandboxed frame: the first press asks, the second acts, and moving away disarms. */
function armed(b: HTMLElement, ask: string, label: string): boolean {
  if (b.dataset['armed'] === '1') {
    b.dataset['armed'] = '';
    b.textContent = label;
    return true;
  }
  b.dataset['armed'] = '1';
  b.textContent = ask;
  b.addEventListener('blur', () => {
    b.dataset['armed'] = '';
    b.textContent = label;
  }, { once: true });
  return false;
}

// ---------------------------------------------------------------- the built-in examples

/** Show or hide the list of examples under the button. */
function togglePicker(open?: boolean) {
  const box = $('example-picker');
  const show = open ?? box.hidden;
  if (show && !box.innerHTML) box.innerHTML = examplePicker();
  box.hidden = !show;
  $('example').setAttribute('aria-expanded', String(show));
  if (show) box.querySelector<HTMLElement>('[data-example]')?.focus();
}

/**
 * Open a fresh copy of a built-in example. Work the person has done is kept whole in Product lines first, so nothing
 * of theirs is lost; an example nobody changed is not their product, so it is not kept as one.
 */
function openExample(slug: string): boolean {
  const ex = exampleBySlug(slug);
  if (!ex) return false;
  let copy: ReturnType<typeof exampleCopy>;
  try {
    copy = exampleCopy(slug);
  } catch {
    say('words-status', 'That example could not be opened. Try another one.', true);
    return false;
  }
  const kept = !!state.words.trim() && !untouchedExample(state);
  if (kept) {
    scheduleSave();
    stash();
  }
  state = { ...empty(), path: copy.path, readings: copy.readings, answers: copy.answers, asked: copy.asked, releases: copy.releases, signed: copy.signed, holder: copy.holder, product: copy.product, tune: copy.tune, options: copy.options, journeys: copy.journeys, provided: copy.provided };
  lastBalloons = new Set();
  packages.clear();
  togglePicker(false);
  setWords(copy.words, copy.path);
  tab = null;
  say('words-status', `${openedMessage(ex)}${kept ? ' Your own work is kept in Product lines.' : ''}`);
  return true;
}

/** Keep the work in a private space: the artifact's own store, or, on zthr.ai, the invited person's workspace. */
async function attach(r: NonNullable<typeof remote>) {
  remote = r;
  const snap = await remote.get();
  const data = snap.exists ? snap.data() : undefined;
  const saved = typeof data?.['json'] === 'string' ? (data['json'] as string) : null;
  let savedAt: string | null = typeof data?.['at'] === 'string' ? (data['at'] as string) : null;
  try {
    const own = saved ? (JSON.parse(saved) as { savedAt?: unknown }).savedAt : undefined;
    if (typeof own === 'string') savedAt = own;
  } catch {
    /* an unreadable copy is treated as undated */
  }
  const choice = pickCopy({ json: JSON.stringify(state), at: state.savedAt ?? null }, { json: saved, at: savedAt });
  if (choice === 'remote' && saved) {
    state = { ...empty(), ...(JSON.parse(saved) as State) };
    ($('words') as HTMLTextAreaElement).value = state.words;
    lastBalloons = new Set();
    packages.clear();
    // The other pages read this browser's copy: give them the one now open, not the one it replaced.
    try {
      localStorage.setItem(LOCAL, JSON.stringify(state));
    } catch {
      /* a browser that keeps nothing still works for this visit */
    }
    say('words-status', 'Picked up where you left off.');
  } else if (choice === 'local') void flush();
}
function onAccess() {
  const a = (window as { zthrAccess?: { workspace: NonNullable<typeof remote> } }).zthrAccess;
  if (!a) return;
  void attach(a.workspace)
    .then(() => render())
    .catch(() => {
      remote = null;
    });
}
window.addEventListener('zthr:access', onAccess);

async function capabilities() {
  const [db, user, s, d, dl] = await Promise.all([claudeUse('db'), claudeUse('user'), claudeUse('sample'), claudeUse('dictation'), claudeUse('downloads')]);
  if (typeof s === 'function') {
    sample = s as typeof sample;
    $('read-claude').hidden = false;
  }
  if (d) {
    dictation = d as Dictation;
    $('mic').hidden = false;
    const words = $('words') as HTMLTextAreaElement;
    dictation.onFinal(({ text }) => {
      words.value = `${words.value}${words.value && !/\s$/.test(words.value) ? ' ' : ''}${text}`;
      state.words = words.value;
      scheduleSave();
      render();
    });
    dictation.onPartial(({ text }) => say('words-status', `Hearing: ${text}`));
    dictation.onState(({ state: st }) => {
      listening = st === 'listening';
      $('mic').setAttribute('aria-pressed', String(listening));
      $('mic').textContent = listening ? 'Stop' : 'Speak';
      if (!listening) say('words-status', '');
    });
  }
  if (dl) downloads = dl as typeof downloads;
  if (db && user) {
    try {
      const id = await (user as { id(): Promise<string | null> }).id();
      if (id) await attach((db as { collection(p: string): { doc(k: string): NonNullable<typeof remote> } }).collection(`data/users/${id}`).doc('studio'));
    } catch {
      remote = null;
    }
  }
  render();
}

window.addEventListener('resize', () => {
  if (narrow() !== wasNarrow) {
    wasNarrow = narrow();
    if (prepared) render();
  } else if (state.zoom === 0 && document.querySelector('#canvas svg')) render();
});

function start() {
  if (DEPT === 'engineering') {
    const rail = document.getElementById('col-work');
    const eng = document.createElement('section');
    eng.className = 'panel eng';
    eng.id = 'eng-panel';
    eng.setAttribute('aria-labelledby', 'h-eng');
    eng.setAttribute('role', 'tabpanel');
    rail?.prepend(eng);
    // The words, readings and questions stay in the studio: here they are not tabs, and not on the page.
    for (const id of ['words-box', 'readings-box', 'redlines-panel']) {
      const el = document.getElementById(id);
      el?.removeAttribute('role');
      if (el) el.hidden = true;
    }
  }
  const params = new URLSearchParams(location.search);
  const want = params.get('product');
  if (want) openProduct(want);
  try {
    const saved = localStorage.getItem(LOCAL);
    if (saved) state = { ...empty(), ...(JSON.parse(saved) as State) };
    // A view that has since moved (the hire is now the product's, on its line) opens the map instead.
    if (!ALL_VIEWS.some((v) => v.key === state.view)) state.view = 'map';
  } catch {
    /* nothing kept in this browser */
  }
  ($('words') as HTMLTextAreaElement).value = state.words;
  wire();
  // Opened from the Examples line: a fresh copy, once. The address loses the request, so a reload keeps the copy.
  const ex = params.get('example');
  if (ex) {
    openExample(ex);
    params.delete('example');
    history.replaceState?.(null, '', `${location.pathname}${params.toString() ? `?${params.toString()}` : ''}${location.hash}`);
  }
  // A product just started in a line arrives as a template with an empty first line to fill: open the words there.
  const blank = state.words.indexOf('\n- \n');
  if (blank >= 0) tab = 'words';
  render();
  if (blank >= 0) {
    const w = $('words') as HTMLTextAreaElement;
    w.focus();
    w.setSelectionRange(blank + 3, blank + 3);
    say('words-status', `Started ${state.product || 'this product'} from its line: the end in mind and the spec-sheet choices are filled in. Say what it should do, one line each.`);
  }
  void capabilities();
  onAccess();
}

start();
