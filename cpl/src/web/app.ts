/**
 * The page's glue: keeps the sample copy and the page's state in this browser's storage, turns clicks and forms into
 * actions (state.ts), and draws the screens (views.ts). It decides nothing; the composed service does.
 */
import { Cpl, seed, type Db } from '../parts/custom-assembly-a-fully-working-copy-with-sample/index.ts';
import { act, freshUi, type Ui } from './state.ts';
import { render } from './views.ts';
import type { Records } from './records.ts';

const DB = 'cpl-uat-db';
const UI = 'cpl-uat-ui';
const AUDIT = 'cpl-uat-audit';
const store = window.localStorage;
const root = document.getElementById('cpl')!;

let ready = false;
const save = (db: Db) => {
  if (ready) store.setItem(DB, JSON.stringify(db));
};

async function load(): Promise<Cpl> {
  const kept = store.getItem(DB);
  if (kept && store.getItem(AUDIT)) {
    try {
      const db = JSON.parse(kept) as Db;
      if (db.version === 1) return new Cpl({ db, storage: store, now: () => new Date(), save });
    } catch {
      /* a copy that cannot be read is replaced by a fresh one */
    }
  }
  // Seeding walks every sample request through the real steps; it is saved once, at the end.
  ready = false;
  const cpl = await seed(store, save);
  ready = true;
  save(cpl.db);
  return cpl;
}

function loadUi(): Ui {
  try {
    const u = JSON.parse(store.getItem(UI) ?? '') as Ui;
    return { ...freshUi(), ...u };
  } catch {
    return freshUi();
  }
}

let cpl: Cpl;
let ui: Ui = loadUi();
let records: Records | null = null;

function draw(focus = false) {
  root.innerHTML = render(cpl, ui, records);
  if (focus) (root.querySelector('.flash') ?? root.querySelector('.vt'))?.setAttribute('tabindex', '-1');
  if (focus) (root.querySelector<HTMLElement>('.flash') ?? root.querySelector<HTMLElement>('.vt'))?.focus({ preventScroll: true });
}

function download(d: NonNullable<Ui['download']>) {
  const url = URL.createObjectURL(new Blob([d.bytes as BlobPart], { type: d.type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = d.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

let busy = false;
async function run(name: string, args: Record<string, string>, fields: Record<string, string | string[]> = {}) {
  if (busy) return;
  busy = true;
  root.setAttribute('aria-busy', 'true');
  try {
    if (name === 'reset') {
      for (const k of [DB, UI, AUDIT]) store.removeItem(k);
      ready = false;
      cpl = await load();
      ui = freshUi();
    } else if (name === 'print') {
      window.print();
    } else {
      const before = ui.view;
      ui = await act(cpl, ui, name, args, fields);
      if (ui.download) download(ui.download);
      delete ui.download;
      if (ui.view !== before) window.scrollTo({ top: 0 });
    }
    store.setItem(UI, JSON.stringify(ui));
    draw(true);
  } finally {
    busy = false;
    root.removeAttribute('aria-busy');
  }
}

const dataOf = (el: HTMLElement): Record<string, string> => Object.fromEntries(Object.entries(el.dataset).filter(([k]) => k !== 'act')) as Record<string, string>;

root.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('button[data-act]');
  if (!el || el.closest('form') && el.getAttribute('type') === 'submit') return;
  e.preventDefault();
  void run(el.dataset['act']!, dataOf(el));
});

root.addEventListener('submit', (e) => {
  const f = e.target as HTMLFormElement;
  if (!f.dataset['act']) return;
  e.preventDefault();
  const fd = new FormData(f);
  const fields: Record<string, string | string[]> = {};
  for (const k of new Set(fd.keys())) {
    const all = fd.getAll(k).map(String);
    fields[k] = all.length > 1 ? all : (all[0] ?? '');
  }
  const by = (e as SubmitEvent).submitter as HTMLElement | null;
  void run(f.dataset['act'], { ...dataOf(f), ...(by ? dataOf(by) : {}) }, fields);
});

root.addEventListener('change', (e) => {
  const t = e.target as HTMLElement;
  if (t instanceof HTMLSelectElement && t.hasAttribute('data-autosubmit')) t.form?.requestSubmit();
  if (t instanceof HTMLInputElement && t.type === 'file' && t.dataset['upload'] && t.files?.[0]) {
    const file = t.files[0];
    void file.arrayBuffer().then((buf) => {
      const b = new Uint8Array(buf);
      let s = '';
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      return run('student.file', { req: t.dataset['upload']!, name: file.name, bytes: btoa(s) });
    });
  }
});

async function start() {
  root.innerHTML = '<p class="loading">Setting up the sample copy: every sample request is walked through the real steps…</p>';
  cpl = await load();
  draw();
  try {
    const res = await fetch('/cpl/records.json', { cache: 'no-store' });
    if (res.ok) records = (await res.json()) as Records;
  } catch {
    records = null;
  }
  draw();
}

void start();
