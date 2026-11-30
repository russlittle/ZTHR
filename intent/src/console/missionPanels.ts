/**
 * Mission control's panels: where it is stuck, the flow, quality, cost and the levers, each drawn as an instrument on
 * the plant's wall (dials, gauges, a seat rack, levers in their slots) with its words and its source beside it.
 * Pure: markup from the computed overview.
 */
import { ageOf, hrefOf, type Bottleneck, type Holds, type Lever, type Mission, type Src } from './mission-data.ts';
import { LAMP, stationWords } from './missionPlant.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const code = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');
const n = (x: number) => x.toLocaleString('en-US');
const usd = (x: number) => `$${x.toFixed(x < 10 ? 2 : 0)}`;
const plural = (x: number, one: string, many = `${one}s`) => `${n(x)} ${x === 1 ? one : many}`;

/** Where a figure came from: the file, linked. */
export const from = (srcs: readonly Src[]) => (srcs.length ? `<p class="from">From ${[...new Map(srcs.map((s) => [s.path, s])).values()].map((s) => `<a href="${esc(hrefOf(s.path))}">${esc(s.path)}</a>`).join(', ')}</p>` : '');

const asOf = (m: Mission) => `<p class="asof">As of the records built ${esc(new Date(m.builtAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}${m.revision ? `, revision <code>${esc(m.revision)}</code>` : ''}.</p>`;

export function holdsWords(h: Holds): string {
  const xs = [h.products && plural(h.products, 'product'), h.orders && plural(h.orders, 'floor order'), h.workOrders && plural(h.workOrders, 'work order'), h.journeys && plural(h.journeys, 'journey')].filter(Boolean);
  return xs.length ? xs.join(', ') : 'nothing counted';
}

// ---------------------------------------------------------------- instruments

/** A round dial: a needle at value on 0..max, with a red mark at the limit. */
export function dial(value: number | null, max: number, mark: number | null, label: string, reading: string): string {
  const R = 46;
  const ang = (v: number) => Math.PI * (1 - Math.max(0, Math.min(1, v / max)));
  const pt = (a: number, r = R) => [60 + r * Math.cos(a), 60 - r * Math.sin(a)].map((x) => x.toFixed(1)).join(' ');
  const ticks = Array.from({ length: 11 }, (_, i) => { const a = Math.PI * (1 - i / 10); return `<line x1="${pt(a, R - (i % 5 ? 4 : 8)).split(' ')[0]}" y1="${pt(a, R - (i % 5 ? 4 : 8)).split(' ')[1]}" x2="${pt(a).split(' ')[0]}" y2="${pt(a).split(' ')[1]}"/>`; }).join('');
  const needle = value === null ? '' : `<line class="needle" x1="60" y1="60" x2="${pt(ang(value), R - 10).split(' ')[0]}" y2="${pt(ang(value), R - 10).split(' ')[1]}"/>`;
  const m = mark === null ? '' : `<line class="markr" x1="${pt(ang(mark), R - 12).split(' ')[0]}" y1="${pt(ang(mark), R - 12).split(' ')[1]}" x2="${pt(ang(mark), R + 3).split(' ')[0]}" y2="${pt(ang(mark), R + 3).split(' ')[1]}"/>`;
  return `<figure class="inst"><svg viewBox="0 0 120 74" aria-hidden="true"><path class="arc" d="M ${pt(Math.PI)} A ${R} ${R} 0 0 1 ${pt(0)}"/><g class="ticks">${ticks}</g>${m}${needle}<circle class="hub" cx="60" cy="60" r="4"/></svg><figcaption><span class="il">${esc(label)}</span><span class="iv">${esc(reading)}</span></figcaption></figure>`;
}

/** A share as an arc gauge; a share nobody measured is drawn empty and says so. */
export function gauge(share: number | null, label: string, reading: string, cls = ''): string {
  const R = 30;
  const a = share === null ? 0 : Math.max(0, Math.min(1, share));
  const len = Math.PI * R;
  return `<figure class="inst ${cls}"><svg viewBox="0 0 80 46" aria-hidden="true"><path class="arc" d="M 10 40 A ${R} ${R} 0 0 1 70 40"/><path class="fill${share === null ? ' none' : a >= 0.9 ? ' go' : a >= 0.5 ? ' part' : ' stop'}" d="M 10 40 A ${R} ${R} 0 0 1 70 40" stroke-dasharray="${(len * a).toFixed(1)} ${len.toFixed(1)}"/></svg><figcaption><span class="il">${esc(label)}</span><span class="iv">${esc(reading)}</span></figcaption></figure>`;
}

/** A row of lamps: n lit of total, each a seat or a gauge. */
export function lamps(items: readonly { label: string; on: boolean }[], label: string, reading: string): string {
  return `<figure class="inst"><div class="lamprow" aria-hidden="true">${items.map((x) => `<span class="lp ${x.on ? 'go' : 'off'}" title="${esc(x.label)}"></span>`).join('')}</div><figcaption><span class="il">${esc(label)}</span><span class="iv">${esc(reading)}</span></figcaption></figure>`;
}

/** The strip of instruments under the plant: is it stuck, is it good, what does it cost. */
export function strip(m: Mission): string {
  const q = m.quality;
  const attempts = q.products.reduce((a, p) => a + p.attempts, 0);
  const acc = attempts ? q.products.reduce((a, p) => a + (p.acceptance ?? 0) * p.attempts, 0) / attempts : null;
  const jt = q.products.reduce((a, p) => a + (p.journeys?.total ?? 0), 0);
  const ji = q.products.reduce((a, p) => a + (p.journeys?.implemented ?? 0), 0);
  const c = m.cost;
  return `<div class="strip" role="list">
<div role="listitem">${dial(c.spentToday, Math.max(c.dailyUSD * 1.5, c.spentToday, 0.01), c.dailyUSD, 'Spend today', `${usd(c.spentToday)} of ${usd(c.dailyUSD)}`)}</div>
<div role="listitem">${lamps(c.seats.filter((s) => s.configured).map((s) => ({ label: s.seat, on: s.live })), 'Model seats live', `${c.live} of ${c.configured}`)}</div>
<div role="listitem">${gauge(acc, 'Floor acceptance', acc === null ? 'no order run' : `${Math.round(acc * 100)}% of ${plural(attempts, 'attempt')}`)}</div>
<div role="listitem">${gauge(jt ? ji / jt : null, 'Journeys built', jt ? `${n(ji)} of ${n(jt)}` : 'none recorded')}</div>
${m.focus ? '' : `<div role="listitem">${gauge(q.blocks.total ? q.blocks.certified / q.blocks.total : null, 'Gauges certified', `${n(q.blocks.certified)} of ${n(q.blocks.total)} blocks`)}</div>`}
</div>`;
}

// ---------------------------------------------------------------- panels

const pullRow = (b: Bottleneck, i: number) => `<li class="pull${i === 0 ? ' first' : ''}"><span class="rank" aria-hidden="true">${i + 1}</span><div><h3><span class="lp ${b.on === 'person' ? 'part' : 'stop'}" aria-hidden="true"></span>${code(b.title)}</h3><p>${code(b.why)}</p><p class="holds">Holds ${esc(holdsWords(b.holds))}${b.products.length ? `: ${b.products.map((s) => `<button type="button" class="linklike" data-product="${esc(s)}">${esc(s)}</button>`).join(', ')}` : ''}.</p><p class="act"><a class="btn${i === 0 ? ' primary' : ' quiet'}" href="${esc(b.href)}">${code(b.action)}</a></p>${from([b.src])}</div></li>`;

export function pullPanel(m: Mission): string {
  return `<section class="sheet" aria-labelledby="h-pull" data-tab="Pull first" data-count="${m.bottlenecks.length}"><h2 id="h-pull">What to pull first</h2><p class="muted">Computed from the records: everything waiting is grouped by what holds it, and ranked by the work each holds. Each comes with the one action that clears it.</p>${m.bottlenecks.length ? `<ol class="pulls">${m.bottlenecks.map(pullRow).join('')}</ol>` : '<p>Nothing in the records is waiting.</p>'}${asOf(m)}</section>`;
}

export function flowPanel(m: Mission, now: number): string {
  const rows = m.stations.map((s) => `<tr${s.bottleneck ? ' class="hot"' : ''}><th scope="row"><a href="${esc(s.href)}">${esc(s.label)}</a></th><td><span class="lp ${LAMP[s.state].cls}" aria-hidden="true"></span>${esc(stationWords(s))}</td><td class="num">${s.wip}${s.examples ? ` <span class="muted small">+${s.examples} example${s.examples === 1 ? '' : 's'}</span>` : ''}</td><td>${s.waitingOn.map((w) => `${w.count} on ${w.on === 'seat' ? 'a model seat' : w.on === 'person' ? 'a person' : w.on === 'check' ? 'a check' : 'a gap'}`).join(', ') || '—'}</td><td class="num">${s.oldest ? esc(ageOf(s.oldest, now)) : '—'}</td></tr>`).join('');
  const prods = m.products.filter((p) => !p.example).map((p) => `<tr><th scope="row"><button type="button" class="linklike" data-product="${esc(p.slug)}">${esc(p.name)}</button>${p.browser ? ' <span class="muted small">this browser</span>' : ''}<div class="muted small">${esc(p.title)}</div></th><td>${esc(m.stations.find((s) => s.key === p.station)?.label ?? p.station)}</td><td><span class="lp ${LAMP[p.state].cls}" aria-hidden="true"></span>${LAMP[p.state].word}</td><td>${p.waits[0] ? code(p.waits[0].what) : '—'}</td><td class="num">${esc(ageOf(p.since, now))}</td></tr>`).join('');
  const srcs = m.products.flatMap((p) => p.waits.map((w) => w.src));
  return `<section class="sheet" aria-labelledby="h-flow" data-tab="Flow" data-count="${m.products.filter((p) => !p.example).length}"><h2 id="h-flow">Where everything is</h2><div class="tablewrap"><table class="grid"><caption>Each station: what is in work there, what it waits on, and the age of the oldest item.</caption><thead><tr><th scope="col">Station</th><th scope="col">State</th><th scope="col" class="num">In work</th><th scope="col">Waiting on</th><th scope="col" class="num">Oldest</th></tr></thead><tbody>${rows}</tbody></table></div>
<div class="tablewrap"><table class="grid"><caption>Each product: the station its records reach, and the first thing it waits on.</caption><thead><tr><th scope="col">Product</th><th scope="col">Station</th><th scope="col">State</th><th scope="col">Waiting on</th><th scope="col" class="num">Waiting for</th></tr></thead><tbody>${prods}</tbody></table></div>
${m.crew.queue && !m.focus ? `<p>The night crew holds ${plural(m.crew.queue, 'work order')} (oldest raised ${esc(ageOf(m.crew.oldest, now))} ago), ${n(m.crew.done)} accepted, ${plural(m.crew.shifts, 'shift')} logged; ${m.crew.blocked ? 'it is waiting on model seats.' : 'it is working.'}</p>${from([m.crew.src])}` : ''}${from(srcs)}${asOf(m)}</section>`;
}

const plate = (g: string) => `<span class="grade g-${esc(g.replace(/[^A-F]/g, '') || 'x')}">${esc(g)}</span>`;

export function qualityPanel(m: Mission): string {
  const ps = m.quality.products.map((p) => {
    const jr = p.journeys ? p.journeys.implemented / Math.max(1, p.journeys.total) : null;
    return `<article class="qcard"><h3><button type="button" class="linklike" data-product="${esc(p.slug)}">${esc(p.name)}</button></h3>
<div class="insts">${p.overall ? `<figure class="inst"><div class="plates">${plate(p.overall)}</div><figcaption><span class="il">Review, overall</span><span class="iv">${p.panel.map((r) => `${esc(r.name)} ${esc(r.grade)}`).join(', ')}</span></figcaption></figure>` : `<figure class="inst"><div class="plates"><span class="grade g-x">?</span></div><figcaption><span class="il">Review</span><span class="iv">no workspace to walk</span></figcaption></figure>`}
${gauge(p.acceptance, 'Floor acceptance', p.attempts ? `${Math.round((p.acceptance ?? 0) * 100)}% of ${plural(p.attempts, 'attempt')}` : 'no order run')}
${gauge(jr, 'Journeys implemented', p.journeys ? `${n(p.journeys.implemented)} of ${n(p.journeys.total)}` : 'none recorded')}</div>
<ul class="facts">${p.stops !== null ? `<li>Stops in the walk: ${n(p.stops)}</li>` : ''}${p.edges.length ? `<li>Maturity-loop edges: ${p.edges.map((e) => `${n(e.count)} ${esc(e.kind)}`).join(', ')}</li>` : p.overall ? '<li>Maturity-loop edges: none</li>' : ''}${p.refusals.length ? p.refusals.map((r) => `<li class="bad">Refused, and not yet accepted: ${plural(r.orders.length, 'order')} on <code>${esc(r.command)}</code></li>`).join('') : p.attempts ? '<li>No order stands refused</li>' : ''}${p.gaps ? `<li>Floor gaps: ${n(p.gaps.open)} open, ${n(p.gaps.fixed)} fixed in the factory</li>` : ''}</ul>${from(p.srcs)}</article>`;
  });
  const b = m.quality.blocks;
  const max = 100;
  const bars = b.weakest.map((x) => `<li><span class="bn">${esc(x.block)}</span><span class="bar" aria-hidden="true"><i style="width:${((x.score / max) * 100).toFixed(1)}%"></i></span><span class="bv">${x.score.toFixed(1)}%, ${plural(x.survived, 'survivor')}</span></li>`).join('');
  return `<section class="sheet" aria-labelledby="h-quality" data-tab="Quality"><h2 id="h-quality">Is it good</h2><div class="qcards">${ps.join('')}</div>${m.focus ? '' : `<h3>Block gauges, weakest first</h3><p class="muted">Mutation score of each block’s tests: planted defects caught. ${n(b.certified)} of ${n(b.total)} certified (every planted defect caught); median ${b.median === null ? 'not measured' : `${b.median.toFixed(1)}%`}.</p><ol class="bars">${bars}</ol>${from([{ label: 'certificates', path: 'intent/eval/mutation' }])}`}${asOf(m)}</section>`;
}

export function costPanel(m: Mission): string {
  const c = m.cost;
  const seats = c.seats.map((s) => `<li class="seat${s.live ? ' live' : ''}${s.configured ? '' : ' empty'}"><span class="lp ${s.live ? 'go' : 'off'}" aria-hidden="true"></span><strong>${esc(s.seat)}</strong><span>${s.models.length ? s.models.map((x, i) => `<span class="chip-m${i ? ' alt' : ''}">${esc(x.key)} <span class="muted small">${esc(x.family)}, $${x.in}/$${x.out} per M</span></span>`).join('') : '<span class="muted">no model</span>'}</span><span class="small">${s.live ? `${plural(s.calls, 'call')} recorded` : s.configured ? 'no call recorded' : 'not configured'}</span></li>`).join('');
  return `<section class="sheet" aria-labelledby="h-cost" data-tab="Cost" data-count="${c.live}/${c.configured}"><h2 id="h-cost">What it costs</h2><div class="insts">${dial(c.spentToday, Math.max(c.dailyUSD * 1.5, c.spentToday, 0.01), c.dailyUSD, 'Spend today against the ceiling', `${usd(c.spentToday)} of ${usd(c.dailyUSD)} a day${c.signed ? ', signed' : ', the default ceiling'}`)}${dial(c.spentAll, Math.max(c.dailyUSD * 30, c.spentAll, 0.01), null, 'Spend recorded, in all', `${usd(c.spentAll)}${m.focus ? '' : `, and ${usd(c.crewSpent)} by the night crew`}`)}</div>
${c.byRole.length ? `<ul class="facts">${c.byRole.map((r) => `<li>${esc(r.role)}: ${usd(r.usd)}</li>`).join('')}</ul>` : '<p>No spend is recorded: no seat has made a call.</p>'}
<h3>The seats</h3><p class="muted">${c.live} of ${c.configured} configured seats live. A seat is live only when a call to one of its models is recorded; the first model listed is the one that sits.</p><ul class="rack">${seats}</ul>${from([{ label: 'seats', path: 'intent/catalog/models.json' }, ...(m.products.some((p) => p.browser) ? [] : [{ label: 'spend', path: 'intent/factory/walks' }])])}${asOf(m)}</section>`;
}

/** A lever drawn in its slot: a handle on a range, a switch, a selector, or a plate of settings. */
export function leverDrawing(l: Lever): string {
  const c = l.control;
  if (c.kind === 'range') {
    const f = (v: number) => (c.max === c.min ? 0 : Math.max(0, Math.min(1, (v - c.min) / (c.max - c.min))));
    const y = 86 - f(c.value) * 72;
    const mark = c.mark === undefined ? '' : `<line class="markr" x1="14" x2="46" y1="${(86 - f(c.mark) * 72).toFixed(1)}" y2="${(86 - f(c.mark) * 72).toFixed(1)}"/>`;
    return `<svg class="lever" viewBox="0 0 60 100" aria-hidden="true"><rect class="slot" x="26" y="10" width="8" height="80" rx="4"/>${mark}<line class="arm" x1="30" y1="90" x2="30" y2="${y.toFixed(1)}"/><rect class="knob" x="16" y="${(y - 7).toFixed(1)}" width="28" height="14" rx="4"/></svg>`;
  }
  if (c.kind === 'switch') return `<svg class="lever" viewBox="0 0 60 100" aria-hidden="true"><rect class="slot" x="14" y="30" width="32" height="44" rx="6"/><rect class="knob${c.on ? ' on' : ''}" x="18" y="${c.on ? 34 : 52}" width="24" height="18" rx="4"/><text x="30" y="24" text-anchor="middle" class="lt">${c.on === null ? 'unset' : c.on ? 'on' : 'off'}</text></svg>`;
  if (c.kind === 'choice') {
    const i = c.options.indexOf(c.value);
    const a = Math.PI * (0.85 - (0.7 * i) / Math.max(1, c.options.length - 1));
    return `<svg class="lever" viewBox="0 0 60 100" aria-hidden="true"><circle class="slot" cx="30" cy="58" r="20"/>${c.options.map((_, k) => { const b = Math.PI * (0.85 - (0.7 * k) / Math.max(1, c.options.length - 1)); return `<circle class="${k === i ? 'pos on' : 'pos'}" cx="${(30 + 27 * Math.cos(b)).toFixed(1)}" cy="${(58 - 27 * Math.sin(b)).toFixed(1)}" r="3"/>`; }).join('')}<line class="arm" x1="30" y1="58" x2="${(30 + 17 * Math.cos(a)).toFixed(1)}" y2="${(58 - 17 * Math.sin(a)).toFixed(1)}"/><circle class="knob" cx="30" cy="58" r="6"/></svg>`;
  }
  return `<svg class="lever" viewBox="0 0 60 100" aria-hidden="true"><rect class="slot" x="8" y="18" width="44" height="64" rx="3"/>${c.items.slice(0, 6).map((_, k) => `<line class="arm thin" x1="14" x2="46" y1="${28 + k * 9}" y2="${28 + k * 9}"/>`).join('')}</svg>`;
}

export function leversPanel(m: Mission): string {
  const rows = m.levers.map((l) => `<li class="lv ${l.owner}"><div class="lvd">${leverDrawing(l)}</div><div><h3>${esc(l.label)}${l.owner === 'person' ? ' <span class="lock">yours to change</span>' : ''}</h3><p class="set"><strong>${code(l.setting)}</strong></p>${l.control.kind === 'list' && l.control.items.length > 1 ? `<ul class="small">${l.control.items.map((x) => `<li>${code(x)}</li>`).join('')}</ul>` : ''}<p>${code(l.changes)}</p><p class="small"><strong>${l.owner === 'person' ? 'How you set it' : 'How it is set'}:</strong> ${code(l.how)} Lives in <a href="${esc(hrefOf(l.home.path))}"><code>${esc(l.home.path)}</code></a>.</p><p class="small muted">${l.readBy.length ? `Read by ${l.readBy.map((f) => `<a href="${esc(hrefOf(f))}"><code>${esc(f)}</code></a>`).join(', ')}.` : 'Nothing reads it yet: setting it changes nothing until its loop reads it.'}</p></div></li>`).join('');
  return `<section class="sheet" aria-labelledby="h-levers" data-tab="Levers" data-count="${m.levers.length}"><h2 id="h-levers">The levers</h2><p class="muted">The big controls, at their current setting. A person’s levers are shown here and set only where they live, with your key; the rest are ordinary config the plant reads.</p><ul class="levers">${rows}</ul></section>`;
}
