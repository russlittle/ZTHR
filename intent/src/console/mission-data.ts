/**
 * Mission control's overview, computed from the factory's own records. The site build gathers the records once
 * (tools/mission-records.ts) and publishes them as /mission/mission.json; the page computes everything from them with
 * these functions, for the whole fleet or for one product, so the roll-up and a product's own view are the same
 * arithmetic over the same records and can never disagree.
 *
 * Nothing here is typed in: a station a product has reached is the furthest one whose evidence exists, what it waits
 * on is the first thing its records show missing, and every figure carries the file it came from.
 */
import { DEFAULT_LEVERS, ROUNDS, rank, type Levers } from '../levers.ts';

export const GH = 'https://github.com/russlittle/ZTHR/blob/main/';
export const hrefOf = (path: string): string => (/^(https?:)?\//.test(path) ? path : `${GH}${path}`);

/** A record a figure was read from: a path from the repository root, or a page on the site. */
export interface Src {
  readonly label: string;
  readonly path: string;
}

export interface StationDef {
  readonly key: string;
  readonly label: string;
  readonly page: string;
}

export interface FloorEntry {
  readonly order: string;
  readonly accepted: boolean;
  readonly failed: string | null;
  readonly at: string;
}

export interface Gap {
  readonly order: string;
  readonly missing: string;
}

export interface OrderIn {
  readonly id: string;
  readonly kind: string;
  readonly part: string;
  readonly blocks: readonly string[];
}

export interface Grade {
  readonly name: string;
  readonly grade: string;
}

/** One product as its records show it. Every part is null when its records are not there. */
export interface ProductIn {
  readonly slug: string;
  readonly name: string;
  readonly title: string;
  /** A built-in example of the studio's, not a product the plant is building. */
  readonly example?: boolean;
  /** Read from this browser's studio, not from the repository. */
  readonly browser?: boolean;
  readonly intent: null | { readonly readings: number; readonly families: readonly string[]; readonly questions: number; readonly signed: boolean; readonly revisions: number; readonly since: string | null; readonly src: Src };
  readonly walk: null | { readonly overall: string; readonly panel: readonly Grade[]; readonly people: readonly Grade[]; readonly stops: number; readonly edges: readonly { readonly kind: string; readonly sides: readonly string[] }[]; readonly src: Src };
  readonly research: null | { readonly brief: boolean; readonly src: Src };
  readonly floor: null | { readonly planned: number | null; readonly kinds: Readonly<Record<string, number>>; readonly log: readonly FloorEntry[]; readonly src: Src; readonly logSrc: Src | null };
  readonly journeys: null | { readonly total: number; readonly implemented: number; readonly src: Src };
  readonly qa: null | { readonly reference: string | null; readonly steps: number; readonly tests: number; readonly since: string | null; readonly src: Src };
  readonly release: null | { readonly releases: number; readonly served: string | null; readonly since: string | null; readonly src: Src };
  readonly inService: boolean;
  readonly gaps: null | { readonly open: readonly Gap[]; readonly fixed: number; readonly fixedItems?: readonly Gap[]; readonly src: Src };
  /** The floor orders, each with the library blocks it builds from. */
  readonly orders?: null | { readonly list: readonly OrderIn[]; readonly src: Src };
  /** The bill of materials, from the manifest: blocks used, parts made by hand and why, and hand-made parts a block already answers. */
  readonly library?: null | {
    readonly counts: { readonly stock: number; readonly modify: number; readonly catalogued: number; readonly made: number };
    readonly used: readonly string[];
    readonly made: readonly { readonly part: string; readonly why: readonly string[] }[];
    readonly covered: readonly { readonly part: string; readonly block: string; readonly answer: string }[];
    readonly src: Src;
  };
  /** The intake put to the institution, by section, and the reply applied to the workspace. */
  readonly intake?: null | {
    readonly title: string;
    readonly for: string | null;
    readonly page: string;
    readonly sections: readonly { readonly title: string; readonly who: string; readonly items: number; readonly answered: number }[];
    readonly reply: null | { readonly receivedAt: string; readonly files: number };
    readonly src: Src;
    readonly replySrc: Src | null;
  };
  readonly spend: readonly { readonly usd: number; readonly at: string; readonly role: string; readonly model: string }[];
  /** The latest time any of its records was written. */
  readonly lastActivity: string | null;
}

export interface Call {
  readonly role: string;
  readonly family: string;
  readonly model?: string;
  readonly at: string;
}

export interface Records {
  readonly schema: 'zthr-mission/1';
  readonly builtAt: string;
  readonly revision: string | null;
  readonly stations: readonly StationDef[];
  readonly products: readonly ProductIn[];
  /** The night crew's work: the mutation queue and what it has done. */
  readonly crew: { readonly queue: number; readonly oldest: string | null; readonly done: number; readonly shifts: number; readonly spentUSD: number; readonly runner: boolean; readonly src: Src };
  readonly blocks: readonly { readonly block: string; readonly score: number | null; readonly survived: number }[];
  readonly plan: { readonly seats: Readonly<Record<string, readonly string[]>>; readonly models: Readonly<Record<string, { readonly provider: string; readonly family: string; readonly price: { readonly in: number; readonly out: number } }>>; readonly checked: string; readonly src: Src };
  /** Every model call a seat is recorded making, from the agents' ledgers, the spend records and the crew's results. */
  readonly calls: readonly Call[];
  readonly budget: { readonly dailyUSD: number; readonly caseUSD: number; readonly signedBy: string | null; readonly src: Src };
  readonly autonomy: { readonly classII: boolean | null; readonly personActs: readonly string[]; readonly people: number; readonly src: Src };
  readonly stopLine: { readonly branches: readonly { readonly branch: string; readonly stopOn: readonly string[]; readonly required: readonly string[] }[]; readonly src: Src };
  readonly levers: { readonly levers: Levers; readonly problems: readonly string[]; readonly found: boolean };
  readonly readers: Readonly<Record<string, readonly string[]>>;
  /** The block library: catalogued, built, changed this week, and the mutation trend by day. */
  readonly library?: {
    readonly catalogued: number;
    readonly built: number;
    readonly extended: readonly string[];
    readonly added: readonly string[];
    readonly trend: readonly { readonly day: string; readonly measured: number; readonly certified: number; readonly median: number | null }[];
    readonly src: Src;
    readonly trendSrc: Src;
  };
}

// ---------------------------------------------------------------- what is computed

export type WaitOn = 'person' | 'seat' | 'check' | 'gap';
export type State = 'working' | 'waiting' | 'blocked' | 'idle';

export interface Holds {
  readonly products: number;
  readonly orders: number;
  readonly workOrders: number;
  readonly journeys: number;
}

export interface Wait {
  readonly on: WaitOn;
  /** What causes it, the same for every product it holds, so the bottlenecks can add them up. */
  readonly cause: string;
  readonly what: string;
  readonly blocked: boolean;
  readonly holds: Holds;
  readonly since: string | null;
  readonly src: Src;
}

export interface ProductView {
  readonly slug: string;
  readonly name: string;
  readonly title: string;
  readonly example: boolean;
  readonly browser: boolean;
  readonly station: string;
  readonly reached: readonly string[];
  readonly state: State;
  readonly waits: readonly Wait[];
  readonly since: string | null;
  readonly orders: { readonly planned: number | null; readonly accepted: number; readonly attempts: number; readonly refused: number; readonly rate: number | null; readonly refusals: readonly { readonly command: string; readonly orders: readonly string[] }[] } | null;
  readonly priority: number;
}

export interface StationView {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly products: readonly string[];
  readonly examples: number;
  readonly wip: number;
  readonly state: State;
  readonly waitingOn: readonly { readonly on: WaitOn; readonly count: number }[];
  readonly oldest: string | null;
  readonly bottleneck: boolean;
}

export interface Bottleneck {
  readonly cause: string;
  readonly title: string;
  readonly why: string;
  readonly action: string;
  readonly href: string;
  readonly on: WaitOn;
  readonly products: readonly string[];
  readonly stations: readonly string[];
  readonly holds: Holds;
  readonly weight: number;
  readonly src: Src;
}

export interface Quality {
  readonly products: readonly {
    readonly slug: string;
    readonly name: string;
    readonly overall: string | null;
    readonly panel: readonly Grade[];
    readonly people: readonly Grade[];
    readonly stops: number | null;
    readonly edges: readonly { readonly kind: string; readonly count: number }[];
    readonly acceptance: number | null;
    readonly attempts: number;
    readonly refusals: readonly { readonly command: string; readonly orders: readonly string[] }[];
    readonly journeys: { readonly implemented: number; readonly total: number } | null;
    readonly gaps: { readonly open: number; readonly fixed: number } | null;
    readonly srcs: readonly Src[];
  }[];
  readonly blocks: { readonly total: number; readonly certified: number; readonly median: number | null; readonly weakest: readonly { readonly block: string; readonly score: number; readonly survived: number }[] };
}

export interface Seat {
  readonly seat: string;
  readonly models: readonly { readonly key: string; readonly family: string; readonly provider: string; readonly in: number; readonly out: number }[];
  readonly configured: boolean;
  readonly live: boolean;
  readonly calls: number;
}

export interface Cost {
  readonly dailyUSD: number;
  readonly caseUSD: number;
  readonly signed: boolean;
  readonly spentToday: number;
  readonly spentAll: number;
  readonly byRole: readonly { readonly role: string; readonly usd: number }[];
  readonly seats: readonly Seat[];
  readonly configured: number;
  readonly live: number;
  readonly crewSpent: number;
}

export interface Lever {
  readonly key: string;
  readonly label: string;
  readonly setting: string;
  /** A number on a range, a switch, a choice, or a list: what the dial or lever is drawn to. */
  readonly control: { readonly kind: 'range'; readonly value: number; readonly min: number; readonly max: number; readonly unit: string; readonly mark?: number } | { readonly kind: 'switch'; readonly on: boolean | null } | { readonly kind: 'choice'; readonly value: string; readonly options: readonly string[] } | { readonly kind: 'list'; readonly items: readonly string[] };
  readonly changes: string;
  readonly owner: 'person' | 'config';
  readonly home: Src;
  readonly how: string;
  readonly readBy: readonly string[];
}

export interface BlockUse {
  readonly catalogued: number;
  readonly built: number;
  /** Distinct library blocks the products in view build from. */
  readonly used: number;
  readonly lines: { readonly stock: number; readonly modify: number; readonly catalogued: number; readonly made: number };
  readonly products: readonly { readonly slug: string; readonly name: string; readonly counts: { readonly stock: number; readonly modify: number; readonly catalogued: number; readonly made: number }; readonly used: number; readonly covered: number }[];
  readonly made: readonly { readonly product: string; readonly part: string; readonly why: readonly string[] }[];
  readonly covered: readonly { readonly product: string; readonly part: string; readonly block: string; readonly answer: string }[];
  readonly extended: readonly string[];
  readonly added: readonly string[];
  readonly measured: number;
  readonly certified: number;
  readonly median: number | null;
  readonly trend: NonNullable<Records['library']>['trend'];
  readonly srcs: readonly Src[];
}

/** Block use: the core of the factory. Blocks used against catalogued, parts made by hand and why, parts a block already covers. */
export function blockUseOf(r: Records, ps: readonly ProductView[], q: Quality): BlockUse {
  const ins = ps.filter((p) => !p.example).map((v) => r.products.find((x) => x.slug === v.slug)!).filter((p) => p.library);
  const zero = { stock: 0, modify: 0, catalogued: 0, made: 0 };
  const lines = ins.reduce((a, p) => ({ stock: a.stock + p.library!.counts.stock, modify: a.modify + p.library!.counts.modify, catalogued: a.catalogued + p.library!.counts.catalogued, made: a.made + p.library!.counts.made }), zero);
  const lib = r.library;
  return {
    catalogued: lib?.catalogued ?? 0,
    built: lib?.built ?? 0,
    used: new Set(ins.flatMap((p) => p.library!.used)).size,
    lines,
    products: ins.map((p) => ({ slug: p.slug, name: p.name, counts: p.library!.counts, used: p.library!.used.length, covered: p.library!.covered.length })),
    made: ins.flatMap((p) => p.library!.made.map((m) => ({ product: p.name, ...m }))),
    covered: ins.flatMap((p) => p.library!.covered.map((c) => ({ product: p.name, ...c }))),
    extended: lib?.extended ?? [],
    added: lib?.added ?? [],
    measured: r.blocks.filter((b) => b.score !== null).length,
    certified: q.blocks.certified,
    median: q.blocks.median,
    trend: lib?.trend ?? [],
    srcs: [...(lib ? [lib.src] : []), ...ins.map((p) => p.library!.src), ...(lib ? [lib.trendSrc] : [])],
  };
}

export interface Mission {
  readonly builtAt: string;
  readonly revision: string | null;
  readonly focus: string | null;
  readonly stations: readonly StationView[];
  readonly products: readonly ProductView[];
  readonly bottlenecks: readonly Bottleneck[];
  readonly quality: Quality;
  readonly cost: Cost;
  readonly levers: readonly Lever[];
  readonly crew: Records['crew'] & { readonly blocked: boolean };
  readonly blockUse: BlockUse;
}

const NONE: Holds = { products: 0, orders: 0, workOrders: 0, journeys: 0 };
const weightOf = (h: Holds) => h.products * 10 + h.orders + h.workOrders / 100 + h.journeys;
const plus = (a: Holds, b: Holds): Holds => ({ products: a.products + b.products, orders: a.orders + b.orders, workOrders: a.workOrders + b.workOrders, journeys: a.journeys + b.journeys });
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The seats that have a recorded call to a model of a family the plan seats them with. */
export function liveSeats(r: Pick<Records, 'plan' | 'calls'>): Set<string> {
  const out = new Set<string>();
  for (const [seat, keys] of Object.entries(r.plan.seats)) {
    const fams = new Set(keys.map((k) => r.plan.models[k]?.family).filter(Boolean));
    if (r.calls.some((c) => c.role === seat && fams.has(c.family))) out.add(seat);
  }
  return out;
}

/** The orders a floor log shows accepted, and the ones whose latest attempt was refused, with the command that refused. */
export function floorOf(log: readonly FloorEntry[]): { accepted: Set<string>; refusedNow: Map<string, string> } {
  const accepted = new Set<string>();
  const last = new Map<string, FloorEntry>();
  for (const e of [...log].sort((a, b) => a.at.localeCompare(b.at))) {
    last.set(e.order, e);
    if (e.accepted) accepted.add(e.order);
  }
  const refusedNow = new Map<string, string>();
  for (const [o, e] of last) if (!e.accepted && !accepted.has(o)) refusedNow.set(o, e.failed ?? 'not recorded');
  return { accepted, refusedNow };
}

/** The furthest station a product's records reach, among the stations the plant has, and the ones it passed. */
export function reachOf(p: ProductIn, stations: readonly StationDef[]): string[] {
  const has: Record<string, boolean> = {
    intent: !!p.intent,
    research: !!p.research?.brief,
    design: !!p.intent?.signed,
    process: !!p.floor,
    factory: !!p.floor && p.floor.log.length > 0,
    qa: !!p.qa,
    shipping: !!p.release && (p.release.releases > 0 || !!p.release.served),
    fleet: p.inService,
  };
  const keys = stations.map((s) => s.key);
  let far = -1;
  keys.forEach((k, i) => {
    if (has[k]) far = i;
  });
  return keys.slice(0, Math.max(far, 0) + 1);
}

/** What a product waits on, worst first. */
export function waitsOf(p: ProductIn, live: Set<string>): Wait[] {
  const w: Wait[] = [];
  const seatLive = (s: string) => live.has(s);
  const h = (x: Partial<Holds>): Holds => ({ ...NONE, ...x });
  if (p.intent && !p.intent.signed) {
    const fams = new Set(p.intent.families).size;
    if (fams < 2)
      w.push({ on: 'seat', cause: 'reading', blocked: !seatLive('reader'), what: `${p.name}: the intent is read by ${plural(fams, 'model family', 'model families')}; signing needs two, compared field by field`, holds: h({ products: 1 }), since: p.intent.since, src: p.intent.src });
    else if (p.intent.questions > 0) w.push({ on: 'person', cause: 'questions', blocked: false, what: `${p.name}: ${plural(p.intent.questions, 'question')} only the holder can answer`, holds: h({ products: 1 }), since: p.intent.since, src: p.intent.src });
    else w.push({ on: 'person', cause: 'sign', blocked: false, what: `${p.name}: ready for the holder to sign as what they mean`, holds: h({ products: 1 }), since: p.intent.since, src: p.intent.src });
  }
  if (p.floor) {
    const { accepted, refusedNow } = floorOf(p.floor.log);
    const byCmd = new Map<string, string[]>();
    for (const [o, c] of refusedNow) byCmd.set(c, [...(byCmd.get(c) ?? []), o]);
    for (const [c, os] of byCmd) w.push({ on: 'check', cause: `refused:${c}`, blocked: true, what: `${p.name}: ${plural(os.length, 'order')} refused on \`${c}\``, holds: h({ orders: os.length }), since: [...p.floor.log].filter((e) => os.includes(e.order)).map((e) => e.at).sort()[0] ?? null, src: p.floor.logSrc ?? p.floor.src });
    const pending = p.floor.planned === null ? 0 : Math.max(0, p.floor.planned - accepted.size - refusedNow.size);
    const firstAt = [...p.floor.log].map((e) => e.at).sort()[0] ?? null;
    if (pending) w.push({ on: 'seat', cause: seatLive('builder') ? 'builder' : 'cloud', blocked: !seatLive('builder'), what: `${p.name}: ${plural(pending, 'floor order')} waiting for a builder`, holds: h({ orders: pending }), since: firstAt, src: p.floor.src });
  }
  if (p.library?.covered.length)
    w.push({ on: 'check', cause: 'covered', blocked: true, what: `${p.name}: ${plural(p.library.covered.length, 'hand-made part')} a library block already answers (${[...new Set(p.library.covered.map((c) => c.block))].join(', ')})`, holds: h({ products: 1 }), since: null, src: p.library.src });
  if (p.journeys && p.journeys.implemented < p.journeys.total)
    w.push({ on: 'check', cause: 'journeys', blocked: false, what: `${p.name}: ${p.journeys.implemented} of ${p.journeys.total} journeys implemented; QA runs only what is implemented`, holds: h({ journeys: p.journeys.total - p.journeys.implemented }), since: null, src: p.journeys.src });
  if (p.gaps && p.gaps.open.length) w.push({ on: 'gap', cause: 'gaps', blocked: false, what: `${p.name}: ${plural(p.gaps.open.length, 'open floor gap')}, where an order alone was not enough`, holds: h({ orders: 0 }), since: null, src: p.gaps.src });
  if (p.qa && !p.release) w.push({ on: 'check', cause: 'first-article', blocked: false, what: `${p.name}: at first article against ${p.qa.reference ?? 'its reference'} (${plural(p.qa.steps, 'scripted step')}); no pass is recorded in the repository`, holds: h({ products: 1 }), since: p.qa.since, src: p.qa.src });
  if (p.release && p.release.releases === 0) w.push({ on: 'person', cause: 'release', blocked: false, what: `${p.name}: served${p.release.served ? ` at ${p.release.served}` : ''}, with no signed release recorded`, holds: h({ products: 1 }), since: p.release.since, src: p.release.src });
  const order: WaitOn[] = ['seat', 'check', 'person', 'gap'];
  return w.sort((a, b) => Number(b.blocked) - Number(a.blocked) || order.indexOf(a.on) - order.indexOf(b.on));
}

const DAY = 86_400_000;

export function productView(p: ProductIn, r: Records, live: Set<string>, now: number): ProductView {
  const reached = reachOf(p, r.stations);
  const waits = waitsOf(p, live);
  const recent = p.lastActivity !== null && now - Date.parse(p.lastActivity) < DAY;
  const state: State = waits.some((x) => x.blocked) ? 'blocked' : waits.length ? 'waiting' : recent ? 'working' : 'idle';
  const fl = p.floor ? floorOf(p.floor.log) : null;
  const refusals = p.floor ? [...new Map([...fl!.refusedNow].reduce((m, [o, c]) => m.set(c, [...(m.get(c) ?? []), o]), new Map<string, string[]>()))].map(([command, orders]) => ({ command, orders })) : [];
  const since = waits.map((x) => x.since).filter((x): x is string => !!x).sort()[0] ?? p.lastActivity;
  return {
    slug: p.slug,
    name: p.name,
    title: p.title,
    example: !!p.example,
    browser: !!p.browser,
    station: reached.at(-1) ?? r.stations[0]?.key ?? 'intent',
    reached,
    state,
    waits,
    since,
    orders: p.floor ? { planned: p.floor.planned, accepted: fl!.accepted.size, attempts: p.floor.log.length, refused: p.floor.log.filter((e) => !e.accepted).length, rate: p.floor.log.length ? p.floor.log.filter((e) => e.accepted).length / p.floor.log.length : null, refusals } : null,
    priority: rank(r.levers.levers, p.slug),
  };
}

const worst = (xs: readonly State[]): State => (xs.includes('blocked') ? 'blocked' : xs.includes('waiting') ? 'waiting' : xs.includes('working') ? 'working' : 'idle');

export function stationsOf(r: Records, ps: readonly ProductView[], top: Bottleneck | undefined): StationView[] {
  return r.stations.map((s) => {
    const here = ps.filter((p) => p.station === s.key);
    const real = here.filter((p) => !p.example);
    const on = new Map<WaitOn, number>();
    for (const p of real) {
      const first = p.waits[0];
      if (first) on.set(first.on, (on.get(first.on) ?? 0) + 1);
    }
    const oldest = real.map((p) => p.since).filter((x): x is string => !!x).sort()[0] ?? null;
    return {
      key: s.key,
      label: s.label,
      href: `/${s.page}`,
      products: here.map((p) => p.slug),
      examples: here.length - real.length,
      wip: real.length,
      state: worst(real.map((p) => p.state)),
      waitingOn: [...on].map(([k, count]) => ({ on: k, count })),
      oldest,
      bottleneck: !!top && top.stations.includes(s.key),
    };
  });
}

const CAUSE: Record<string, (n: number) => { title: string; why: string; action: string; href: string }> = {
  cloud: () => ({ title: 'Model seats have no cloud access', why: 'No seat has a recorded call to a model: not in any workspace’s ledger or spend records, nor in the crew’s results. Orders and work orders wait for a seat that cannot run.', action: 'Run the Cloud Shell setup, then set the four repository variables it prints', href: `${GH}tools/crew/README.md#what-the-owner-runs` }),
  reading: (n) => ({ title: 'Intent not signed: second reading missing', why: `${plural(n, 'product')} read by one model family only; the studio signs only when two families’ readings agree field by field.`, action: 'A second reading by another family: the reader seat (intent agents drive), or a reading added to the workspace', href: '/intent' }),
  builder: (n) => ({ title: 'Floor orders waiting for a builder', why: `${plural(n, 'product')} with floor orders ready and no builder working them.`, action: 'Run the floor: intent floor run --orders <dir> --into <build dir> --worker "<agent>"', href: `${GH}intent/src/floor.ts` }),
  questions: (n) => ({ title: 'Questions only the holder can answer', why: `${plural(n, 'product')} held on answers.`, action: 'Answer them in the Intent studio', href: '/intent' }),
  sign: (n) => ({ title: 'Intent ready to sign', why: `${plural(n, 'product')} wait for the holder’s signature.`, action: 'Review and sign in the Intent studio', href: '/intent' }),
  covered: (n) => ({ title: 'Parts made by hand that a block already covers', why: `${plural(n, 'product')} whose manifest makes a part by hand where a library block, built, tested and held to a mutation floor, already answers it.`, action: 'Use the block: take the part off the custom list in the next revision, or say in the intent why the block does not fit', href: `${GH}intent/src/manifest.ts` }),
  journeys: (n) => ({ title: 'Journeys not yet implemented', why: `${plural(n, 'product')} whose journeys are still skeletons: QA has nothing to walk until each is built.`, action: 'Work the floor orders that carry the journeys', href: '/qa' }),
  gaps: (n) => ({ title: 'Open floor gaps', why: `${plural(n, 'product')} where an order alone was not enough to build.`, action: 'Close each gap in the factory, or in the next revision of the intent', href: '/factory' }),
  'first-article': (n) => ({ title: 'First article not recorded as passed', why: `${plural(n, 'product')} at QA against a reference system, with no recorded pass in the repository.`, action: 'Run the first article and record its result where the plant reads it', href: '/qa' }),
  release: (n) => ({ title: 'No signed release', why: `${plural(n, 'product')} served without a signed release recorded by shipping.`, action: 'Approve and sign a release', href: '/shipping' }),
};

export function bottlenecksOf(ps: readonly ProductView[], crew: Records['crew'] & { blocked: boolean }, focus: string | null): Bottleneck[] {
  const by = new Map<string, { waits: Wait[]; products: Set<string>; stations: Set<string> }>();
  for (const p of ps.filter((x) => !x.example))
    for (const w of p.waits) {
      const g = by.get(w.cause) ?? { waits: [], products: new Set(), stations: new Set() };
      g.waits.push(w);
      g.products.add(p.slug);
      g.stations.add(p.station);
      by.set(w.cause, g);
    }
  // The crew's work orders wait on the same seats when no seat is live: they belong to the fleet, not to one product.
  if (!focus && crew.blocked && crew.queue > 0) {
    const g = by.get('cloud') ?? { waits: [], products: new Set(), stations: new Set() };
    g.waits.push({ on: 'seat', cause: 'cloud', blocked: true, what: `${plural(crew.queue, 'work order')} in the night crew’s queue`, holds: { ...NONE, workOrders: crew.queue }, since: crew.oldest, src: crew.src });
    g.stations.add('maintenance');
    by.set('cloud', g);
  }
  const out: Bottleneck[] = [];
  for (const [cause, g] of by) {
    const holds = g.waits.reduce((a, w) => plus(a, w.holds), NONE);
    const refused = cause.startsWith('refused:');
    const words = refused
      ? { title: `${plural(holds.orders, 'order')} refused on the same acceptance command`, why: `\`${cause.slice(9)}\` exits non-zero, so the floor does not accept the order${holds.orders === 1 ? '' : 's'}.`, action: `Fix what \`${cause.slice(9)}\` checks, then run the order again with intent floor run --only`, href: '/factory' }
      : (CAUSE[cause] ?? (() => ({ title: cause, why: '', action: '', href: '/mission' })))(g.products.size);
    out.push({ cause, ...words, on: g.waits[0]!.on, products: [...g.products], stations: [...g.stations], holds, weight: weightOf(holds), src: g.waits[0]!.src });
  }
  return out.sort((a, b) => b.weight - a.weight || a.cause.localeCompare(b.cause));
}

export function qualityOf(r: Records, ps: readonly ProductView[]): Quality {
  const scored = r.blocks.filter((b): b is { block: string; score: number; survived: number } => b.score !== null);
  const sorted = [...scored].sort((a, b) => a.score - b.score || b.survived - a.survived || a.block.localeCompare(b.block));
  const s = scored.map((b) => b.score).sort((a, b) => a - b);
  const median = s.length ? (s.length % 2 ? s[s.length >> 1]! : (s[(s.length >> 1) - 1]! + s[s.length >> 1]!) / 2) : null;
  return {
    products: ps
      .filter((p) => !p.example)
      .map((v) => {
        const p = r.products.find((x) => x.slug === v.slug)!;
        const kinds = new Map<string, number>();
        for (const e of p.walk?.edges ?? []) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
        return {
          slug: p.slug,
          name: p.name,
          overall: p.walk?.overall ?? null,
          panel: p.walk?.panel ?? [],
          people: p.walk?.people ?? [],
          stops: p.walk ? p.walk.stops : null,
          edges: [...kinds].map(([kind, count]) => ({ kind, count })),
          acceptance: v.orders?.rate ?? null,
          attempts: v.orders?.attempts ?? 0,
          refusals: v.orders?.refusals ?? [],
          journeys: p.journeys ? { implemented: p.journeys.implemented, total: p.journeys.total } : null,
          gaps: p.gaps ? { open: p.gaps.open.length, fixed: p.gaps.fixed } : null,
          srcs: [p.walk?.src, p.floor?.logSrc, p.journeys?.src, p.gaps?.src].filter((x): x is Src => !!x),
        };
      }),
    blocks: { total: r.blocks.length, certified: scored.filter((b) => b.survived === 0 && b.score === 100).length, median, weakest: sorted.slice(0, 12) },
  };
}

export function costOf(r: Records, ps: readonly ProductIn[], now: number, live: Set<string>): Cost {
  const rows = ps.flatMap((p) => p.spend);
  const today = new Date(now).toISOString().slice(0, 10);
  const byRole = new Map<string, number>();
  for (const x of rows) byRole.set(x.role, (byRole.get(x.role) ?? 0) + x.usd);
  const seats: Seat[] = Object.entries(r.plan.seats).map(([seat, keys]) => ({
    seat,
    models: keys.map((k) => ({ key: k, family: r.plan.models[k]?.family ?? 'unknown', provider: r.plan.models[k]?.provider ?? 'unknown', in: r.plan.models[k]?.price.in ?? 0, out: r.plan.models[k]?.price.out ?? 0 })),
    configured: keys.length > 0,
    live: live.has(seat),
    calls: r.calls.filter((c) => c.role === seat).length,
  }));
  const round = (x: number) => Number(x.toFixed(4));
  return {
    dailyUSD: r.budget.dailyUSD,
    caseUSD: r.budget.caseUSD,
    signed: r.budget.signedBy !== null,
    spentToday: round(rows.filter((x) => x.at.startsWith(today)).reduce((a, x) => a + x.usd, 0)),
    spentAll: round(rows.reduce((a, x) => a + x.usd, 0)),
    byRole: [...byRole].map(([role, usd]) => ({ role, usd: round(usd) })).sort((a, b) => b.usd - a.usd),
    seats,
    configured: seats.filter((s) => s.configured).length,
    live: seats.filter((s) => s.live).length,
    crewSpent: r.crew.spentUSD,
  };
}

export function leversOf(r: Records, c: Cost): Lever[] {
  const L = r.levers.levers;
  const file = { label: 'levers.json', path: 'intent/factory/levers.json' };
  const read = (k: string) => r.readers[k] ?? [];
  const first = (s: string) => r.plan.seats[s]?.[0] ?? 'nobody';
  const main = r.stopLine.branches.find((b) => b.branch === 'main') ?? r.stopLine.branches[0];
  return [
    { key: 'budget', label: 'Daily budget', setting: `$${r.budget.dailyUSD.toFixed(2)} a day, $${r.budget.caseUSD.toFixed(2)} a case${r.budget.signedBy ? `, signed by ${r.budget.signedBy}` : ', the default: no ceiling is signed'}`, control: { kind: 'range', value: c.spentToday, mark: r.budget.dailyUSD, min: 0, max: Math.max(r.budget.dailyUSD * 1.5, c.spentToday, 1), unit: 'USD today' }, changes: 'Where every seat stops spending. At the ceiling the agenda pauses; nothing is skipped, it waits.', owner: 'person', home: r.budget.src, how: 'Yours to change: intent agents budget --workspace <ws> --by <you> --daily <usd> --signature act.sig. Anyone may lower it in agents/budget.json; only your signed act raises it.', readBy: ['intent/src/agents/cost.ts'] },
    { key: 'seats', label: 'Model in each seat', setting: Object.keys(r.plan.seats).filter((s) => r.plan.seats[s]!.length).map((s) => `${s}: ${first(s)}`).join('; '), control: { kind: 'list', items: Object.keys(r.plan.seats).filter((s) => r.plan.seats[s]!.length).map((s) => `${s}: ${first(s)}`) }, changes: 'Cost against quality: each seat runs the first model listed that fits, the cheapest that does its job; the fixture judges the work, not the model.', owner: 'config', home: r.plan.src, how: 'Reorder seats.<seat> in intent/catalog/models.json; the first model listed sits.', readBy: ['intent/src/agents/cost.ts'] },
    { key: 'stop', label: 'Stop the line', setting: main ? `${main.branch} stops on ${main.stopOn.join(', ') || 'nothing'}` : 'not recorded', control: { kind: 'list', items: r.stopLine.branches.map((b) => `${b.branch}: ${b.stopOn.join(', ') || 'none'}`) }, changes: 'A red check named here stops new work on its branch until a commit names the fix (Fixes-red).', owner: 'person', home: r.stopLine.src, how: 'Yours to change: stop_on for the branch in control/live-rules.json.', readBy: ['intent/tools/stop-line.ts'] },
    { key: 'checks', label: 'Required checks', setting: main ? `${main.branch}: ${main.required.length} required (${main.required.join(', ')})` : 'not recorded', control: { kind: 'list', items: r.stopLine.branches.map((b) => `${b.branch}: ${b.required.length ? b.required.join(', ') : 'none'}`) }, changes: 'What must pass before a change merges.', owner: 'person', home: r.stopLine.src, how: 'Yours to change: required_checks in control/live-rules.json, then the branch rules on GitHub to match.', readBy: ['intent/tools/live-rules.ts'] },
    { key: 'autonomy', label: 'Autonomy', setting: `${r.autonomy.classII === null ? 'Class II revisions: not delegated (no signed act)' : r.autonomy.classII ? 'Class II revisions delegated to the factory' : 'Class II revisions held for a person'}; a person still does: ${r.autonomy.personActs.join(', ')}`, control: { kind: 'switch', on: r.autonomy.classII }, changes: 'What the factory may decide without asking. Signing, declining, delegating and the budget always need a listed person’s key.', owner: 'person', home: r.autonomy.src, how: 'Yours to change: intent agents delegate --workspace <ws> --by <you> --class-ii on|off --signature act.sig.', readBy: ['intent/src/agents/correct.ts'] },
    { key: 'priority', label: 'Product priority', setting: L.priority.length ? L.priority.join(', then ') : 'none set: products in the order found', control: { kind: 'list', items: [...L.priority] }, changes: 'Which product the plant works first; mission control lists products in this order.', owner: 'config', home: file, how: 'Set priority in intent/factory/levers.json: product slugs, first first.', readBy: read('priority') },
    { key: 'plant', label: 'Seat rounds per drive', setting: `${L.plant.rounds} rounds`, control: { kind: 'range', value: L.plant.rounds, min: ROUNDS.plant[0], max: ROUNDS.plant[1], unit: 'rounds' }, changes: 'How many rounds of waking the seats one drive of a workspace runs before it stops.', owner: 'config', home: file, how: `Set plant.rounds in intent/factory/levers.json (${ROUNDS.plant[0]} to ${ROUNDS.plant[1]}); --rounds on the command overrides it.`, readBy: read('plant') },
    { key: 'maturityLoop', label: 'Maturity loop', setting: L.maturityLoop.on ? `on, ${L.maturityLoop.rounds} rounds a walk` : 'off', control: { kind: 'range', value: L.maturityLoop.on ? L.maturityLoop.rounds : 0, min: 0, max: ROUNDS.maturityLoop[1], unit: 'rounds' }, changes: 'Walks a design taking every default and reports the friction edges; off, intent walk does nothing.', owner: 'config', home: file, how: 'Set maturityLoop.on and maturityLoop.rounds in intent/factory/levers.json.', readBy: read('maturityLoop') },
    { key: 'gapLoop', label: 'Gap loop', setting: L.gapLoop.on ? `on, ${L.gapLoop.rounds} rounds before a person` : 'off', control: { kind: 'range', value: L.gapLoop.on ? L.gapLoop.rounds : 0, min: 0, max: ROUNDS.gapLoop[1], unit: 'rounds' }, changes: 'What the floor finds missing goes back as the next revision of the intent, for this many rounds before a person decides.', owner: 'config', home: file, how: 'Set gapLoop.on and gapLoop.rounds in intent/factory/levers.json.', readBy: read('gapLoop') },
    { key: 'research', label: 'R&D depth', setting: L.research.depth, control: { kind: 'choice', value: L.research.depth, options: ['quick', 'standard', 'deep'] }, changes: 'How far R&D looks for standards, governing bodies and peers before it hands on the research brief.', owner: 'config', home: file, how: 'Set research.depth in intent/factory/levers.json: quick, standard or deep.', readBy: read('research') },
  ];
}

/** The overview: the whole fleet, or one product when `focus` names it. Unknown focus is the fleet. */
export function missionOf(r: Records, focus: string | null = null, now = Date.parse(r.builtAt)): Mission {
  const live = liveSeats(r);
  const known = focus && r.products.some((p) => p.slug === focus) ? focus : null;
  const all = r.products.map((p) => productView(p, r, live, now)).sort((a, b) => Number(a.example) - Number(b.example) || a.priority - b.priority || a.name.localeCompare(b.name));
  const ps = known ? all.filter((p) => p.slug === known) : all;
  const crew = { ...r.crew, blocked: live.size === 0 && !r.crew.runner };
  const bottlenecks = bottlenecksOf(ps, crew, known);
  const ins = known ? r.products.filter((p) => p.slug === known) : r.products;
  const cost = costOf(r, ins, now, live);
  const quality = qualityOf(r, ps);
  return { builtAt: r.builtAt, revision: r.revision, focus: known, stations: stationsOf(r, ps, bottlenecks[0]), products: ps, bottlenecks, quality, cost, levers: leversOf(r, cost), crew, blockUse: blockUseOf(r, ps, quality) };
}

export function parseRecords(raw: unknown): Records | null {
  const d = raw as Partial<Records> | null;
  if (!d || d.schema !== 'zthr-mission/1' || !Array.isArray(d.products) || !Array.isArray(d.stations)) return null;
  return { ...(d as Records), levers: d.levers ?? { levers: DEFAULT_LEVERS, problems: [], found: false } };
}

/** How long ago, in words a glance can take: "3 h", "2 d". */
export function ageOf(since: string | null, now: number): string {
  if (!since) return 'not recorded';
  const ms = now - Date.parse(since);
  if (!Number.isFinite(ms)) return 'not recorded';
  const h = ms / 3_600_000;
  return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} d`;
}

/** What moved between two readings of the records: products whose station or state changed. */
export function movesOf(before: Mission | null, after: Mission): { slug: string; name: string; from: string | null; to: string; state: State; was: State | null }[] {
  return after.products
    .filter((p) => !p.example)
    .map((p) => {
      const b = before?.products.find((x) => x.slug === p.slug);
      return { slug: p.slug, name: p.name, from: b?.station ?? null, to: p.station, state: p.state, was: b?.state ?? null };
    })
    .filter((m) => before && (m.from !== m.to || m.was !== m.state));
}

// ---------------------------------------------------------------- one product, opened up

export type OrderState = 'accepted' | 'refused' | 'waiting';

export interface Detail {
  readonly slug: string;
  readonly name: string;
  readonly orders: null | {
    readonly kinds: readonly { readonly kind: string; readonly orders: readonly { readonly id: string; readonly part: string; readonly state: OrderState; readonly failed: string | null }[] }[];
    readonly counts: Readonly<Record<OrderState, number>>;
    readonly src: Src;
  };
  /** The order count the routing the floor holds plans, when it is recorded. */
  readonly planned: number | null;
  readonly log: readonly FloorEntry[];
  readonly logSrc: Src | null;
  readonly blocks: readonly { readonly block: string; readonly orders: number; readonly score: number | null; readonly survived: number | null }[];
  readonly gaps: null | { readonly open: readonly Gap[]; readonly fixed: readonly Gap[]; readonly src: Src };
  readonly intake: ProductIn['intake'] | null;
  readonly walk: ProductIn['walk'];
  readonly journeys: ProductIn['journeys'];
}

/** The order kinds, in the order the floor builds them. */
export const KINDS = ['scaffold', 'wire', 'extend-block', 'make-block', 'make-part'] as const;

/** One product opened up: every floor order and its state, the log newest first, the blocks it builds from, its gaps and its intake. */
export function detailOf(r: Pick<Records, 'products' | 'blocks'>, slug: string): Detail | null {
  const p = r.products.find((x) => x.slug === slug);
  if (!p) return null;
  const log = p.floor?.log ?? [];
  const { accepted, refusedNow } = floorOf(log);
  const stateOf = (id: string): OrderState => (accepted.has(id) ? 'accepted' : refusedNow.has(id) ? 'refused' : 'waiting');
  const list = p.orders?.list ?? [];
  const kinds = [...new Set([...KINDS, ...list.map((o) => o.kind)])]
    .map((kind) => ({ kind, orders: list.filter((o) => o.kind === kind).map((o) => ({ id: o.id, part: o.part, state: stateOf(o.id), failed: refusedNow.get(o.id) ?? null })) }))
    .filter((k) => k.orders.length);
  const counts: Record<OrderState, number> = { accepted: 0, refused: 0, waiting: 0 };
  for (const k of kinds) for (const o of k.orders) counts[o.state] += 1;
  const use = new Map<string, number>();
  for (const o of list) for (const b of new Set(o.blocks)) use.set(b, (use.get(b) ?? 0) + 1);
  const score = new Map(r.blocks.map((b) => [b.block, b]));
  const blocks = [...use]
    .map(([block, orders]) => ({ block, orders, score: score.get(block)?.score ?? null, survived: score.get(block)?.survived ?? null }))
    .sort((a, b) => b.orders - a.orders || a.block.localeCompare(b.block));
  return {
    slug: p.slug,
    name: p.name,
    orders: p.orders ? { kinds, counts, src: p.orders.src } : null,
    planned: p.floor?.planned ?? null,
    log: [...log].sort((a, b) => b.at.localeCompare(a.at)),
    logSrc: p.floor?.logSrc ?? null,
    blocks,
    gaps: p.gaps ? { open: p.gaps.open, fixed: p.gaps.fixedItems ?? [], src: p.gaps.src } : null,
    intake: p.intake ?? null,
    walk: p.walk,
    journeys: p.journeys,
  };
}
