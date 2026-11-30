/**
 * The live plant: the line drawn as the factory itself, seen from the mezzanine like the plant page. Each station is
 * a cell on the floor with its andon lamp lit by state; each product is a crate standing at the station its records
 * reach; the orders a station holds are stacked beside it; the belts run only where the records show work moving, and
 * stop, hatched red, into a station that is blocked; the bottleneck glows. The night crew's shop stands beside the line
 * with its own stack. Every shape here is a reading: nothing is drawn that a record does not show.
 *
 * Pure: it returns markup, so the page and the tests draw the same thing. The page moves crates between stations when
 * the records change, and the text equivalent beside it says the same in words.
 */
import type { Mission, ProductView, State, StationView } from './mission-data.ts';

export type Layout = 'wide' | 'tall';

const U = 15;
/** Screen-aligned placement: a runs right, b runs down, on the iso floor. */
const P = (x: number, y: number, z = 0): [number, number] => [(x - y) * U, ((x + y) * U) / 2 - z * U];
const fromAB = (a: number, b: number) => ({ x: a + b, y: -a + b });
const pts = (q: readonly (readonly [number, number, number])[]) => q.map(([x, y, z]) => P(x, y, z).map((v) => v.toFixed(1)).join(',')).join(' ');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const LAMP: Record<State, { cls: string; sym: string; word: string }> = {
  working: { cls: 'go', sym: '▶', word: 'working' },
  waiting: { cls: 'part', sym: '‖', word: 'waiting' },
  blocked: { cls: 'stop', sym: '■', word: 'blocked' },
  idle: { cls: 'off', sym: '○', word: 'idle' },
};

function box(x: number, y: number, z: number, w: number, d: number, h: number, cls: string, extra = ''): string {
  const t = pts([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]]);
  const l = pts([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]]);
  const r = pts([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]]);
  return `<g class="${cls}"${extra}><polygon class="f t" points="${t}"/><polygon class="f l" points="${l}"/><polygon class="f r" points="${r}"/></g>`;
}
const flat = (x: number, y: number, w: number, d: number, cls: string, z = 0) => `<polygon class="${cls}" points="${pts([[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]])}"/>`;

/** Where each station stands on the floor, in a row on a laptop and down the screen on a phone. */
export function placeOf(i: number, layout: Layout): { x: number; y: number } {
  return layout === 'wide' ? fromAB(i * 6, (i % 2) * 1.6) : fromAB((i % 2) * 3.4, i * 5.4);
}

const MACHINE: Record<string, (x: number, y: number) => string> = {
  intent: (x, y) => box(x + 0.5, y + 0.5, 0, 1.6, 1.1, 0.55, 'desk') + box(x + 0.7, y + 0.6, 0.55, 1.2, 0.1, 0.7, 'scr'),
  research: (x, y) => box(x + 0.5, y + 0.4, 0, 0.5, 1.8, 1.5, 'steel') + box(x + 1.2, y + 0.6, 0, 1, 1, 0.55, 'desk'),
  design: (x, y) => box(x + 0.4, y + 0.4, 0, 1.8, 1.2, 0.6, 'desk') + box(x + 0.6, y + 0.6, 0.6, 1.4, 0.8, 0.05, 'glass'),
  process: (x, y) => box(x + 0.4, y + 0.4, 0, 1.9, 1.5, 0.35, 'granite') + box(x + 0.6, y + 0.6, 0.35, 0.3, 0.3, 0.9, 'yel') + box(x + 1.8, y + 0.6, 0.35, 0.3, 0.3, 0.9, 'yel') + box(x + 0.6, y + 0.6, 1.25, 1.5, 0.3, 0.15, 'yel'),
  factory: (x, y) => box(x + 0.4, y + 0.4, 0, 2, 1.4, 1.1, 'steel') + box(x + 0.6, y + 0.6, 1.1, 1.6, 1, 0.3, 'yel'),
  qa: (x, y) => box(x + 0.4, y + 0.5, 0, 2, 1.3, 0.4, 'granite') + box(x + 0.5, y + 0.5, 0.4, 0.3, 0.3, 1.5, 'steel') + box(x + 2, y + 0.5, 0.4, 0.3, 0.3, 1.5, 'steel') + box(x + 0.5, y + 0.5, 1.9, 1.8, 0.3, 0.25, 'yel'),
  shipping: (x, y) => box(x + 0.4, y + 0.4, 0, 1.8, 1.2, 0.7, 'desk') + box(x + 0.8, y + 0.6, 0.7, 0.9, 0.8, 0.6, 'crate'),
  fleet: (x, y) => box(x + 1.4, y + 0.3, 0, 0.35, 0.35, 2.4, 'steel') + box(x + 0.3, y + 1.2, 0, 1, 1, 0.8, 'wall'),
};

/** A crate for each product at a station, front of the cell; the one in focus is marked. */
function crate(p: ProductView, x: number, y: number, k: number): string {
  const cx = x + 2.3 - (k % 2) * 1.1;
  const cy = y + 2.3;
  const z = Math.floor(k / 2) * 0.8;
  const [tx, ty] = P(cx + 0.4, cy + 0.4, z + 0.8);
  return `<g class="token ${LAMP[p.state].cls}" data-token="${esc(p.slug)}" style="--tx:0px;--ty:0px">${box(cx, cy, z, 0.8, 0.8, 0.75, `crate${p.browser ? ' mine' : ''}`)}<text class="tk" x="${tx.toFixed(1)}" y="${(ty - 8).toFixed(1)}" text-anchor="middle">${esc(p.name)}</text></g>`;
}

/** A stack of small crates for orders held, a few drawn and the rest counted. */
function stack(x: number, y: number, n: number, word: string, blocked: boolean): string {
  if (n <= 0) return '';
  const drawn = Math.min(9, Math.max(1, Math.ceil(Math.log10(n + 1) * 3)));
  let out = '';
  for (let i = 0; i < drawn; i++) out += box(x + (i % 3) * 0.42, y, Math.floor(i / 3) * 0.36, 0.38, 0.38, 0.34, blocked ? 'redc' : 'crate');
  const [tx, ty] = P(x + 0.6, y, Math.ceil(drawn / 3) * 0.36 + 0.4);
  return `<g class="stack"><title>${n.toLocaleString('en-US')} ${word}</title>${out}<text class="sk" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle">${n.toLocaleString('en-US')} ${esc(word)}</text></g>`;
}

export interface Drawn {
  readonly svg: string;
  /** Where each station's crates stand, in screen units, so the page can move a crate from one to another. */
  readonly at: Readonly<Record<string, readonly [number, number]>>;
}

/** The plant, drawn. `still` drops every motion; the same states show by shape, colour and words. */
export function plantSvg(m: Mission, layout: Layout, still: boolean): Drawn {
  const S = m.stations;
  const places = S.map((_, i) => placeOf(i, layout));
  const parts: string[] = [];
  const belts: string[] = [];
  const at: Record<string, [number, number]> = {};
  const CELL = 3.4;
  // Belts first, under the cells: from each station's out side to the next one's in side.
  for (let i = 0; i < S.length - 1; i++) {
    const a = places[i]!;
    const b = places[i + 1]!;
    const into = S[i + 1]!;
    const stopped = into.state === 'blocked';
    const running = !stopped && (S[i]!.state === 'working' || into.state === 'working');
    const [x1, y1] = P(a.x + CELL / 2, a.y + CELL / 2, 0.02);
    const [x2, y2] = P(b.x + CELL / 2, b.y + CELL / 2, 0.02);
    const packets = running && !still ? [0, 1, 2].map((k) => `<circle class="packet" r="3.5" style="--x1:${x1.toFixed(1)}px;--y1:${y1.toFixed(1)}px;--x2:${x2.toFixed(1)}px;--y2:${y2.toFixed(1)}px;animation-delay:${(-k * 0.9).toFixed(1)}s"/>`).join('') : '';
    belts.push(packets);
    belts.push(`<line class="belt-bed" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/><line class="belt ${stopped ? 'stopped' : running ? 'running' : 'still'}${still ? '' : ' anim'}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`);
  }
  S.forEach((s, i) => {
    const { x, y } = places[i]!;
    const l = LAMP[s.state];
    const glow = s.bottleneck ? `<ellipse class="glow${still ? '' : ' anim'}" cx="${P(x + CELL / 2, y + CELL / 2)[0].toFixed(1)}" cy="${P(x + CELL / 2, y + CELL / 2)[1].toFixed(1)}" rx="${(CELL * U * 1.25).toFixed(1)}" ry="${(CELL * U * 0.7).toFixed(1)}"/>` : '';
    const machine = (MACHINE[s.key] ?? MACHINE['factory']!)(x, y);
    const [px, py] = P(x + 0.2, y + 0.2, 2.6);
    const [bx, by] = P(x + 0.2, y + 0.2, 0);
    const lamp = `<line class="post" x1="${bx.toFixed(1)}" y1="${by.toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}"/>${s.state === 'idle' ? '' : `<circle class="bloom ${l.cls}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="12" filter="url(#mc-bloom)"/>`}<circle class="halo ${l.cls}${s.state === 'blocked' && !still ? ' blink' : ''}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="9"/><circle class="lampc ${l.cls}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5.5"/>`;
    const crates = m.products.filter((p) => p.station === s.key);
    const tokens = crates.filter((p) => !p.example).map((p, k) => crate(p, x, y, k)).join('');
    const exampleStack = s.examples ? stack(x + 0.2, y + 2.6, s.examples, s.examples === 1 ? 'example' : 'examples', false) : '';
    const orders = m.products.filter((p) => p.station === s.key && p.orders).reduce((a, p) => a + Math.max(0, (p.orders!.planned ?? 0) - p.orders!.accepted), 0);
    const orderStack = orders ? stack(x + 2.4, y + 0.3, orders, 'orders', s.state === 'blocked') : '';
    const [lx, ly] = P(x + CELL, y + CELL, 0);
    const plate = `<g class="plate"><rect x="${(lx - 78).toFixed(1)}" y="${(ly + 4).toFixed(1)}" width="156" height="38" rx="4"/><text class="pl" x="${lx.toFixed(1)}" y="${(ly + 19).toFixed(1)}" text-anchor="middle">${esc(s.label)}</text><text class="ps ${l.cls}" x="${lx.toFixed(1)}" y="${(ly + 35).toFixed(1)}" text-anchor="middle">${l.sym} ${s.wip ? `${s.wip} in work` : l.word}${s.wip && s.state !== 'working' ? `, ${l.word}` : ''}</text></g>`;
    const barrier = s.state === 'blocked' ? box(x - 0.15, y + CELL / 2 - 0.9, 0, 0.12, 1.8, 0.7, 'barrier') : '';
    at[s.key] = P(x + 2.7, y + 2.7, 0);
    parts.push(`<g class="cell ${l.cls}${s.bottleneck ? ' hot' : ''}" data-station="${esc(s.key)}">${glow}${flat(x, y, CELL, CELL, 'slab')}${barrier}${machine}${orderStack}${exampleStack}${lamp}${tokens}${plate}</g>`);
  });
  // The night crew's shop beside the line: its queue waits on the same seats.
  const mid = Math.floor((S.length - 1) / 2);
  const shop = layout === 'wide' ? fromAB(mid * 6 + 0.6, 6.6) : fromAB(7.4, S.length * 2.2);
  const crewLamp = LAMP[m.crew.queue === 0 ? 'idle' : m.crew.blocked ? 'blocked' : 'working'];
  const [sx, sy] = P(shop.x + 2.2, shop.y + 2.2, 0);
  const shopG = m.focus
    ? ''
    : `<g class="cell shop ${crewLamp.cls}" data-station="maintenance">${flat(shop.x, shop.y, 3, 2.6, 'slab')}${box(shop.x + 0.2, shop.y + 0.2, 0, 0.7, 0.5, 1.1, 'redc')}${box(shop.x + 1.0, shop.y + 0.2, 0, 0.7, 0.5, 1.1, 'redc')}${stack(shop.x + 1.3, shop.y + 1.4, m.crew.queue, 'work orders', m.crew.blocked)}<g class="plate"><rect x="${(sx - 70).toFixed(1)}" y="${(sy + 4).toFixed(1)}" width="140" height="38" rx="4"/><text class="pl" x="${sx.toFixed(1)}" y="${(sy + 19).toFixed(1)}" text-anchor="middle">Night crew</text><text class="ps ${crewLamp.cls}" x="${sx.toFixed(1)}" y="${(sy + 35).toFixed(1)}" text-anchor="middle">${crewLamp.sym} ${m.crew.blocked ? 'blocked' : crewLamp.word}</text></g></g>`;
  // The view box fits what is drawn, with room for the plates and lamps.
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of [...places, ...(m.focus ? [] : [shop])])
    for (const [dx, dy] of [[0, 0], [CELL, 0], [0, CELL], [CELL, CELL]] as const) {
      const [a, b] = P(p.x + dx, p.y + dy);
      xs.push(a);
      ys.push(b);
    }
  const x0 = Math.min(...xs) - 80;
  const x1 = Math.max(...xs) + 80;
  const y0 = Math.min(...ys) - 70;
  const y1 = Math.max(...ys) + 52;
  const svg = `<svg class="plant ${layout}" viewBox="${x0.toFixed(0)} ${y0.toFixed(0)} ${(x1 - x0).toFixed(0)} ${(y1 - y0).toFixed(0)}" role="img" aria-labelledby="pv-title pv-desc"><title id="pv-title">${m.focus ? `The line, for ${esc(m.products[0]?.name ?? m.focus)} alone` : 'The line, every product'}</title><desc id="pv-desc">${esc(describe(m))}</desc><defs><filter id="mc-bloom" x="-200%" y="-200%" width="500%" height="500%"><feGaussianBlur stdDeviation="5"/></filter><pattern id="mc-grid" width="${2 * U}" height="${U}" patternUnits="userSpaceOnUse"><path d="M0 ${U / 2} L${U} 0 L${2 * U} ${U / 2} L${U} ${U} Z" class="gridline"/></pattern></defs><rect class="floor" x="${x0.toFixed(0)}" y="${y0.toFixed(0)}" width="${(x1 - x0).toFixed(0)}" height="${(y1 - y0).toFixed(0)}"/><g class="belts">${belts.join('')}</g>${shopG}${parts.join('')}</svg>`;
  return { svg, at };
}

/** The drawing in one paragraph, for a screen reader and for anyone who reads before they look. */
export function describe(m: Mission): string {
  const busy = m.stations.filter((s) => s.wip);
  const top = m.bottlenecks[0];
  return `${busy.length ? busy.map((s) => `${s.label}: ${s.products.filter((p) => !p.startsWith('example-')).map((p) => m.products.find((x) => x.slug === p)?.name ?? p).join(', ')}, ${LAMP[s.state].word}`).join('. ') : 'No product is at any station'}.${top ? ` The bottleneck: ${top.title}.` : ''}`;
}

/** A station's lamp and words, for the list that says what the drawing shows. */
export const stationWords = (s: StationView): string => `${LAMP[s.state].word}${s.wip ? `, ${s.wip} in work` : ''}${s.bottleneck ? ', the bottleneck' : ''}`;
