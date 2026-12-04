/**
 * The intake page script itself (src/intake-page.ts), run against a small stand-in for the browser: what it keeps as
 * the reply is read back from the draft it saves. An item the person never touched is never sent as their answer; an
 * item they clicked, changed or typed in is, even when it is the recommendation, and so is every answer a restored
 * draft brings back.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { DEFAULT_LIMITS, saveDraft, type IntakeDef, type Reply } from '../blocks/factory-intake/index.ts';

const def: IntakeDef = {
  id: 'page',
  version: 1,
  title: 'Help us',
  for: 'Example University',
  intro: 'Thank you.',
  privacy: 'No student details.',
  limits: DEFAULT_LIMITS,
  sections: [
    {
      id: 'one',
      title: 'One',
      who: 'Anyone',
      intro: 'Questions.',
      items: [
        { id: 'posts', kind: 'confirm', label: 'Credit is posted by the registrar', why: 'Hand-off.', default: true },
        { id: 'nopaper', kind: 'confirm', label: 'Paper forms are no longer used', why: 'Printing.', default: false },
        { id: 'fee', kind: 'choice', label: 'Where is the fee charged?', why: 'Money.', options: ['In Banner', 'In the tool'], default: 'In Banner' },
        { id: 'langs', kind: 'choices', label: 'Languages', why: 'Words.', options: ['English', 'Spanish', 'French'], default: ['English', 'Spanish'] },
        { id: 'office', kind: 'text', label: 'Office name', why: 'Names.', default: 'Office of Prior Learning' },
      ],
    },
  ],
};

type Listener = (ev: { target: unknown; preventDefault(): void }) => void;

/** Just enough of an element for the page script. */
class El {
  value = '';
  checked = false;
  hidden = false;
  disabled = false;
  open = false;
  textContent = '';
  innerHTML = '';
  dataset: Record<string, string> = {};
  readonly listeners = new Map<string, Listener[]>();
  readonly ownerDocument = { querySelector: () => null };
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly tagName: string;
  private readonly page: Page | undefined;
  constructor(id = '', name = '', type = '', tagName = 'DIV', page?: Page) {
    this.id = id;
    this.name = name;
    this.type = type;
    this.tagName = tagName;
    this.page = page;
  }
  addEventListener(t: string, f: Listener) {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]);
  }
  setAttribute() {}
  removeAttribute() {}
  focus() {}
  append() {}
  remove() {}
  closest() {
    return null;
  }
  querySelector() {
    return new El();
  }
  querySelectorAll(sel: string) {
    const m = /^input\[name="(.+)"\]$/.exec(sel);
    return m && this.page ? this.page.inputs.filter((x) => x.name === m[1]) : [];
  }
}

class Page {
  readonly byId = new Map<string, El>();
  readonly inputs: El[] = [];
  readonly store = new Map<string, string>();
  readonly form: El;
  constructor(d: IntakeDef) {
    const add = (e: El) => (this.byId.set(e.id, e), e);
    add(Object.assign(new El('intake-def'), { textContent: JSON.stringify(d) }));
    this.form = add(new El('intake', '', '', 'FORM', this));
    for (const id of ['saved', 'copy', 'reset', 'problems', 'send', 'done']) add(new El(id));
    for (const id of ['from-name', 'from-email', 'note']) add(new El(id, id, 'text', 'INPUT'));
    for (const i of d.sections.flatMap((s) => s.items)) {
      const n = `q-${i.id}`;
      for (const x of ['f', 'list', 'e']) add(new El(`${n}-${x}`));
      for (const x of ['an', 'ae', 'ao']) add(new El(`${n}-${x}`, `${n}-${x}`, 'text', 'INPUT'));
      add(new El(`${n}-note`, `${n}-note`, '', 'TEXTAREA'));
      const radio = (value: string, type: string, checked: boolean) => this.inputs.push(Object.assign(new El('', n, type, 'INPUT'), { value, checked }));
      if (i.kind === 'confirm') {
        radio('yes', 'radio', i.default === true);
        radio('no', 'radio', i.default === false);
      } else if (i.kind === 'choice') i.options!.forEach((o, k) => radio(String(k), 'radio', o === i.default));
      else if (i.kind === 'choices') i.options!.forEach((o, k) => radio(String(k), 'checkbox', (i.default as readonly string[]).includes(o)));
      else add(Object.assign(new El(n, n, 'text', 'INPUT'), { value: String(i.default ?? '') }));
    }
  }
  input(name: string, value: string) {
    return this.inputs.find((x) => x.name === name && x.value === value)!;
  }
  fire(type: string, target: El) {
    for (const f of this.form.listeners.get(type) ?? []) f({ target, preventDefault() {} });
  }
  /** The replies in the draft the page last saved. */
  replies(): Record<string, Reply> {
    const raw = this.store.get(`zthr-intake:${def.id}`);
    assert.ok(raw, 'the page saved a draft');
    return (JSON.parse(raw) as { replies: Record<string, Reply> }).replies;
  }
}

let run = 0;
/** Loads the page script fresh against a new stand-in page; `draft` is what the browser already kept. */
async function open(draft?: Record<string, Reply>): Promise<Page> {
  const p = new Page(def);
  if (draft) p.store.set(`zthr-intake:${def.id}`, saveDraft(def, { from: {}, replies: draft, files: [] }, Date.now()));
  const set = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  set('document', { getElementById: (id: string) => p.byId.get(id) ?? null, querySelector: () => null });
  set('window', { setTimeout: (f: () => void) => (f(), 1), clearTimeout: () => {}, confirm: () => false });
  set('localStorage', { getItem: (k: string) => p.store.get(k) ?? null, setItem: (k: string, v: string) => p.store.set(k, v), removeItem: (k: string) => p.store.delete(k) });
  await import(`${pathToFileURL(resolve(import.meta.dirname, '../src/intake-page.ts')).href}?run=${++run}`);
  return p;
}

test('the page sends no answer for anything the person never touched, whatever its recommendation', async () => {
  const p = await open();
  p.fire('input', p.byId.get('from-name')!);
  assert.deepEqual(p.replies(), {});
});

test('clicking, changing or typing in an item makes it the person’s answer, even when it is the recommendation', async () => {
  const p = await open();
  p.fire('click', p.input('q-posts', 'yes'));
  assert.deepEqual(p.replies(), { posts: { state: 'given', value: true } }, 'clicking the answer already chosen is choosing it');
  p.fire('change', p.input('q-fee', '0'));
  p.fire('input', p.byId.get('q-office')!);
  p.fire('change', p.input('q-langs', '0'));
  assert.deepEqual(p.replies(), {
    posts: { state: 'given', value: true },
    fee: { state: 'given', value: 'In Banner' },
    langs: { state: 'given', value: ['English', 'Spanish'] },
    office: { state: 'given', value: 'Office of Prior Learning' },
  });
  assert.equal(p.replies()['nopaper'], undefined, 'an untouched “no” is still not an answer');
});

test('answers brought back from a kept draft stay the person’s, even when they are the recommendation', async () => {
  const p = await open({ posts: { state: 'given', value: true }, nopaper: { state: 'given', value: false } });
  assert.equal(p.input('q-nopaper', 'no').checked, true);
  p.fire('input', p.byId.get('from-name')!);
  assert.deepEqual(p.replies(), { posts: { state: 'given', value: true }, nopaper: { state: 'given', value: false } });
});

test('going back to the recommendation on the page sends it, so it overrides an earlier correction', async () => {
  const p = await open({ fee: { state: 'given', value: 'In the tool' } });
  assert.equal(p.input('q-fee', '1').checked, true);
  p.input('q-fee', '1').checked = false;
  p.input('q-fee', '0').checked = true;
  p.fire('change', p.input('q-fee', '0'));
  assert.deepEqual(p.replies(), { fee: { state: 'given', value: 'In Banner' } });
});

test('clicking into a text box without changing it does not make the recommendation the person’s answer', async () => {
  const p = await open();
  p.fire('click', p.byId.get('q-office')!);
  p.fire('click', p.byId.get('q-office-note')!);
  p.fire('input', p.byId.get('from-name')!);
  assert.deepEqual(p.replies(), {}, 'focus alone is not a choice');
  // Typing, even back to the recommendation, is.
  p.fire('input', p.byId.get('q-office')!);
  assert.deepEqual(p.replies(), { office: { state: 'given', value: 'Office of Prior Learning' } });
});
