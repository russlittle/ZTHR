/**
 * The admin surface's page: a thin adapter. The people block decides every change (on the accounts, access-policy
 * and audit blocks); the store the sign-in gate opens (window.zthrAccess.store) writes it; the database's rules
 * enforce the same decisions. Nothing is decided here.
 */
import { Audit, AuditConflict, type AuditStore, type Entry } from '../../blocks/audit/index.ts';
import { People, Refused, type AccessRecord, type Ask, type Change, type Person } from '../../blocks/people/index.ts';

export interface Doc {
  readonly id: string;
  readonly data: Record<string, unknown>;
}
/** What the gate hands a page: reads, lists and writes as the signed-in person, times as milliseconds. */
export interface Store {
  get(path: string): Promise<Record<string, unknown> | undefined>;
  list(collection: string): Promise<Doc[]>;
  /** create: the document must not exist; update: it must; set: either. Fields named in `stamp` take the server's time. */
  write(path: string, mode: Change['mode'], fields: Record<string, unknown>, stamp: readonly string[]): Promise<void>;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const when = (ms?: number) => (ms === undefined ? '' : new Date(ms).toLocaleString());
const STATE: Record<Person['state'], string> = { invited: 'Invited, not signed in yet', active: 'Active', deactivated: 'Paused', offboarded: 'Closed' };

/** The audit chain in the store: entry n at audit/{n}. The rules take an entry only once, after the one before it. */
export function auditStore(store: Store): AuditStore {
  const all = async () => (await store.list('audit')).map((d) => d.data as unknown as Entry).sort((a, b) => a.n - b.n);
  const last = async () => (await all()).at(-1);
  return {
    last,
    range: async (from, to) => (await all()).filter((e) => e.n >= from && (to === undefined || e.n <= to)),
    append: (e) => store.write(`audit/${e.n}`, 'create', { ...e }, []),
    appendIf: async (e) => {
      try {
        await store.write(`audit/${e.n}`, 'create', { ...e }, []);
      } catch (err) {
        const head = await last();
        if (head && head.n >= e.n) throw new AuditConflict({ n: e.n - 1, hash: e.prev }, { n: head.n, hash: head.hash });
        throw err;
      }
    },
  };
}

async function load(store: Store, areas: readonly string[]) {
  const [access, signins, feedback] = await Promise.all([store.list('access'), store.list('signins'), store.get('config/feedback')]);
  const records = Object.fromEntries(access.map((d) => [d.id, d.data as unknown as AccessRecord]));
  const seen = Object.fromEntries(signins.map((d) => [d.id, Number(d.data['at'])]));
  return { people: new People({ areas, records, seen }), feedback: feedback?.['enabled'] === true };
}

export async function startAdmin(me: string, store: Store): Promise<void> {
  const areas = (document.body.dataset['areas'] ?? '').split(',').filter(Boolean);
  const status = document.getElementById('adm-status')!;
  const audit = new Audit(auditStore(store));
  let state = await load(store, areas);

  const say = (text: string) => (status.textContent = text);
  const run = async (ask: Ask, done: string): Promise<string | null> => {
    let change: Change;
    try {
      change = await state.people.apply(me, ask);
    } catch (e) {
      return e instanceof Refused ? e.message : 'That could not be decided.';
    }
    try {
      await store.write(change.path, change.mode, { ...change.fields }, change.mode === 'create' ? ['at', 'changedAt'] : ['changedAt']);
    } catch {
      return 'The database refused the change. Reload the page: someone may have changed it first.';
    }
    try {
      await audit.record({ ...change.audit, ...(change.audit.detail ? { detail: { ...change.audit.detail } } : {}) });
    } catch {
      say(`${done} It could not be added to the record of changes; reload to see it.`);
      state = await load(store, areas);
      paint();
      return null;
    }
    state = await load(store, areas);
    say(done);
    paint();
    return null;
  };

  const actions = (p: Person): string => {
    const b = (op: string, label: string) => `<button type="button" class="btn quiet" data-op="${op}" data-email="${esc(p.email)}" aria-label="${esc(`${label}: ${p.name}`)}">${label}</button>`;
    if (p.email === me.toLowerCase() || p.state === 'offboarded') return '';
    return [p.state === 'deactivated' ? b('resume', 'Resume') : b('pause', 'Pause'), p.role === 'admin' ? '' : b('make-admin', 'Make admin'), b('close', 'Close')].join('');
  };

  const paint = () => {
    const list = state.people.roster();
    document.getElementById('adm-people')!.innerHTML = `<div class="adm-scroll" tabindex="0" role="region" aria-labelledby="h-people"><table class="adm-table">
<caption class="small muted">${list.length} ${list.length === 1 ? 'person' : 'people'}. Times are your browser’s.</caption>
<thead><tr><th scope="col">Person</th><th scope="col">State</th><th scope="col">Role</th><th scope="col">May open</th><th scope="col">Invited</th><th scope="col">Last change</th><th scope="col">Last signed in</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
<tbody>${list
      .map(
        (p) => `<tr><th scope="row">${esc(p.name)}<br><span class="small muted">${esc(p.email)}</span></th><td>${STATE[p.state]}</td><td>${p.role === 'admin' ? 'Admin' : 'Member'}</td><td>${p.areas ? esc(p.areas.join(', ') || 'nothing') : 'everything'}</td><td>${p.invitedBy ? `by ${esc(p.invitedBy)}<br>` : ''}<span class="small">${esc(when(p.at))}</span></td><td>${p.changedBy ? `by ${esc(p.changedBy)}<br>` : ''}<span class="small">${esc(when(p.changedAt))}</span></td><td>${p.lastSignIn === undefined ? '<span class="muted">never</span>' : esc(when(p.lastSignIn))}</td><td class="adm-actions">${actions(p)}</td></tr>`,
      )
      .join('')}</tbody></table></div>`;
    document.querySelectorAll<HTMLButtonElement>('#adm-people [data-op]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const op = btn.dataset['op'] as Ask['op'];
        const email = btn.dataset['email']!;
        if (op === 'close' && !confirm(`Close ${email} for good? Their record is kept, and the door stays shut.`)) return;
        btn.disabled = true;
        const why = await run({ op, email }, `${email}: ${op === 'make-admin' ? 'now an admin' : op === 'pause' ? 'paused' : op === 'resume' ? 'resumed' : 'closed'}.`);
        if (why) {
          say(why);
          btn.disabled = false;
        }
      }),
    );
    const on = state.feedback;
    document.getElementById('adm-report')!.innerHTML = `<p>Report a problem is <strong>${on ? 'on' : 'off'}</strong> for everyone invited. Switched off, the button goes and the rules refuse new reports at once.</p><button type="button" class="btn${on ? '' : ' primary'}" id="adm-switch" aria-pressed="${on}">${on ? 'Switch it off' : 'Switch it on'}</button>`;
    document.getElementById('adm-switch')!.addEventListener('click', async () => {
      const why = await run({ op: on ? 'feedback-off' : 'feedback-on' }, `Report a problem is ${on ? 'off' : 'on'}.`);
      if (why) say(why);
    });
    void paintRecord();
  };

  const paintRecord = async () => {
    const el = document.getElementById('adm-record')!;
    const broken = await audit.verify().catch(() => ({ at: 0, why: 'it could not be read' }));
    const entries = (await audit.about({}).catch(() => [])).slice(-20).reverse();
    el.innerHTML = `<p>${broken ? `<strong class="v-bad">The record does not hold at entry ${broken.at}: ${esc(broken.why)}.</strong>` : `<span class="v-ok">The record holds</span>: ${entries.length ? 'every entry follows the one before it, unchanged.' : 'nothing has been changed here yet.'}`}</p>${entries.length ? `<ol class="adm-log" reversed>${entries.map((e) => `<li><strong>${esc(e.action)}</strong> ${esc(e.target)} <span class="small muted">by ${esc(e.actor)}, ${esc(new Date(e.at).toLocaleString())}</span></li>`).join('')}</ol>` : ''}`;
  };

  const form = document.getElementById('adm-invite') as HTMLFormElement;
  const err = document.getElementById('adm-invite-error')!;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const some = f.get('scope') === 'some';
    const ask: Ask = { op: 'invite', email: String(f.get('email') ?? ''), name: String(f.get('name') ?? ''), role: f.get('role') === 'admin' ? 'admin' : 'member', ...(some ? { areas: f.getAll('areas').map(String) } : {}) };
    err.textContent = '';
    const why = await run(ask, `${ask.email!.trim().toLowerCase()} is invited. They sign in at this site with that Google address.`);
    if (why) {
      err.textContent = why;
      (document.getElementById('adm-email') as HTMLInputElement).focus();
    } else form.reset();
  });
  paint();
}

const begin = () => {
  const z = window.zthrAccess;
  if (!z?.store) return;
  if (!z.admin) {
    document.getElementById('main')!.innerHTML = '<section class="sheet adm-sheet"><h2>Admins only</h2><p>This page is for the people who invite others. Ask an admin if you need someone added.</p></section>';
    return;
  }
  void startAdmin(z.email, z.store).catch(() => {
    document.getElementById('adm-status')!.textContent = 'The people could not be read. Reload the page to try again.';
  });
};
if (typeof window !== 'undefined') {
  if (window.zthrAccess) begin();
  else window.addEventListener('zthr:access', begin, { once: true });
}
