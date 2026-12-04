/**
 * The factory intake page in the browser. The page already shows every question with its recommendation chosen;
 * this reads what the person changed, saves it in the browser as they go, sends files one at a time to the
 * receiver (warning first, here, when a text file shows signs of student details), and sends the reply. Every
 * check is the same one the receiver makes (blocks/factory-intake), so the page and the receiver never disagree.
 */
import { checkSubmission, delegations, loadDraft, pageReply, progress, saveDraft, toSource, type FileRef, type IntakeDef, type Item, type Reply, type Shown, type Submission } from '../blocks/factory-intake/index.ts';
import { screen } from '../blocks/uploadsafe/index.ts';

const def = JSON.parse(document.getElementById('intake-def')!.textContent!) as IntakeDef;
const form = document.getElementById('intake') as HTMLFormElement;
const endpoint = form.dataset['endpoint'] ?? '';
const KEY = `zthr-intake:${def.id}`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;
const all = def.sections.flatMap((s) => s.items);
let files: FileRef[] = [];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const val = (id: string) => ($<HTMLInputElement>(id)?.value ?? '').trim();
const inputs = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];

/** Items the person changed or picked themselves; every other item is the recommendation, untouched. */
const chosen = new Set<string>();

/** What the page shows for one item. */
function shownOf(i: Item): Shown {
  const n = `q-${i.id}`;
  const note = val(`${n}-note`);
  const base: Shown = { ask: { name: val(`${n}-an`), email: val(`${n}-ae`), ...(val(`${n}-ao`) ? { note: val(`${n}-ao`) } : {}) }, chosen: chosen.has(i.id), ...(note ? { note } : {}) };
  switch (i.kind) {
    case 'confirm': {
      const v = inputs(n).find((x) => x.checked)?.value;
      return v === undefined ? base : { ...base, value: v === 'yes' };
    }
    case 'choice': {
      const v = inputs(n).find((x) => x.checked)?.value;
      const o = v === undefined ? undefined : i.options![Number(v)];
      return o === undefined ? base : { ...base, value: o };
    }
    case 'choices':
      return { ...base, value: inputs(n).filter((x) => x.checked).map((x) => i.options![Number(x.value)]!) };
    case 'text':
    case 'longtext':
      return { ...base, value: $<HTMLInputElement | HTMLTextAreaElement>(n)!.value };
    default:
      return base;
  }
}

/** What the page sends for one item: the decision is pageReply's, the same one the tests hold. */
const replyOf = (i: Item): Reply => pageReply(i, shownOf(i));

/** The person touched an answer of their own: from now on it is theirs, even if it is the recommendation. */
function mark(t: EventTarget | null) {
  const el = t as HTMLInputElement | null;
  if (!el || (el.type !== 'radio' && el.type !== 'checkbox' && el.tagName !== 'TEXTAREA' && el.type !== 'text')) return;
  const i = all.find((x) => el.name === `q-${x.id}` || el.id === `q-${x.id}`);
  if (i) chosen.add(i.id);
}

const replies = (): Record<string, Reply> => Object.fromEntries(all.map((i) => [i.id, replyOf(i)]).filter(([, r]) => (r as Reply).state !== 'default'));
const submission = (): Submission => ({ form: def.id, version: def.version, from: { name: val('from-name'), email: val('from-email') }, replies: replies(), files, ...(val('note') ? { note: val('note') } : {}) });

// ------------------------------------------------------------------ drafts

let saveTimer = 0;
function save() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const s = submission();
    try {
      localStorage.setItem(KEY, saveDraft(def, { from: s.from, replies: s.replies, files, ...(s.note ? { note: s.note } : {}) }, Date.now()));
      const t = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      $('saved')!.textContent = `Saved in this browser at ${t}`;
    } catch {
      $('saved')!.textContent = 'This browser is not keeping a draft; send before you close the page.';
    }
    counts();
  }, 400);
}

function restore() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return;
  }
  const d = loadDraft(def, raw, Date.now());
  if (!d) return;
  const set = (id: string, v: string) => {
    const el = $<HTMLInputElement>(id);
    if (el) el.value = v;
  };
  set('from-name', d.from.name ?? '');
  set('from-email', d.from.email ?? '');
  set('note', d.note ?? '');
  for (const i of all) {
    const r = d.replies[i.id];
    const n = `q-${i.id}`;
    if (!r || r.state === 'default') continue;
    if (r.state === 'ask') {
      set(`${n}-an`, r.name);
      set(`${n}-ae`, r.email);
      set(`${n}-ao`, r.note ?? '');
      ($<HTMLElement>(`${n}-f`)!.querySelector('details.ask') as HTMLDetailsElement).open = true;
      continue;
    }
    set(`${n}-note`, r.note ?? '');
    chosen.add(i.id);
    if (i.kind === 'confirm') inputs(n).forEach((x) => (x.checked = x.value === (r.value ? 'yes' : 'no')));
    else if (i.kind === 'choice') inputs(n).forEach((x) => (x.checked = i.options![Number(x.value)] === r.value));
    else if (i.kind === 'choices') inputs(n).forEach((x) => (x.checked = (r.value as readonly string[]).includes(i.options![Number(x.value)]!)));
    else set(n, String(r.value));
  }
  files = [...d.files];
  for (const i of all) if (i.kind === 'files') drawFiles(i);
  const when = new Date(d.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('saved')!.textContent = `Welcome back: your answers from ${when} are filled in.${d.dropped.length ? ` ${d.dropped.length} answer(s) no longer apply and were left out.` : ''}`;
}

function counts() {
  const p = progress(def, replies());
  for (const s of def.sections) {
    const el = form.ownerDocument.querySelector<HTMLElement>(`[data-count="${s.id}"]`);
    if (!el) continue;
    const r = replies();
    const changed = s.items.filter((i) => r[i.id]?.state === 'given').length;
    const asked = s.items.filter((i) => r[i.id]?.state === 'ask').length;
    el.textContent = `${s.items.length} questions${changed ? `, ${changed} changed` : ''}${asked ? `, ${asked} passed on` : ''}`;
  }
  return p;
}

function showNotes() {
  for (const i of all)
    if (i.kind === 'confirm') {
      const no = inputs(`q-${i.id}`).find((x) => x.value === 'no')?.checked;
      const box = $<HTMLElement>(`q-${i.id}-f`)?.querySelector<HTMLElement>('[data-when-no]');
      if (box) box.hidden = !no;
    }
}

// ------------------------------------------------------------------ files

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const TEXT = /\.(txt|md|csv|html?|json|xml|rtf)$/i;

function drawFiles(i: Item) {
  const ul = $<HTMLUListElement>(`q-${i.id}-list`);
  if (!ul) return;
  ul.innerHTML = files
    .filter((f) => f.item === i.id)
    .map((f) => `<li><span class="fname">${esc(f.name)}</span> <span class="hint">${kb(f.size)}${f.confirmed ? ', you checked it holds no student details' : ''}</span> <button type="button" class="btn quiet small" data-remove="${esc(f.key)}">Remove<span class="sr"> ${esc(f.name)}</span></button></li>`)
    .join('');
}

function line(i: Item, html: string, kind: 'info' | 'warn' | 'bad' = 'info'): HTMLLIElement {
  const li = document.createElement('li');
  li.className = kind;
  li.innerHTML = html;
  $<HTMLUListElement>(`q-${i.id}-list`)!.append(li);
  return li;
}

const SIGN_WORDS: Record<string, string> = { ssn: 'a Social Security number', 'student id': 'a student ID', 'student name': 'a student’s name', 'birth date': 'a date of birth', grade: 'a grade' };
const signText = (signs: Record<string, number>) =>
  Object.keys(signs)
    .map((k) => SIGN_WORDS[k] ?? k)
    .join(', ');

async function send(i: Item, file: File, confirmed: boolean, li: HTMLLIElement): Promise<void> {
  li.className = 'info';
  li.innerHTML = `<span class="fname">${esc(file.name)}</span> <span class="hint">sending…</span>`;
  let r: Response;
  try {
    r = await fetch(`${endpoint}/v1/${def.id}/files?item=${encodeURIComponent(i.id)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: confirmed ? { 'x-confirm-no-student-details': 'yes' } : {} });
  } catch {
    li.className = 'bad';
    li.innerHTML = `<span class="fname">${esc(file.name)}</span> could not be sent just now. Your answers are saved; please try this file again in a little while.`;
    return;
  }
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (r.status === 422 && j['signs']) return warn(i, file, j['signs'] as Record<string, number>, li);
  if (!r.ok) {
    li.className = 'bad';
    li.innerHTML = `<span class="fname">${esc(file.name)}</span> was not accepted: ${esc(String(j['error'] ?? 'please try again'))}.`;
    return;
  }
  li.remove();
  files.push({ key: String(j['key']), item: i.id, name: String(j['name']), size: Number(j['size']), sha256: String(j['sha256']), type: String(j['type']), ...(j['signs'] ? { signs: j['signs'] as Record<string, number>, confirmed: true } : {}) });
  drawFiles(i);
  save();
}

function warn(i: Item, file: File, signs: Record<string, number>, li: HTMLLIElement) {
  li.className = 'warn';
  const id = `c-${Math.random().toString(36).slice(2)}`;
  li.innerHTML = `<p><span class="fname">${esc(file.name)}</span> may hold student details: it seems to contain ${esc(signText(signs))}. We have not kept it.</p>
<p>Please remove those details and add the file again. If you have looked and it holds no real student’s details (a blank form or a made-up example), you can send it anyway.</p>
<p><input type="checkbox" id="${id}"> <label for="${id}">I have checked: this file holds no real student’s details</label></p>
<p><button type="button" class="btn small" data-send-anyway disabled>Send it anyway</button> <button type="button" class="btn quiet small" data-dismiss>Leave it out</button></p>`;
  const box = li.querySelector<HTMLInputElement>(`#${id}`)!;
  const go = li.querySelector<HTMLButtonElement>('[data-send-anyway]')!;
  box.addEventListener('change', () => (go.disabled = !box.checked));
  go.addEventListener('click', () => void send(i, file, true, li));
  li.querySelector('[data-dismiss]')!.addEventListener('click', () => li.remove());
  box.focus();
}

async function pick(i: Item, input: HTMLInputElement) {
  for (const file of [...(input.files ?? [])]) {
    const li = line(i, `<span class="fname">${esc(file.name)}</span> <span class="hint">checking…</span>`);
    const dot = file.name.lastIndexOf('.');
    const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';
    if (!i.accept!.includes(ext)) {
      li.className = 'bad';
      li.innerHTML = `<span class="fname">${esc(file.name)}</span> is not a kind of file asked for here. Please send ${esc(i.accept!.join(', '))}.`;
      continue;
    }
    if (file.size > def.limits.fileBytes) {
      li.className = 'bad';
      li.innerHTML = `<span class="fname">${esc(file.name)}</span> is larger than ${Math.round(def.limits.fileBytes / 1024 / 1024)} MB. Please split it, or ask us for another way to send it.`;
      continue;
    }
    if (!endpoint) {
      li.className = 'bad';
      li.innerHTML = `Files cannot be received yet. Your answers are saved; please come back to add <span class="fname">${esc(file.name)}</span>.`;
      continue;
    }
    // Text we can read here is checked before it leaves the browser; everything else is checked on arrival.
    if (TEXT.test(file.name) && file.size < 5 * 1024 * 1024) {
      const s = screen(await file.text());
      if (s.flagged) {
        warn(i, file, s.signs as Record<string, number>, li);
        continue;
      }
    }
    await send(i, file, false, li);
  }
  input.value = '';
}

// ------------------------------------------------------------------ problems and sending

function clearErrors() {
  for (const el of form.querySelectorAll<HTMLElement>('.err')) {
    el.hidden = true;
    el.textContent = '';
  }
  for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
}

function showProblems(problems: readonly { path: string; message: string }[]) {
  clearErrors();
  const box = $<HTMLDivElement>('problems')!;
  const links: string[] = [];
  for (const p of problems) {
    const [head, id, field] = p.path.split('.');
    let target = '';
    if (head === 'from') target = `from-${id}`;
    else if (head === 'replies' && id) target = field === 'name' ? `q-${id}-an` : field === 'email' ? `q-${id}-ae` : `q-${id}-f`;
    const err = head === 'from' ? $(`from-${id}-e`) : id ? $(`q-${id}-e`) : null;
    if (err) {
      err.hidden = false;
      err.textContent = p.message;
    }
    $(target)?.setAttribute('aria-invalid', 'true');
    links.push(`<li>${target ? `<a href="#${target}">${esc(p.message)}</a>` : esc(p.message)}</li>`);
  }
  box.innerHTML = `<h3>Before this can be sent</h3><ul>${links.join('')}</ul>`;
  box.hidden = false;
  box.focus();
}

async function submit(ev: Event) {
  ev.preventDefault();
  const sub = submission();
  const problems = checkSubmission(def, sub);
  if (problems.length) return showProblems(problems);
  clearErrors();
  $('problems')!.hidden = true;
  const button = $<HTMLButtonElement>('send')!;
  const done = $<HTMLDivElement>('done')!;
  if (!endpoint) {
    done.innerHTML = '<p>Sending is not open yet. Everything is saved in this browser, and you can download a copy now.</p>';
    done.hidden = false;
    return done.focus();
  }
  button.disabled = true;
  button.textContent = 'Sending…';
  try {
    const r = await fetch(`${endpoint}/v1/${def.id}/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) });
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) {
      if (Array.isArray(j['problems'])) return showProblems(j['problems'] as { path: string; message: string }[]);
      throw new Error(String(j['error'] ?? r.status));
    }
    const asked = delegations(def, sub);
    const url = location.href.split('#')[0];
    done.innerHTML = `<h3>Thank you. It has reached the factory.</h3><p>Received ${esc(new Date(String(j['receivedAt'])).toLocaleString())}. You can come back and send more at any time: your answers stay here.</p>${
      asked.length ? `<p>You passed questions to:</p><ul>${asked.map((a) => `<li>${esc(a.name)}: <a href="mailto:${encodeURIComponent(a.email)}?subject=${encodeURIComponent(def.title)}&body=${encodeURIComponent(`Could you answer ${a.items.length === 1 ? 'a question' : `${a.items.length} questions`} for the new prior learning tool? They are marked on this page:\n\n${url}#q-${a.items[0]}-f\n\nThank you.`)}">email them the page</a></li>`).join('')}</ul>` : ''
    }`;
    done.hidden = false;
    done.focus();
  } catch {
    done.innerHTML = '<p>It could not be sent just now. Nothing is lost: your answers are saved here. Please try again in a few minutes.</p>';
    done.hidden = false;
    done.focus();
  } finally {
    button.disabled = false;
    button.textContent = 'Send to the factory';
  }
}

function forward(ev: Event) {
  const a = (ev.target as HTMLElement).closest<HTMLAnchorElement>('[data-forward]');
  if (!a) return;
  ev.preventDefault();
  const s = def.sections.find((x) => x.id === a.dataset['forward'])!;
  const link = `${location.href.split('#')[0]}#s-${s.id}`;
  location.href = `mailto:?subject=${encodeURIComponent(`Could you help with: ${s.title}`)}&body=${encodeURIComponent(`We are helping build the new prior learning tool. Could you look at the part called "${s.title}"? Every question already has a suggested answer; change only what is wrong.\n\n${link}\n\nThank you.`)}`;
}

function copy() {
  const md = toSource(def, submission(), new Date().toISOString());
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  a.download = `${def.id}-answers.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function reset() {
  if (!window.confirm('Clear every answer on this page and start again?')) return;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
  location.reload();
}

form.addEventListener('input', (ev) => {
  mark(ev.target);
  showNotes();
  save();
});
form.addEventListener('change', (ev) => {
  const t = ev.target as HTMLInputElement;
  mark(t);
  if (t.type === 'file') {
    const i = all.find((x) => `q-${x.id}` === t.id);
    if (i) void pick(i, t);
  }
  showNotes();
  save();
});
form.addEventListener('click', (ev) => {
  // Clicking the answer already chosen fires no change, but it is still the person choosing it. Clicking into a text
  // box only puts the cursor there: that is not a choice until something is typed.
  const t = ev.target as HTMLInputElement | null;
  if (t?.type === 'radio' || t?.type === 'checkbox') {
    mark(t);
    save();
  }
  const rm = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-remove]');
  if (!rm) return forward(ev);
  const f = files.find((x) => x.key === rm.dataset['remove']);
  files = files.filter((x) => x !== f);
  const i = all.find((x) => x.id === f?.item);
  if (i) drawFiles(i);
  save();
});
form.addEventListener('submit', (ev) => void submit(ev));
$('copy')!.addEventListener('click', copy);
$('reset')!.addEventListener('click', reset);
restore();
showNotes();
counts();
