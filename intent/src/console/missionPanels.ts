/**
 * Mission control's panels: where it is stuck, the flow, quality, cost and the levers, each drawn as an instrument on
 * the plant's wall (dials, gauges, a seat rack, levers in their slots) with its words and its source beside it.
 * Pure: markup from the computed overview.
 */
import { ageOf, hrefOf, type BlockUse, type Bottleneck, type Detail, type Holds, type Lever, type Mission, type Src } from './mission-data.ts';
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

// ---------------------------------------------------------------- the board and one product

/** One big figure on the board: the number counts up on arrival (not with reduced motion); the words say what it is. */
const tile = (value: number, of: number | null, label: string, tone: 'go' | 'part' | 'stop' | 'off', note: string) =>
  `<li class="tile ${tone}"><span class="tv" aria-hidden="true"><span class="cnt" data-to="${value}">${n(value)}</span>${of === null ? '' : `<span class="of">/${n(of)}</span>`}</span><span class="sr">${n(value)}${of === null ? '' : ` of ${n(of)}`}</span><span class="tl">${esc(label)}</span><span class="tn">${esc(note)}</span></li>`;

/** The board over the line: the figures that say whether the plant is moving, each computed from the records. */
export function board(m: Mission): string {
  const real = m.products.filter((p) => !p.example);
  const planned = real.reduce((a, p) => a + (p.orders?.planned ?? 0), 0);
  const accepted = real.reduce((a, p) => a + (p.orders?.accepted ?? 0), 0);
  const refused = real.reduce((a, p) => a + (p.orders?.refusals.reduce((x, r) => x + r.orders.length, 0) ?? 0), 0);
  const q = m.quality.products;
  const jt = q.reduce((a, p) => a + (p.journeys?.total ?? 0), 0);
  const ji = q.reduce((a, p) => a + (p.journeys?.implemented ?? 0), 0);
  const gaps = q.reduce((a, p) => a + (p.gaps?.open ?? 0), 0);
  const fixed = q.reduce((a, p) => a + (p.gaps?.fixed ?? 0), 0);
  const blocked = real.filter((p) => p.state === 'blocked').length;
  const tiles = [
    tile(real.length, null, m.focus ? 'Product' : 'Products on the line', blocked ? 'stop' : 'go', blocked ? `${n(blocked)} blocked` : 'none blocked'),
    tile(accepted, planned || null, 'Floor orders accepted', planned && accepted === planned ? 'go' : refused ? 'stop' : 'part', refused ? `${plural(refused, 'order')} refused now` : planned ? 'none refused' : 'no orders planned'),
    tile(ji, jt || null, 'Journeys implemented', jt && ji === jt ? 'go' : 'part', jt ? 'QA walks only what is built' : 'none recorded'),
    tile(gaps, null, 'Open floor gaps', gaps ? 'part' : 'go', `${n(fixed)} fixed in the factory`),
    tile(m.cost.live, m.cost.configured, 'Model seats live', m.cost.live ? 'go' : 'stop', m.cost.live ? 'calls recorded' : 'no call recorded'),
    ...(m.focus ? [] : [tile(m.crew.queue, null, 'Night-crew work orders', m.crew.blocked && m.crew.queue ? 'stop' : 'part', `${n(m.crew.done)} accepted`)]),
  ];
  return `<ul class="board" aria-label="The plant in figures">${tiles.join('')}</ul>`;
}

const STATE_WORD = { accepted: 'accepted', refused: 'refused', waiting: 'waiting for a builder' } as const;

/** One product opened up: its walk, every floor order on the wall, the log, the blocks it builds from, its gaps and its intake. */
export function productPanel(d: Detail, now: number): string {
  const w = d.walk;
  const grades = w
    ? `<div class="gradeset"><figure class="inst"><div class="plates">${plate(w.overall)}</div><figcaption><span class="il">The walk, overall</span><span class="iv">${n(w.stops)} stop${w.stops === 1 ? '' : 's'}, ${plural(w.edges.length, 'friction edge')}</span></figcaption></figure><ul class="gl">${[...w.panel, ...w.people].map((g) => `<li>${plate(g.grade)}<span>${esc(g.name)}</span></li>`).join('')}</ul></div>${from([w.src])}`
    : '<p>No workspace to walk: the walk grades nothing it cannot read.</p>';
  const o = d.orders;
  const wall = o
    ? `<div class="wallkey" aria-hidden="true"><span><i class="oc accepted"></i>accepted ${n(o.counts.accepted)}</span><span><i class="oc refused"></i>refused ${n(o.counts.refused)}</span><span><i class="oc waiting"></i>waiting ${n(o.counts.waiting)}</span></div>
<div class="wall" role="img" aria-label="${esc(`${o.counts.accepted} orders accepted, ${o.counts.refused} refused, ${o.counts.waiting} waiting for a builder, by kind: ${o.kinds.map((k) => `${k.kind} ${k.orders.length}`).join(', ')}`)}">${o.kinds.map((k) => `<div class="wrow"><span class="wk">${esc(k.kind)} <span class="muted">${n(k.orders.length)}</span></span><span class="cells">${k.orders.map((x) => `<i class="oc ${x.state}" title="${esc(`${x.id}: ${x.part} (${STATE_WORD[x.state]}${x.failed ? ` on ${x.failed}` : ''})`)}"></i>`).join('')}</span></div>`).join('')}</div>
${o.kinds.some((k) => k.orders.some((x) => x.state !== 'waiting')) ? `<div class="tablewrap"><table class="grid"><caption>Orders the floor has run, and where each stands now.</caption><thead><tr><th scope="col">Order</th><th scope="col">Part</th><th scope="col">State</th></tr></thead><tbody>${o.kinds.flatMap((k) => k.orders.filter((x) => x.state !== 'waiting')).map((x) => `<tr><th scope="row"><code>${esc(x.id)}</code></th><td>${esc(x.part)}</td><td><span class="lp ${x.state === 'accepted' ? 'go' : 'stop'}" aria-hidden="true"></span>${STATE_WORD[x.state]}${x.failed ? ` on <code>${esc(x.failed)}</code>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}${from([o.src])}`
    : '<p>No floor orders are planned for it.</p>';
  const log = d.log.length
    ? `<ol class="flog">${d.log.map((e) => `<li class="${e.accepted ? 'ok' : 'no'}"><span class="lp ${e.accepted ? 'go' : 'stop'}" aria-hidden="true"></span><time datetime="${esc(e.at)}">${esc(new Date(e.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}</time> <code>${esc(e.order)}</code> ${e.accepted ? 'accepted' : `refused on <code>${esc(e.failed ?? 'not recorded')}</code>`} <span class="muted small">${esc(ageOf(e.at, now))} ago</span></li>`).join('')}</ol>${d.logSrc ? from([d.logSrc]) : ''}`
    : '<p>The floor has run nothing for it yet.</p>';
  const certified = d.blocks.filter((b) => b.score === 100 && b.survived === 0).length;
  const blockRow = (b: Detail['blocks'][number]) => `<li><span class="bn">${esc(b.block)}</span><span class="bar" aria-hidden="true"><i class="${b.score === 100 && b.survived === 0 ? 'full' : ''}" style="width:${(b.score ?? 0).toFixed(1)}%"></i></span><span class="bv">${b.score === null ? 'not measured' : `${b.score.toFixed(1)}%${b.survived ? `, ${plural(b.survived, 'survivor')}` : ', certified'}`}; ${plural(b.orders, 'order')}</span></li>`;
  const blocks = d.blocks.length
    ? `<p class="muted">${plural(d.blocks.length, 'library block')} the orders build from, most used first; ${n(certified)} certified (every planted defect caught). The bar is the block’s mutation score.</p><ol class="bars">${d.blocks.slice(0, 16).map(blockRow).join('')}</ol>${d.blocks.length > 16 ? `<details class="words"><summary>The other ${n(d.blocks.length - 16)}</summary><ol class="bars">${d.blocks.slice(16).map(blockRow).join('')}</ol></details>` : ''}${from([{ label: 'certificates', path: 'intent/eval/mutation' }])}`
    : '<p>No order names a library block.</p>';
  const g = d.gaps;
  const gaps = g
    ? `<div class="gapcols"><div><h4>Open <span class="muted">${n(g.open.length)}</span></h4><ul class="gaps open">${g.open.map((x) => `<li><strong>${esc(x.order)}</strong>${x.missing ? `: ${esc(x.missing)}` : ''}</li>`).join('') || '<li>None</li>'}</ul></div><div><h4>Fixed in the factory <span class="muted">${n(g.fixed.length)}</span></h4><ul class="gaps fixed">${g.fixed.map((x) => `<li><strong>${esc(x.order)}</strong>${x.missing ? `: ${esc(x.missing)}` : ''}</li>`).join('') || '<li>None</li>'}</ul></div></div>${from([g.src])}`
    : '<p>No floor gaps are recorded for it.</p>';
  const it = d.intake;
  const intake = it
    ? `<p><strong>${esc(it.title)}</strong>${it.for ? `, for ${esc(it.for)}` : ''}. <a href="${esc(it.page)}">Open the intake page</a>.</p><p>${it.reply ? `<span class="lp go" aria-hidden="true"></span>Reply received ${esc(new Date(it.reply.receivedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}, with ${plural(it.reply.files, 'file')}, applied to the workspace.` : '<span class="lp part" aria-hidden="true"></span>No reply applied to the workspace yet: replies wait in the receiver until <code>intent intake apply</code> brings them in.'}</p><ol class="bars stacked">${it.sections.map((x) => `<li><span class="bn">${esc(x.title)}<span class="muted small"> ${esc(x.who)}</span></span><span class="bar" aria-hidden="true"><i class="full" style="width:${x.items ? ((x.answered / x.items) * 100).toFixed(1) : 0}%"></i></span><span class="bv">${n(x.answered)} of ${plural(x.items, 'question')} answered</span></li>`).join('')}</ol>${from([it.src, ...(it.replySrc ? [it.replySrc] : [])])}`
    : '<p>No intake has been put to anyone for it.</p>';
  const j = d.journeys;
  return `<section class="sheet prod" aria-labelledby="h-prod" data-tab="${esc(d.name)}" data-count="${o ? `${o.counts.accepted}/${o.kinds.reduce((a, k) => a + k.orders.length, 0)}` : ''}"><h2 id="h-prod">${esc(d.name)}, opened up</h2>
<div class="pgrid">
<section class="pcard wide" aria-labelledby="h-p-walk"><h3 id="h-p-walk">The walk</h3>${grades}</section>
<section class="pcard wide" aria-labelledby="h-p-orders"><h3 id="h-p-orders">Floor orders</h3>${d.planned !== null && o && d.planned !== o.kinds.reduce((a, k) => a + k.orders.length, 0) ? `<p class="note">The routing the floor holds plans ${plural(d.planned, 'order')}; the workspace as it stands now plans ${plural(o.kinds.reduce((a, k) => a + k.orders.length, 0), 'order')}, shown here. Planning the floor again brings the two together.</p>` : ''}${wall}</section>
<section class="pcard" aria-labelledby="h-p-j"><h3 id="h-p-j">Journeys</h3>${gauge(j ? j.implemented / Math.max(1, j.total) : null, 'Implemented', j ? `${n(j.implemented)} of ${n(j.total)}` : 'none recorded')}${j ? from([j.src]) : ''}</section>
<section class="pcard" aria-labelledby="h-p-log"><h3 id="h-p-log">Floor log</h3>${log}</section>
<section class="pcard" aria-labelledby="h-p-intake"><h3 id="h-p-intake">Intake</h3>${intake}</section>
<section class="pcard wide" aria-labelledby="h-p-gaps"><h3 id="h-p-gaps">Floor gaps</h3>${gaps}</section>
<section class="pcard wide" aria-labelledby="h-p-blocks"><h3 id="h-p-blocks">Blocks used</h3>${blocks}</section>
</div></section>`;
}

// ---------------------------------------------------------------- block use: the headline

/** A ring: share of a whole, with the figure in the middle. */
function ring(value: number, total: number, big: string, small: string, cls: string): string {
  const R = 52;
  const c = 2 * Math.PI * R;
  const a = total ? Math.max(0, Math.min(1, value / total)) : 0;
  return `<svg class="ring ${cls}" viewBox="0 0 132 132" aria-hidden="true"><circle class="rt" cx="66" cy="66" r="${R}"/><circle class="rf" cx="66" cy="66" r="${R}" stroke-dasharray="${(c * a).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 66 66)"/><text x="66" y="66" text-anchor="middle" class="rb">${esc(big)}</text><text x="66" y="88" text-anchor="middle" class="rs">${esc(small)}</text></svg>`;
}

/** The mutation trend, a day a point: the median score and the blocks certified. */
function trendChart(t: BlockUse['trend']): string {
  if (t.length < 2) return `<p class="muted small">${t.length ? `One day of certificates (${esc(t[0]!.day)}): a trend needs two.` : 'No certificates in the last fortnight.'}</p>`;
  const W = 260;
  const H = 90;
  const x = (i: number) => 14 + (i * (W - 28)) / (t.length - 1);
  const yM = (v: number) => H - 14 - ((v - 50) / 50) * (H - 28);
  const maxC = Math.max(1, ...t.map((d) => d.certified));
  const yC = (v: number) => H - 14 - (v / maxC) * (H - 28);
  const path = (f: (d: BlockUse['trend'][number]) => number) => t.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${f(d).toFixed(1)}`).join(' ');
  return `<svg class="trend" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path class="tm" d="${path((d) => yM(d.median ?? 50))}"/><path class="tc" d="${path((d) => yC(d.certified))}"/>${t.map((d, i) => `<circle class="tmd" cx="${x(i).toFixed(1)}" cy="${yM(d.median ?? 50).toFixed(1)}" r="3"/><circle class="tcd" cx="${x(i).toFixed(1)}" cy="${yC(d.certified).toFixed(1)}" r="3"/>`).join('')}<text x="14" y="${H - 1}" class="tx">${esc(t[0]!.day.slice(5))}</text><text x="${W - 14}" y="${H - 1}" text-anchor="end" class="tx">${esc(t.at(-1)!.day.slice(5))}</text></svg>
<table class="sr"><caption>Mutation trend by day</caption><thead><tr><th>Day</th><th>Blocks measured</th><th>Certified</th><th>Median score</th></tr></thead><tbody>${t.map((d) => `<tr><td>${esc(d.day)}</td><td>${n(d.measured)}</td><td>${n(d.certified)}</td><td>${d.median === null ? 'none' : `${d.median.toFixed(1)}%`}</td></tr>`).join('')}</tbody></table>`;
}

const SEG = [
  ['stock', 'Library block, as is'],
  ['modify', 'Library block, extended'],
  ['catalogued', 'Catalogued, to make once'],
  ['made', 'Made by hand'],
] as const;

/** One product's bill as a bar: how much comes from blocks and how much is made by hand. */
function bomBar(c: BlockUse['lines'], label: string): string {
  const total = c.stock + c.modify + c.catalogued + c.made;
  if (!total) return '';
  return `<span class="bom" role="img" aria-label="${esc(`${label}: ${SEG.map(([k, w]) => `${c[k]} ${w.toLowerCase()}`).join(', ')}`)}">${SEG.map(([k, w]) => (c[k] ? `<i class="sg ${k}" style="flex:${c[k]}" title="${esc(`${w}: ${c[k]}`)}"><b>${n(c[k])}</b></i>` : '')).join('')}</span>`;
}

/** Block use, the headline: the first lever anyone sees, for the fleet or for one product. */
export function blockPanel(m: Mission): string {
  const b = m.blockUse;
  const lines = b.lines.stock + b.lines.modify + b.lines.catalogued + b.lines.made;
  const fromBlocks = b.lines.stock + b.lines.modify;
  const bad = b.covered.length > 0;
  const trendLast = b.trend.at(-1);
  const trendFirst = b.trend[0];
  const delta = trendLast && trendFirst && b.trend.length > 1 && trendLast.median !== null && trendFirst.median !== null ? trendLast.median - trendFirst.median : null;
  const tiles = [
    `<li class="bt ${bad ? 'stop' : 'go'}"><span class="btv">${n(b.covered.length)}</span><span class="btl">Hand-made parts a block already covers</span><span class="btn2">${bad ? 'should be zero: use the block' : 'zero, as it should be'}</span></li>`,
    `<li class="bt"><span class="btv">${n(b.lines.made)}</span><span class="btl">Parts made by hand</span><span class="btn2">${lines ? `${Math.round((b.lines.made / lines) * 100)}% of ${plural(lines, 'part')} on the bill` : 'no bill worked out'}</span></li>`,
    `<li class="bt"><span class="btv">${n(b.extended.length)}</span><span class="btl">Blocks extended this week</span><span class="btn2">${n(b.added.length)} made new this week</span></li>`,
    `<li class="bt ${b.certified === b.measured && b.measured ? 'go' : 'part'}"><span class="btv">${n(b.certified)}<span class="of">/${n(b.measured)}</span></span><span class="btl">Blocks certified by mutation</span><span class="btn2">median ${b.median === null ? 'not measured' : `${b.median.toFixed(1)}%`}${delta === null ? '' : `, ${delta >= 0 ? 'up' : 'down'} ${Math.abs(delta).toFixed(1)} points in ${plural(b.trend.length, 'day')}`}</span></li>`,
  ];
  const rows = m.focus
    ? ''
    : `<ul class="boms">${b.products.map((p) => `<li class="${p.covered ? 'red' : ''}"><button type="button" class="linklike" data-product="${esc(p.slug)}">${esc(p.name)}</button>${bomBar(p.counts, p.name)}<span class="small">${n(p.used)} blocks${p.covered ? ` <strong class="flag">${n(p.covered)} covered by a block</strong>` : ''}</span></li>`).join('')}</ul>`;
  const covered = bad ? `<div class="covered" role="alert"><h3>Made by hand, though a block covers it</h3><ul>${b.covered.map((c) => `<li><strong>${esc(c.product)}</strong>: ${esc(c.part)}: the <code>${esc(c.block)}</code> block answers “${esc(c.answer)}”.</li>`).join('')}</ul></div>` : '';
  const made = b.made.length
    ? `<details class="words made"><summary>The ${plural(b.made.length, 'part')} made by hand, and why each exists</summary><ol>${b.made.map((x) => `<li>${m.focus ? '' : `<strong>${esc(x.product)}</strong>: `}${esc(x.part)}<span class="why">${x.why.map(esc).join('; ')}</span></li>`).join('')}</ol></details>`
    : '';
  return `<div class="bv-head"><h2 id="h-blocks">Block use${m.focus ? `, ${esc(m.products[0]?.name ?? '')}` : ', the whole fleet'}</h2><p class="muted">The core of the factory: every part a library block, built, tested and held to a mutation floor, instead of made by hand.</p></div>
<div class="bvgrid">
<div class="rings">${ring(b.used, b.catalogued, n(b.used), `of ${n(b.catalogued)}`, 'used')}<p class="rl">Blocks used, of catalogued<span class="sr">: ${n(b.used)} of ${n(b.catalogued)} catalogued</span></p>${ring(fromBlocks, lines, lines ? `${Math.round((fromBlocks / lines) * 100)}%` : '—', 'from blocks', 'share')}<p class="rl">Parts from blocks<span class="sr">: ${n(fromBlocks)} of ${n(lines)}</span></p></div>
<ul class="btiles">${tiles.join('')}</ul>
<figure class="trendbox"><figcaption><span class="il">Mutation, by day</span> <span class="key"><i class="km"></i>median score <i class="kc"></i>blocks certified</span></figcaption>${trendChart(b.trend)}</figure>
</div>
${m.focus && lines ? `<div class="onebom">${bomBar(b.lines, m.products[0]?.name ?? '')}</div>` : ''}
<p class="bomkey" aria-hidden="true">${SEG.map(([k, w]) => `<span><i class="sg ${k}"></i>${esc(w)}</span>`).join('')}</p>
${rows}${covered}${made}${from(b.srcs)}`;
}
