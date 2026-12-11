/**
 * The door to the studio, the factory console and mission control: sign in with Google, by invitation only.
 *
 * A page built with the gate carries class="gated" on <html>, so nothing but the bar and this panel shows until the
 * door opens. Signing in proves who someone is; an invitation is what lets them in. Invitations are documents in
 * Firestore at access/{email}, written by an admin on the People page (/admin) or, for the first admin, by
 * tools/invite.sh in Cloud Shell. Firestore's rules, not this script, are what hold the line: a signed-in person may read
 * only their own invitation, and only an invited person may read or write their own workspace. This script only decides
 * what to show: whether this person's invitation opens this area (the people block decides, from the areas it names),
 * and, for admins, the way to the People page.
 *
 * Once the door opens it records the sign-in (signins/{email}, with the server's time) and hands the page a store that
 * reads and writes as this person (window.zthrAccess.store), so a page that runs blocks needs no database code.
 *
 * The web configuration comes from Firebase Hosting itself (/__/firebase/init.json), so the repository holds no
 * project settings. Sign-in uses a redirect with the site's own domain as the auth domain, which works in browsers
 * that block third-party storage.
 */
import { initializeApp } from 'firebase/app';
import { getAuth, getRedirectResult, GoogleAuthProvider, onAuthStateChanged, signInWithRedirect, signOut, type User } from 'firebase/auth';
import { collection, doc, getDoc, getDocs, getFirestore, serverTimestamp, setDoc, Timestamp, updateDoc, type Firestore } from 'firebase/firestore/lite';
import { ADMIN_AREA, areaPolicy, mayOpen, type AccessRecord } from '../blocks/people/index.ts';
import type { Store } from './admin/app.ts';
import { startFeedback } from './feedback.ts';

interface Workspace {
  get(): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>;
  set(d: Record<string, unknown>): Promise<void>;
}
declare global {
  interface Window {
    zthrAccess?: { email: string; workspace: Workspace; admin: boolean; store: Store; idToken: () => Promise<string> };
  }
}

const root = document.documentElement;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function panel(): HTMLElement {
  let el = document.getElementById('zgate');
  if (!el) {
    el = document.createElement('main');
    el.id = 'zgate';
    el.setAttribute('aria-live', 'polite');
    const bar = document.querySelector('.zbar');
    if (bar) bar.after(el);
    else document.body.prepend(el);
  }
  return el;
}

function show(title: string, text: string, action?: { label: string; run: () => void }, secondary?: { label: string; run: () => void }) {
  const el = panel();
  el.innerHTML = `<div class="zgate-card"><h1>${esc(title)}</h1><p>${esc(text)}</p><div class="zgate-actions">${action ? `<button type="button" class="zgate-go" id="zgate-go">${esc(action.label)}</button>` : ''}${secondary ? `<button type="button" class="zgate-quiet" id="zgate-alt">${esc(secondary.label)}</button>` : ''}</div><p class="zgate-small">ZTHR is source-available under FSL-1.1-ALv2 (becomes Apache-2.0 after two years). The code is public on GitHub; this hosted copy is for invited people while it is being proved.</p></div>`;
  if (action) document.getElementById('zgate-go')!.addEventListener('click', action.run);
  if (secondary) document.getElementById('zgate-alt')!.addEventListener('click', secondary.run);
  (document.getElementById('zgate-go') ?? el).focus?.();
}

/** Firestore's timestamps as milliseconds, so pages and blocks see plain numbers. */
const plain = (d: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v instanceof Timestamp ? v.toMillis() : v]));

function storeOf(db: Firestore): Store {
  return {
    get: async (path) => {
      const s = await getDoc(doc(db, path));
      return s.exists() ? plain(s.data()) : undefined;
    },
    list: async (path) => (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: plain(d.data()) })),
    write: async (path, mode, fields, stamp) => {
      const data = { ...fields, ...Object.fromEntries(stamp.map((k) => [k, serverTimestamp()])) };
      if (mode === 'update') await updateDoc(doc(db, path), data);
      else await setDoc(doc(db, path), data, mode === 'set' ? { merge: true } : {});
    },
  };
}

function open(user: User, workspace: Workspace, admin: boolean, store: Store) {
  // A fresh Firebase ID token for services that check the invitation themselves (the intake's model reader).
  window.zthrAccess = { email: user.email!, workspace, admin, store, idToken: () => user.getIdToken() };
  root.classList.remove('gated');
  document.getElementById('zgate')?.remove();
  const bar = document.querySelector('.zbar');
  if (bar && !bar.querySelector('.zwho')) {
    const who = document.createElement('div');
    who.className = 'zwho';
    who.innerHTML = `<span>${esc(user.email!)}</span><button type="button" id="zsignout">Sign out</button>`;
    // Before the areas' row, so it is read where it shows: on the bar's first line.
    const nav = bar.querySelector(':scope > nav');
    if (nav) nav.before(who);
    else bar.append(who);
    document.getElementById('zsignout')!.addEventListener('click', () => {
      try { sessionStorage.removeItem('zthr_gate_v1'); } catch {}
      void signOut(getAuth()).then(() => location.reload());
    });
    if (admin) {
      const people = document.createElement('a');
      people.className = 'zl-docs zl-admin';
      people.href = `/${ADMIN_AREA}`;
      people.textContent = 'People';
      if (location.pathname.split('/')[1] === ADMIN_AREA) people.setAttribute('aria-current', 'page');
      who.before(people);
    }
  }
  window.dispatchEvent(new CustomEvent('zthr:access', { detail: { email: user.email } }));
}

const GATE_CACHE_KEY = 'zthr_gate_v1';
const GATE_TTL_MS = 30 * 60 * 1000;

interface GateCache {
  email: string;
  record: AccessRecord;
  config: Record<string, string>;
  at: number;
}

function readGateCache(): GateCache | null {
  try {
    const raw = sessionStorage.getItem(GATE_CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as GateCache;
    if (!c?.email || !c?.record || !c?.config || Date.now() - c.at > GATE_TTL_MS) return null;
    return c;
  } catch {
    return null;
  }
}

async function start() {
  if (!root.classList.contains('gated')) return;
  const area = location.pathname.split('/')[1] ?? '';
  const cached = readGateCache();
  const cachedOk = !!(cached && cached.record?.active === true && mayOpen(cached.record, area, areaPolicy(area === ADMIN_AREA ? [] : [area])));
  if (cachedOk) {
    // Already verified in this browser session: open the UI immediately without a 5-second blocker.
    root.classList.remove('gated');
  } else {
    show('Checking who you are', 'One moment.');
  }
  let config: Record<string, string>;
  if (cached?.config) {
    config = cached.config;
  } else {
    try {
      const res = await fetch('/__/firebase/init.json');
      if (!res.ok) throw new Error(String(res.status));
      config = (await res.json()) as Record<string, string>;
    } catch {
      show('Invitation only', 'Sign-in is not set up on this site yet, so the tools stay closed. The code is on GitHub for anyone to run.');
      return;
    }
  }
  const app = initializeApp({ ...config, authDomain: location.host });
  const auth = getAuth(app);
  const db = getFirestore(app);
  const google = new GoogleAuthProvider();
  google.setCustomParameters({ prompt: 'select_account' });
  const signIn = () => {
    try { sessionStorage.setItem('zthr_auth_pending', '1'); } catch {}
    void signInWithRedirect(auth, google);
  };
  try {
    if (sessionStorage.getItem('zthr_auth_pending') === '1') {
      sessionStorage.removeItem('zthr_auth_pending');
      await getRedirectResult(auth);
    }
  } catch {
    /* a sign-in that did not finish just leaves the person signed out */
  }
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      try { sessionStorage.removeItem(GATE_CACHE_KEY); } catch {}
      root.classList.add('gated');
      show('Invitation only', 'ZTHR is open to invited people while it is being proved. Sign in with the Google account your invitation was sent to.', { label: 'Sign in with Google', run: signIn });
      return;
    }
    const email = (user.email ?? '').toLowerCase();
    const out = { label: 'Use a different account', run: () => { try { sessionStorage.removeItem(GATE_CACHE_KEY); } catch {} void signOut(auth).then(signIn); } };
    if (!email || !user.emailVerified) {
      try { sessionStorage.removeItem(GATE_CACHE_KEY); } catch {}
      root.classList.add('gated');
      show('That account cannot be checked', 'This Google account has no verified email address, so it cannot be matched to an invitation.', out);
      return;
    }
    let record: AccessRecord | undefined = cached?.email === email ? cached.record : undefined;
    if (!record) {
      try {
        const snap = await getDoc(doc(db, 'access', email));
        record = snap.exists() ? (snap.data() as AccessRecord) : undefined;
      } catch {
        record = undefined;
      }
    }
    const invited = record?.active === true;
    const isAdmin = invited && record?.role === 'admin';
    if (!invited || !record) {
      try { sessionStorage.removeItem(GATE_CACHE_KEY); } catch {}
      root.classList.add('gated');
      show('Not invited yet', `You are signed in as ${email}, which does not have an invitation. Ask the person who invited you to add this address, or sign in with the one they used.`, out);
      return;
    }
    if (!mayOpen(record, area, areaPolicy(area === ADMIN_AREA ? [] : [area]))) {
      root.classList.add('gated');
      show(area === ADMIN_AREA ? 'Admins only' : 'Not part of your invitation', area === ADMIN_AREA ? 'This page is for the people who invite others. Ask an admin if you need someone added.' : `Your invitation as ${email} does not include this area. Ask the person who invited you if you need it.`, out);
      return;
    }
    try { sessionStorage.setItem(GATE_CACHE_KEY, JSON.stringify({ email, record, config, at: Date.now() })); } catch {}
    void setDoc(doc(db, 'signins', email), { at: serverTimestamp(), uid: user.uid }).catch(() => undefined);
    const ref = doc(db, 'workspaces', user.uid);
    open(user, {
      get: async () => {
        const s = await getDoc(ref);
        return { exists: s.exists(), data: () => s.data() };
      },
      set: async (d) => setDoc(ref, { ...d, at: new Date().toISOString() }),
    }, isAdmin, storeOf(db));
    // Report a problem and, for admins, triage: switched in config/feedback, enforced by the rules.
    void startFeedback(db, { uid: user.uid, email }, isAdmin);
  });
}

void start();
