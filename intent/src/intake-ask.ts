/**
 * The factory's intake page, drawn from a walk. Everything the factory took on its own when the walk pressed next,
 * next, next (the defaults it filled in, the words it read one way, the people it added, the spec sheet's choices,
 * the people it tuned for) becomes a question the institution can confirm in one press or correct, and the overlay
 * adds what the walk cannot know it lacks: the documents and data that only the institution holds, found by
 * research. Each question lands in the section of the person who would know, by the words in it, so a section can
 * be forwarded whole.
 *
 * The result is a factory-intake definition (blocks/factory-intake): the same one the page shows, the receiver
 * checks and the workspace reads back.
 */
import { same } from './diff.ts';
import { checkIntake, DEFAULT_LIMITS, type IntakeDef, type Item, type Limits, type Section, type Value } from '../blocks/factory-intake/index.ts';
import { FRAMEWORKS } from './compliance.ts';
import { connector } from './connectors.ts';
import type { Walked } from './defaults.ts';

export interface OverlaySection {
  readonly id: string;
  readonly title: string;
  readonly who: string;
  readonly intro: string;
  /** Words that send a question drawn from the walk here; the first section whose words match wins. */
  readonly words: readonly string[];
}

export interface Overlay {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly for: string;
  readonly intro: string;
  readonly privacy: string;
  readonly endpoint?: string;
  readonly limits?: Partial<Limits>;
  /** In page order. The last section takes anything no words matched. */
  readonly sections: readonly OverlaySection[];
  /** What only the institution holds, each placed in a section. */
  readonly asks: readonly (Item & { readonly section: string })[];
  /** Recommended answers for questions drawn from the walk, by their id, where the walk's own reading is not one. */
  readonly defaults?: Readonly<Record<string, Value>>;
  /** Questions drawn from the walk that are the factory's own business, not the institution's, by id. */
  readonly skip?: readonly string[];
  /** Plain words for the walk's own terms, so no factory jargon reaches the page. */
  readonly words?: Readonly<Record<string, string>>;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)
    .replace(/-$/, '');

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The questions the walk raises on its own, before they are placed in sections. */
export function drawn(w: Walked, ov: Pick<Overlay, 'defaults' | 'words'> = {}): Item[] {
  const plain = (s: string) => Object.entries(ov.words ?? {}).reduce((t, [k, v]) => t.split(k).join(v), s);
  const out: Item[] = [];
  const add = (i: Item) => out.push(ov.defaults?.[i.id] !== undefined ? { ...i, default: ov.defaults[i.id]! } : i);
  const o = w.prepared.options;

  // The spec sheet: how people sign in and where notices go.
  const id = connector(o.connect.identity);
  if (id) add({ id: 'sign-in', kind: 'confirm', label: `Staff, faculty and students sign in with ${id.name}, using the accounts they already have.`, why: 'So nobody needs a new password and access ends when someone leaves.', default: true, from: `options.connect.identity = ${id.id}` });
  const chat = connector(o.connect.chat);
  if (chat) add({ id: 'notices', kind: 'confirm', label: `Work notices (a request to review, a decision made) can also go to ${chat.name}.`, why: 'So people hear about work where they already are, as well as by email.', default: true, from: `options.connect.chat = ${chat.id}` });
  if (o.compliance.length) {
    const names = FRAMEWORKS.frameworks.map((f) => f.name);
    const chosen = o.compliance.map((c) => FRAMEWORKS.frameworks.find((f) => f.id === c)?.name).filter((n): n is string => !!n);
    add({ id: 'rules', kind: 'choices', label: 'The laws and standards the tool must meet', why: 'Each one adds specific protections and the evidence your auditors will ask for.', options: names, default: chosen, from: `options.compliance = ${o.compliance.join(', ')}` });
  }

  // Who the walk tuned for, and how.
  for (const [who, t] of Object.entries(w.prepared.people.tune ?? {})) {
    const parts = [t.device && t.device !== 'either' ? `mostly on a ${t.device}` : t.device === 'either' ? 'on a phone or a laptop' : '', t.language && t.language !== 'English' ? `some in ${t.language}` : '', t.assistive === 'screen reader' ? 'some with a screen reader' : t.assistive && t.assistive !== 'none' ? `some with ${t.assistive}` : '', t.often ? (t.often === 'once' ? 'usually just once' : t.often) : ''].filter(Boolean);
    add({ id: `people-${slug(who)}`, kind: 'confirm', label: `${cap(plain(who))} use it ${parts.join(', ')}.`, why: 'We test every screen the way these people will really use it.', default: true, from: `people.tune["${who}"]` });
  }

  // Everyone the walk read into the plan, including those it added on its own.
  // One name per group: two wordings of the same people ("registrar and the student information system", "the student information system (Banner) and the registrar") are one choice.
  const people = w.review.people.map((p) => plain(p.name)).filter((n, i, all) => !all.slice(0, i).some((m) => same(m.replace(/[()]/g, ''), n.replace(/[()]/g, ''), 0.75)));
  if (people.length) add({ id: 'people', kind: 'choices', label: 'Everyone the tool is for or touches (untick anyone who should not be there)', why: 'Each group gets its own screens, permissions and tests.', options: people, default: people, from: 'review.people' });

  // What the factory filled in or read one way.
  const st = w.prepared.statements;
  const never = st.filter((s) => s.slot === 'constraints' && /^never:/i.test(s.text)).map((s) => cap(plain(s.text.replace(/^never:\s*/i, ''))));
  if (never.length) add({ id: 'never', kind: 'choices', label: 'Things the tool must never allow (untick any that should be allowed)', why: 'Each one becomes a test that tries to make it happen and must fail.', options: never, default: never, from: 'statements: constraints, never' });
  for (const s of st.filter((s) => s.state === 'assumed' && s.supplied.kind === 'lexicon')) {
    const term = (s.supplied as { term: string }).term;
    const read = /^"(.+?)", read as (.+)$/.exec(s.text);
    const label = s.slot === 'measures' ? `We will check “${term}” by measuring: ${s.text}.` : read ? `Where the request says “${read[1]}”, we read it as: ${read[2]}.` : `${cap(s.text)}.`;
    add({ id: `meant-${slug(`${s.slot}-${s.text}`)}`, kind: 'confirm', label: plain(label), why: `This is how we read “${read?.[1] ?? term}” in your request; it decides how screens are designed and tested.`, default: true, from: `statement ${s.id} (lexicon: ${term})` });
  }
  for (const s of st.filter((s) => s.state === 'default' && s.slot === 'prerequisites')) {
    const rule = (s.supplied as { rule?: string }).rule ?? '';
    add({ id: `needs-${slug(s.text)}`, kind: 'longtext', label: cap(plain(s.text)), why: 'The tool depends on it; without it this part is built on a guess.', default: 'Use the plan you described; we will check it with you before anything goes live.', from: `statement ${s.id} (rule: ${rule})` });
  }
  return out;
}

/** Where a question drawn from the walk belongs: the first section whose words appear in its label, or the last. */
export function place(item: Item, sections: readonly OverlaySection[]): string {
  const text = item.label.toLowerCase();
  return (sections.find((s) => s.words.some((w) => text.includes(w.toLowerCase()))) ?? sections.at(-1)!).id;
}

/** The whole intake page for a product: the walk's questions placed in sections, then the overlay's asks. Throws when it is not ready. */
export function askFromWalk(w: Walked, ov: Overlay): IntakeDef {
  const skip = new Set(ov.skip ?? []);
  const drawnItems = drawn(w, ov).filter((i) => !skip.has(i.id));
  const known = new Set(ov.sections.map((s) => s.id));
  const sections: Section[] = ov.sections.map((s) => ({
    id: s.id,
    title: s.title,
    who: s.who,
    intro: s.intro,
    items: [
      ...ov.asks.filter((a) => a.section === s.id).map(({ section: _s, ...i }) => i),
      ...drawnItems.filter((i) => place(i, ov.sections) === s.id),
    ],
  }));
  const lost = ov.asks.filter((a) => !known.has(a.section)).map((a) => `the ask "${a.id}" names a section "${a.section}" that does not exist`);
  const def: IntakeDef = { id: ov.id, version: ov.version, title: ov.title, for: ov.for, intro: ov.intro, privacy: ov.privacy, ...(ov.endpoint ? { endpoint: ov.endpoint } : {}), limits: { ...DEFAULT_LIMITS, ...ov.limits }, sections: sections.filter((s) => s.items.length) };
  const problems = [...lost, ...checkIntake(def)];
  if (problems.length) throw new Error(`the intake page is not ready:\n- ${problems.join('\n- ')}`);
  return def;
}
