/**
 * Product lines: define a line once, start products in it, and open any of them in the studio. The reference line,
 * Student success, is read from the factory's feed. The built-in examples are shown as a line of their own, read only:
 * each opens as a fresh copy in the studio.
 */
import './sections.ts';
import { FRAMEWORKS } from '../compliance.ts';
import { byKind } from '../connectors.ts';
import { draftHire, hireLines, recommendedHire, type HireAnswers, type HireOption } from '../hire.ts';
import type { Options } from '../interfaces.ts';
import { loadFeed, type Feed } from './feed.ts';
import { flowInFocus, paintLine, setFocus } from './line.ts';
import { exampleFlow, factoryFlows, STAGES, studioFlow, type Flow } from './pipeline.ts';
import { EXAMPLES, stateLabel } from '../studio/examples.ts';
import { addToLine, lines, openProduct, products, saveLine, startProduct, type Line } from './products.ts';
import { $ } from './shell.ts';
import { esc } from './views.ts';
import { lamp } from './missionViews.ts';

let feed: Feed | null = null;
let say = '';

const studioRaw = () => {
  try {
    return localStorage.getItem('intent-studio:v1');
  } catch {
    return null;
  }
};

const ID: [string, string][] = byKind('identity').map((c) => [c.id, c.name]);
const TICKETS: [string, string][] = [['none', 'None'], ...byKind('tickets').map((c) => [c.id, c.name] as [string, string])];
const CHAT: [string, string][] = [['none', 'None'], ...byKind('chat').map((c) => [c.id, c.name] as [string, string])];
const opt = (list: [string, string][], v: string | undefined) => list.map(([k, n]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(n)}</option>`).join('');

function summary(o: Options): string {
  const fw = (o.compliance ?? []).map((id) => FRAMEWORKS.frameworks.find((f) => f.id === id)?.name ?? id);
  return [`Sign-in: ${ID.find(([k]) => k === (o.connect?.identity ?? 'google'))?.[1] ?? 'Google'}`, fw.length ? `Compliance: ${fw.join(', ')}` : 'No compliance framework named', `Report a problem: ${o.feedback ?? 'everywhere'}`, `API: ${o.api?.reach ?? 'off'}`, `Use tracking: ${o.usage ?? 'counts'}`].map((x) => `<li>${esc(x)}</li>`).join('');
}

/**
 * The line's hire, asked once for every product in it: Christensen's questions, each with drafted answers and a
 * recommendation already ticked, so a line saved as it comes starts products that pass.
 */
function hireFields(l?: Line): string {
  const d = draftHire(l?.serves ?? '', l?.end ?? '');
  const a = l?.hire ?? recommendedHire(d);
  const group = (name: 'job' | 'good', legend: string, opts: readonly HireOption[], picked: readonly string[], rec: readonly string[]) =>
    `<fieldset class="wide hire-q"><legend>${esc(legend)}</legend><p class="muted small">Pick any. The ticked ones are recommended; each says where it comes from.</p><div class="opts">${opts
      .map((o) => `<label class="chk"><input type="checkbox" name="hire-${name}" value="${esc(o.id)}"${picked.includes(o.id) ? ' checked' : ''}> ${esc(o.text)} <span class="src-tag">${rec.includes(o.id) ? 'recommended, ' : ''}${esc(o.from)}</span></label>`)
      .join('')}</div><label class="small">Or say it your way, one per line <textarea name="hire-${name}-own" rows="1">${esc((a.own?.[name] ?? []).join('\n'))}</textarea></label></fieldset>`;
  return `<div class="wide hire-set"><h3>The hire every product in it starts from</h3><p class="muted">Asked of the line once, as you would ask of anyone you hire. At the end of the year it was a good hire if the end above came true.</p>${group('job', 'The job you are hiring it for', d.job.options, a.job, d.job.recommended)}${group('good', 'How you would know it is doing a good job', d.good.options, a.good, d.good.recommended)}</div>`;
}

function form(l?: Line): string {
  const o = l?.defaults ?? {};
  return `<form id="line-form" class="lform" novalidate>
<input type="hidden" name="lineid" value="${esc(l?.id ?? '')}">
<label>Name of the line <input name="name" required value="${esc(l?.name ?? '')}" placeholder="For example: Student services"></label>
<label>Who its products serve <input name="serves" value="${esc(l?.serves ?? '')}" placeholder="For example: students at community colleges, and the staff who help them"></label>
<label class="wide">The end every product in it serves <textarea name="end" rows="2" placeholder="For example: students stay enrolled, housed and fed, so they finish what they started">${esc(l?.end ?? '')}</textarea></label>
${hireFields(l)}
<fieldset class="wide"><legend>Compliance every product in the line lives under</legend><div class="chips">${FRAMEWORKS.frameworks.map((f) => `<label class="chk"><input type="checkbox" name="compliance" value="${esc(f.id)}"${(o.compliance ?? []).includes(f.id) ? ' checked' : ''}> ${esc(f.name)}</label>`).join('')}</div></fieldset>
<label>How people sign in <select name="identity">${opt(ID, o.connect?.identity ?? 'google')}</select></label>
<label>Report a problem <select name="feedback">${opt([['everywhere', 'In every environment'], ['testing', 'In testing only'], ['off', 'Off']], o.feedback ?? 'everywhere')}</select></label>
<label>Where tickets go <select name="tickets">${opt(TICKETS, o.connect?.tickets ?? 'none')}</select></label>
<label>Team chat <select name="chat">${opt(CHAT, o.connect?.chat ?? 'none')}</select></label>
<label>API <select name="api">${opt([['off', 'Defined, closed'], ['some', 'Open for some features'], ['all', 'Open for every feature']], o.api?.reach ?? 'off')}</select></label>
<label>Use tracking <select name="usage">${opt([['counts', 'Counts only'], ['consented', 'With consent'], ['off', 'Off']], o.usage ?? 'counts')}</select></label>
<p class="wide form-err" id="line-err" role="alert"></p>
<div class="wide actions"><button class="btn primary" type="submit">${l ? 'Save the line' : 'Define the line'}</button></div>
</form>`;
}

function hireSummary(l: Line): string {
  const d = draftHire(l.serves, l.end);
  const ls = hireLines(d, l.hire ?? recommendedHire(d));
  return `<details class="hire-sum"><summary>The hire its products start from (${ls.length} answers)</summary><ul>${ls.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`;
}

function lineCard(l: Line, flows: readonly Flow[]): string {
  const rows = products().filter((p) => l.products.includes(p.name));
  const lampsFor = (name: string) => {
    const f = flows.find((x) => x.product === name);
    return f ? `<span class="lamps" aria-label="Where it stands">${lampsHtml(f)}</span>` : '';
  };
  return `<section class="sheet line-card" aria-labelledby="ln-${esc(l.id)}" data-count="${rows.length}"><h2 id="ln-${esc(l.id)}">${esc(l.name)}</h2>
<p>${l.serves ? `Serves ${esc(l.serves)}. ` : ''}${l.end ? `<strong>To what end:</strong> ${esc(l.end)}` : ''}</p>
<ul class="defaults">${summary(l.defaults)}</ul>
${hireSummary(l)}
<h3>Products</h3>
${rows.length ? `<ul class="plist">${rows.map((p) => `<li><span class="pname">${esc(p.name)}</span>${lampsFor(p.name)}<span class="small muted">${p.released ? `${p.released} revision${p.released === 1 ? '' : 's'} released` : p.signed ? 'signed, not released' : `${p.words} line${p.words === 1 ? '' : 's'} of intent`}</span><button class="btn" type="button" data-open="${esc(p.name)}">${p.open ? 'Continue in the studio' : 'Open in the studio'}</button></li>`).join('')}</ul>` : '<p class="muted">No products yet.</p>'}
<form class="start" data-line="${esc(l.id)}"><label>New product in ${esc(l.name)} <input name="product" placeholder="For example: Bill help" required></label><button class="btn primary" type="submit">Start it in the studio</button></form>
<details><summary>Change the line's defaults</summary>${form(l).replace('id="line-form"', `id="line-form-${esc(l.id)}" data-edit="1"`).replace('id="line-err"', `id="line-err-${esc(l.id)}"`)}</details>
</section>`;
}

const lampsHtml = (f: Flow) => f.stages.map((s) => lamp(s.light, `${STAGES.find((x) => x.key === s.key)!.label}: ${s.light}`)).join('');

const hostedExampleLinks = (slug: string): string => {
  if (slug === 'files') {
    return ` <a class="btn quiet" href="https://files-567326777025.us-central1.run.app" target="_blank" rel="noopener">Open live ZTHR Files app ↗</a> <a class="btn quiet" href="https://zthr-files-site-567326777025.us-central1.run.app/evidence.html" target="_blank" rel="noopener">Glass Box Evidence ↗</a>`;
  }
  return '';
};

/** The built-in examples, as a read-only line: what each shows, and a way to open a fresh copy of it. */
export function examplesCard(): string {
  return `<section class="sheet line-card examples" aria-labelledby="ln-examples" data-tab="Examples" data-count="${EXAMPLES.length}"><h2 id="ln-examples">Examples <span class="src-tag">built in, read only</span></h2>
<p>Made-up products that show the studio at each step, from open questions to a released package. They come with the studio and belong to no one. Open a copy to try anything: the copy becomes yours only once you change it.</p>
<ul class="plist">${EXAMPLES.map((e) => `<li><span class="pname">${esc(e.meta.product)}</span><span class="lamps" data-example-lamps="${esc(e.slug)}" aria-label="Where it stands"></span><span class="small muted">${esc(stateLabel(e))}. ${esc(e.meta.summary)} Would sit in ${esc(e.meta.line.name)}; held by ${esc(e.meta.holder.name)}.</span><a class="btn" href="/intent?example=${encodeURIComponent(e.slug)}">Open a copy in the studio</a>${hostedExampleLinks(e.slug)}</li>`).join('')}</ul>
</section>`;
}

/** Each example's lamps are worked out through the engine, one at a time and once a visit, so the page is usable while they fill in. */
const exampleLamps = new Map<string, string>();
function paintExamples(i = 0) {
  const e = EXAMPLES[i];
  if (!e) return;
  const paint = () => {
    const el = document.querySelector<HTMLElement>(`[data-example-lamps="${e.slug}"]`);
    if (el) {
      if (!exampleLamps.has(e.slug)) {
        try {
          const f = exampleFlow(e.slug);
          exampleLamps.set(e.slug, f ? lampsHtml(f) : '');
        } catch {
          exampleLamps.set(e.slug, '');
        }
      }
      el.innerHTML = exampleLamps.get(e.slug)!;
    }
    paintExamples(i + 1);
  };
  if (exampleLamps.has(e.slug)) paint();
  else setTimeout(paint, 0);
}

function render(flows: readonly Flow[]) {
  const ls = lines();
  const loose = products().filter((p) => !p.line);
  const ref = feed ? `<section class="sheet line-card ref" aria-labelledby="ln-ref" data-tab="Student success"><h2 id="ln-ref">Student success <span class="src-tag">the reference line</span></h2><p>The line the factory's reference implementation belongs to. Its product, ${esc(flows.find((f) => f.source === 'factory')?.product ?? 'Student Advocate')}, is built and measured by the factory; every reading is its own.</p><p><a class="btn" href="/qa">See its journeys in QA</a> <a class="btn quiet" href="/fleet">See it in the fleet</a></p></section>` : '';
  $('lines-body').innerHTML = `<p class="status" role="status" id="lines-status">${esc(say)}</p>
${ls.map((l) => lineCard(l, flows)).join('')}
${loose.length ? `<section class="sheet" aria-labelledby="h-loose" data-tab="Not in a line" data-count="${loose.length}"><h2 id="h-loose">Products not in a line</h2><ul class="plist">${loose.map((p) => `<li><span class="pname">${esc(p.name)}</span><button class="btn" type="button" data-open="${esc(p.name)}">${p.open ? 'Continue in the studio' : 'Open in the studio'}</button>${ls.length ? `<label class="small">Add to a line <select data-addto="${esc(p.name)}"><option value="">Choose…</option>${ls.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select></label>` : ''}</li>`).join('')}</ul></section>` : ''}
<section class="sheet" aria-labelledby="h-def" data-tab="${ls.length ? 'New product line' : 'Define a line'}"${ls.length ? '' : ' data-default'}><h2 id="h-def">${ls.length ? 'Define another product line' : 'Define your first product line'}</h2><p class="muted">The choices here are where every product in the line starts. Each product can still change its own on the spec sheet in product engineering.</p>${form()}</section>
${ref}
${examplesCard()}`;
  paintExamples();
  $('handoff-slot').innerHTML = `<section class="handoff" aria-label="Start a product"><p>${ls.length ? 'Start a product in a product line, or open one, and say what it must do in its intent studio.' : 'Define a product line, start a product in it, and say what it must do in its intent studio.'}</p><a class="btn ${ls.some((l) => l.products.length > 0) || products().length > 0 ? 'primary' : 'secondary'}" href="/intent">Open the intent studio</a></section>`;
}

function readForm(f: HTMLFormElement): Omit<Line, 'id' | 'at' | 'products'> & { id?: string } {
  const d = new FormData(f);
  const v = (k: string) => String(d.get(k) ?? '').trim();
  const defaults = {
    compliance: d.getAll('compliance').map(String),
    connect: { identity: v('identity'), tickets: v('tickets'), chat: v('chat') },
    feedback: v('feedback'),
    api: { reach: v('api') },
    usage: v('usage'),
  } as unknown as Options;
  const own = (k: string) => v(k).split('\n').map((x) => x.trim()).filter(Boolean);
  const hire: HireAnswers = { job: d.getAll('hire-job').map(String), good: d.getAll('hire-good').map(String), own: { job: own('hire-job-own'), good: own('hire-good-own') } };
  return { ...(v('lineid') ? { id: v('lineid') } : {}), name: v('name'), serves: v('serves'), end: v('end'), defaults, hire };
}

async function start() {
  document.documentElement.classList.add('js');
  feed = await loadFeed();
  const all = () => {
    const s = studioFlow(studioRaw(), feed);
    return [...(feed ? factoryFlows(feed) : []), ...(s ? [s] : [])];
  };
  const draw = () => {
    const flows = all();
    render(flows);
    paintLine(flowInFocus(flows));
  };
  draw();
  document.body.addEventListener('submit', (e) => {
    const f = e.target as HTMLFormElement;
    e.preventDefault();
    if (f.getAttribute('id')?.startsWith('line-form')) {
      const l = readForm(f);
      const err = f.querySelector<HTMLElement>('.form-err');
      if (!l.name) {
        if (err) err.textContent = 'Give the line a name.';
        f.querySelector<HTMLInputElement>('[name=name]')?.focus();
        return;
      }
      if (lines().some((x) => x.name.toLowerCase() === l.name.toLowerCase() && x.id !== l.id)) {
        if (err) err.textContent = `There is already a line called ${l.name}.`;
        return;
      }
      const saved = saveLine(l);
      say = l.id ? `Saved ${saved.name}.` : `Defined ${saved.name}. Start its first product below.`;
      draw();
      document.querySelector<HTMLInputElement>(`form.start[data-line="${saved.id}"] input`)?.focus();
    } else if (f.classList.contains('start')) {
      const line = lines().find((x) => x.id === f.dataset['line']);
      const name = String(new FormData(f).get('product') ?? '').trim();
      if (!line || !name) {
        f.querySelector<HTMLInputElement>('input')?.focus();
        return;
      }
      if (products().some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        say = `There is already a product called ${name}. Open it instead, or choose another name.`;
        draw();
        return;
      }
      startProduct(name, line);
      setFocus(name);
      location.href = '/intent';
    }
  });
  document.body.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-open]');
    if (!t) return;
    openProduct(t.dataset['open']!);
    setFocus(t.dataset['open']!);
    location.href = '/intent';
  });
  document.body.addEventListener('change', (e) => {
    const t = e.target as HTMLSelectElement;
    if (!t.dataset['addto'] || !t.value) return;
    addToLine(t.dataset['addto'], t.value);
    say = `Added ${t.dataset['addto']} to ${lines().find((l) => l.id === t.value)?.name ?? 'the line'}.`;
    draw();
  });
}

void start();
