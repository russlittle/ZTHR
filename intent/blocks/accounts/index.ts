/**
 * Accounts and organisations: sign-up with an emailed confirmation (a sign-up with an address that already has an
 * account looks the same to the caller and tells the owner instead, and sign-in costs the same whether or not the
 * address has an account, so neither reveals who has one), invitations into an organisation with a
 * role, password reset by a single-use expiring link, and a lifecycle (invited, active, deactivated, offboarded)
 * where offboarding removes every membership and grant on the way out. People who belong to several
 * organisations, or hold several roles, switch between them; an admin can act as a person to reproduce a problem,
 * and anyone with break-glass rights can take emergency access, but both are time-boxed, need a written reason,
 * and are recorded and announced.
 *
 * Where a verified identity provider (Google sign-in, say) proves the address, there are no passwords or links: an
 * owner or admin offers a person a membership with a role, and pausing, resuming, changing a role and closing are
 * each refused unless an active owner or admin of the organisation asks, and refused when anyone asks about their
 * own access. rows() and restore() carry an organisation's people to and from a store, offers, pauses and platform
 * deactivations included.
 *
 * Every membership is the person's own choice. An organisation only offers one (inviteVerified, for a new address
 * as for an account that exists); it grants nothing until the person accepts it (join, or an emailed invitation),
 * and it is good only while whoever offered it may still invite there. Until the address has signed in the
 * organisation may pause or re-role its offer; after that it may only withdraw it (close). An offer the person never
 * accepted never shuts them out of anything.
 *
 * An organisation's admin pauses, resumes and closes the membership there and nothing else. The account itself is
 * the platform's: deactivate, reactivate, offboard, grantPlatform and revokePlatform (standing for support and
 * break-glass staff, which no organisation's pause or close touches), and restoreAccess (letting in someone every
 * organisation has shut out, to nothing until one has them again). When a person's last accepted membership
 * closes, what they were given outside memberships goes too (revokeAll), unless they have platform standing.
 *
 * An elevation is taken in an organisation, by someone live there (acting as someone there needs an owner or admin
 * acting as a live member), or outside any organisation by someone with platform standing. Pausing or closing a
 * person in an organisation ends the elevations taken there; the rest end when the person is shut out everywhere,
 * deactivated or offboarded. A paused membership grants nothing until its own organisation resumes it, and a
 * deactivated account holds no roles anywhere. Pausing or closing waits for revokeIn to end what the person holds
 * there; one that fails is reported and kept as a job on the jobs block, retried until it is done, and dropped if
 * the person is resumed first. A closed membership is kept as a record in its organisation alone, so each
 * organisation lists its own people, closed ones included, and never anyone else's.
 *
 * One check decides whether a person gets in (admit), and every way in uses it: a password, a verified address, a
 * reset or invitation link, a session the product resumes, and acting as someone. Nobody gets in whose account is
 * not active, or who has accepted memberships and is paused or closed in every one, unless they have platform
 * standing, the platform restored their access, or an organisation has an offer open for them to accept. Nobody is
 * sent a reset link who could not use it, and nobody is acted as who could not get in.
 *
 * ```mermaid
 * flowchart TD
 *   W[password, verified address, reset or invitation link, resumed session, act-as] --> S{account active?}
 *   S -- no --> R[refused]
 *   S -- yes --> P{platform standing, or access restored by the platform?}
 *   P -- yes --> A[admitted]
 *   P -- no --> L{a live accepted membership, or an open offer?}
 *   L -- yes --> A
 *   L -- no --> H{ever accepted a membership?}
 *   H -- no --> A
 *   H -- yes --> R
 * ```
 *
 * ```mermaid
 * erDiagram
 *   ACCOUNT ||--o{ MEMBERSHIP : "offered or accepted"
 *   ACCOUNT ||--o{ CLOSED : "records of accepted memberships"
 *   ACCOUNT ||--o{ ELEVATION : "takes, or is acted as"
 *   ORG ||--o{ MEMBERSHIP : has
 *   ORG ||--o{ CLOSED : keeps
 *   ACCOUNT { string id string state bool platform bool reopened }
 *   MEMBERSHIP { string org string account strings roles bool paused bool offered string invitedBy }
 *   CLOSED { string org string account number since }
 *   ELEVATION { string kind string by string as string org number until }
 * ```
 */
import { createHash, randomBytes } from 'node:crypto';
import { parseAddress } from '../email-address/index.ts';
import { Queue } from '../jobs/index.ts';

export type State = 'invited' | 'active' | 'deactivated' | 'offboarded';

export interface Account {
  readonly id: string;
  email: string;
  name: string;
  state: State;
  emailConfirmed: boolean;
  passwordHash?: string;
  readonly created: number;
  /** The organisation and role in use now, chosen among their memberships. */
  current?: { org: string; role: string };
  /** Platform standing (support, break-glass staff): set only by the platform; no organisation shuts it out. */
  platform?: true;
  /** The platform let them in after every organisation shut them out; cleared when a membership is accepted. */
  reopened?: true;
}

export interface Membership {
  readonly org: string;
  readonly account: string;
  roles: string[];
  readonly since: number;
  /** Who added them, when they were added with inviteVerified (an account id, or the address a store kept). */
  readonly invitedBy?: string;
  /** Paused in this organisation alone: the membership grants nothing until resumed. */
  paused?: true;
  /** Offered and not yet accepted: grants nothing, and never shuts the person out. */
  offered?: true;
}

/** A membership that was closed, kept as a record in its organisation. */
export interface Closed {
  readonly org: string;
  readonly account: string;
  readonly since: number;
}

export interface Org {
  readonly id: string;
  name: string;
  readonly created: number;
}

interface Pending {
  readonly purpose: 'confirm' | 'reset' | 'invite';
  readonly account: string;
  readonly org?: string;
  readonly role?: string;
  /** Who sent an invitation: it is good only while they still may invite into that organisation. */
  readonly by?: string;
  readonly expires: number;
}

/** A time-boxed elevation: acting as someone, or emergency access. */
export interface Elevation {
  readonly id: string;
  readonly kind: 'act-as' | 'break-glass';
  readonly by: string;
  readonly as?: string;
  readonly reason: string;
  /** The organisation it was taken in: pausing or closing the person there ends it. None: taken with platform standing. */
  readonly org?: string;
  readonly from: number;
  readonly until: number;
  ended?: number;
}

/** One person in an organisation as a store keeps them. A closed account has no roles and is kept as a record. */
export interface Row {
  readonly email: string;
  readonly name: string;
  readonly state: State;
  readonly roles: readonly string[];
  readonly since: number;
  /** The address of whoever added them. */
  readonly invitedBy?: string;
  /** The account's own state, where `state` does not tell it (a platform deactivation, an offer to an active account). */
  readonly account?: State;
  /** With `account`, whether this organisation has paused them. */
  readonly paused?: true;
  /** An offer the person has not accepted, to an account that has signed in. */
  readonly offered?: true;
}

export class Refused extends Error {
  constructor(why: string) {
    super(why);
  }
}

/**
 * What a message to a person is for: a link to confirm, reset or accept, or "signup-attempt", telling the owner of
 * an address that someone tried to sign up with it (the link is to sign in or reset the password).
 */
export type Purpose = Pending['purpose'] | 'signup-attempt';

export interface Hooks {
  /** Send a message with a link to a person: confirmation, reset, invitation, or a sign-up attempt notice. */
  readonly send: (to: string, purpose: Purpose, link: string) => Promise<void>;
  /** Hash and check passwords (the grants block's scrypt). */
  readonly hash: (pw: string) => Promise<string>;
  readonly check: (pw: string, hash: string) => Promise<boolean>;
  /** Every change worth an audit entry. */
  readonly record?: (actor: string, action: string, target: string, detail?: Record<string, unknown>) => Promise<void>;
  /** Announce an elevation to the people who must know (security, the person acted as). */
  readonly announce?: (e: Elevation) => Promise<void>;
  /**
   * Remove everything a person was given outside memberships (shares, keys, devices) when they are offboarded, or
   * when their last accepted membership closes and they have no platform standing.
   */
  readonly revokeAll?: (account: string, signal: AbortSignal) => Promise<void>;
  /**
   * End what a person holds in one organisation (its sessions, grants) when that organisation pauses or closes them.
   * `signal` is aborted when the attempt runs out of time, or when the person is resumed there first: check it at the
   * moment the sessions are ended, and end nothing once it is aborted.
   */
  readonly revokeIn?: (account: string, org: string, signal: AbortSignal) => Promise<void>;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** The job kind a revocation that failed is kept as. */
export const REVOKE = 'accounts.revoke';
/**
 * A revocation still owed: what one organisation gave (org), or everything outside memberships (no org). The person
 * is named by address, the key that survives a restart; account ids are this process's own.
 */
interface Revocation {
  readonly email: string;
  readonly org?: string;
}
/** Marks a promise handled, so a caller that does not wait leaves no unhandled rejection; returns it unchanged. */
const handled = <T>(p: Promise<T>): Promise<T> => {
  p.catch(() => undefined);
  return p;
};
const norm = (e: string) => e.trim().toLowerCase();
/** A bare address the email-address block reads as itself: no name, comment, quoting or international domain. */
const plainAddress = (s: string): boolean => {
  try {
    return parseAddress(s).address === s;
  } catch {
    return false;
  }
};

export class Accounts {
  readonly accounts = new Map<string, Account>();
  readonly orgs = new Map<string, Org>();
  readonly memberships: Membership[] = [];
  /** Closed memberships: each organisation keeps the record of the people it closed. */
  readonly closed: Closed[] = [];
  readonly elevations: Elevation[] = [];
  /** The jobs this block keeps its owed revocations on. */
  readonly jobs: Queue;
  /** The addresses whose owed revocations a retry is running now: one at a time per person. */
  private readonly busy = new Set<string>();
  /** The revocation attempts in flight, by address and organisation, so a resume can call them off. */
  private readonly inflight = new Map<string, AbortController>();
  private readonly timeoutMs: number;
  private readonly pending = new Map<string, Pending>();
  private readonly h: Hooks;
  private readonly now: () => number;
  private readonly base: string;
  private seq = 0;
  private lastSweep = -Infinity;
  /** A hash of a random password, checked against when an email has no password, so sign-in always costs one check. */
  private readonly dummy: Promise<string>;

  /**
   * `jobs` is the queue owed revocations are kept on, the block's own: keep its jobs durable (save them with the
   * accounts, load them into the queue at start) and tick it from a worker. Each revocation attempt is given up after
   * `revokeTimeoutMs` (default 30 seconds) and stays owed.
   */
  constructor(h: Hooks, o: { now?: () => number; baseUrl: string; jobs?: Queue; revokeTimeoutMs?: number }) {
    this.h = h;
    this.now = o.now ?? Date.now;
    this.base = o.baseUrl.replace(/\/$/, '');
    this.timeoutMs = o.revokeTimeoutMs ?? 30_000;
    this.jobs = o.jobs ?? new Queue({ now: this.now });
    // Found by address. One not loaded here yet, or a process with no hook for it, leaves the revocation owed.
    this.jobs.handle(REVOKE, async (payload) => {
      const x = payload as Revocation;
      const a = this.byEmail(x.email);
      if (!a) throw new Error(`${x.email} is not loaded here; the revocation stays owed`);
      if (!this.owed(a.id, x.org)) return;
      if (!(x.org === undefined ? this.h.revokeAll : this.h.revokeIn)) throw new Error('there is no revocation hook here; the revocation stays owed');
      await this.attempt(a, x.org);
    });
    this.dummy = h.hash(randomBytes(18).toString('base64url'));
    // Awaited at sign-in, where a failure surfaces; never an unhandled rejection meanwhile.
    this.dummy.catch(() => undefined);
  }

  private id(p: string) {
    return `${p}_${++this.seq}`;
  }

  byEmail(email: string): Account | undefined {
    return [...this.accounts.values()].find((a) => a.email === norm(email));
  }

  /** Forgets every link that has expired unused; returns how many. Runs on its own as links are made. */
  sweep(): number {
    const t = this.now();
    this.lastSweep = t;
    let n = 0;
    for (const [k, p] of this.pending)
      if (p.expires < t) {
        this.pending.delete(k);
        n++;
      }
    return n;
  }

  private async link(purpose: Pending['purpose'], account: Account, ttlMs: number, extra: Partial<Pending> = {}): Promise<string> {
    if (this.now() - this.lastSweep >= 60_000) this.sweep();
    const token = randomBytes(24).toString('base64url');
    this.pending.set(sha(token), { purpose, account: account.id, expires: this.now() + ttlMs, ...extra });
    const link = `${this.base}/${purpose}/${token}`;
    await this.h.send(account.email, purpose, link);
    return token;
  }

  /** Takes a link's token once: it works for its purpose, before it expires, and never again. */
  private take(token: string, purpose: Pending['purpose']): Pending {
    const k = sha(token);
    const p = this.pending.get(k);
    if (!p || p.purpose !== purpose) throw new Refused('that link is not valid');
    this.pending.delete(k);
    if (p.expires < this.now()) throw new Refused('that link has expired; ask for a new one');
    return p;
  }

  /**
   * Signs a person up and sends the confirmation link. When the address already has an account, the caller gets an
   * account of the same shape that is not kept (a fresh id, unconfirmed, the hash of the password just typed, as a
   * new sign-up would return), and the owner of the address is sent a "signup-attempt" notice in place of a
   * confirmation, so sign-up cannot be used to find out who has an account. The caller shows "check your email"
   * either way.
   */
  async signUp(email: string, name: string, password: string): Promise<Account> {
    const existing = this.byEmail(email);
    const passwordHash = await this.h.hash(password);
    const a: Account = { id: this.id('acct'), email: norm(email), name: name.trim(), state: 'active', emailConfirmed: false, passwordHash, created: this.now() };
    if (existing) {
      await this.h.send(existing.email, 'signup-attempt', `${this.base}/signin`);
      await this.h.record?.('*', 'sign-up-attempt', existing.id);
      return a;
    }
    this.accounts.set(a.id, a);
    await this.link('confirm', a, 7 * 86_400_000);
    await this.h.record?.(a.id, 'sign-up', a.id);
    return a;
  }

  async confirm(token: string): Promise<Account> {
    const p = this.take(token, 'confirm');
    const a = this.accounts.get(p.account)!;
    a.emailConfirmed = true;
    return a;
  }

  /** Signs in; an unknown address, or one with no password yet, is checked against a dummy hash at the same cost. */
  async signIn(email: string, password: string): Promise<Account> {
    const a = this.byEmail(email);
    if (!a || !a.passwordHash) {
      await this.h.check(password, await this.dummy);
      throw new Refused('that email and password do not sign in');
    }
    if (!(await this.h.check(password, a.passwordHash))) throw new Refused('that email and password do not sign in');
    return this.admit(a.id);
  }

  /**
   * Whether the person accepted memberships and every one has been paused or closed, with no platform standing, no
   * access restored by the platform, and no open offer whose sender may still invite there.
   */
  private shutOut(a: Account): boolean {
    if (a.platform || a.reopened) return false;
    const mine = this.memberships.filter((m) => m.account === a.id);
    if (mine.some((m) => !m.paused && (!m.offered || this.honoured(m)))) return false;
    return mine.some((m) => !m.offered) || this.closed.some((c) => c.account === a.id);
  }

  /**
   * The one check every way in uses, and the one a product calls when it resumes a session: the account is active
   * and not shut out. Returns the account, or refuses.
   */
  admit(account: string): Account {
    const a = this.accounts.get(account);
    if (a?.state === 'invited') throw new Refused('accept your invitation first');
    if (a?.state !== 'active' || this.shutOut(a)) throw new Refused('this account is not active');
    return a;
  }

  /** Always answers the same, whether or not the email has an account; no link goes to someone who could not use it. */
  async requestReset(email: string): Promise<void> {
    const a = this.byEmail(email);
    if (a && a.state === 'active' && !this.shutOut(a)) await this.link('reset', a, 3_600_000);
  }

  async reset(token: string, password: string): Promise<Account> {
    const p = this.take(token, 'reset');
    const a = this.admit(p.account);
    // Every other reset link for the account is spent with this one, so an older link cannot reset it again.
    for (const [k, x] of this.pending) if (x.account === a.id && x.purpose === 'reset') this.pending.delete(k);
    a.passwordHash = await this.h.hash(password);
    a.emailConfirmed = true;
    await this.h.record?.(a.id, 'password-reset', a.id);
    return a;
  }

  createOrg(name: string, owner: string): Org {
    const o: Org = { id: this.id('org'), name, created: this.now() };
    this.orgs.set(o.id, o);
    this.memberships.push({ org: o.id, account: owner, roles: ['owner'], since: this.now() });
    const a = this.accounts.get(owner);
    if (a && !a.current) a.current = { org: o.id, role: 'owner' };
    return o;
  }

  /** Invites someone into an organisation with a role (only an owner grants "owner"); they set a password when they accept. */
  async invite(by: string, org: string, email: string, role: string): Promise<Account> {
    this.mayInvite(this.accounts.get(by), org, [role]);
    let a = this.byEmail(email);
    if (!a) {
      a = { id: this.id('acct'), email: norm(email), name: '', state: 'invited', emailConfirmed: false, created: this.now() };
      this.accounts.set(a.id, a);
    }
    await this.link('invite', a, 14 * 86_400_000, { org, role, by });
    await this.h.record?.(by, 'invite', a.id, { org, role });
    return a;
  }

  /** Refuses unless the person is an active owner or admin there, and an owner when the roles include owner. */
  private mayInvite(by: Account | undefined, org: string, roles: readonly string[]): void {
    if (by?.state !== 'active') throw new Refused('only an active account invites people');
    const mine = this.rolesIn(by.id, org);
    if (!mine.some((r) => r === 'owner' || r === 'admin')) throw new Refused('only an owner or admin invites people');
    if (roles.includes('owner') && !mine.includes('owner')) throw new Refused('only an owner makes someone an owner');
  }

  /** An offer's sender, found by the address it keeps. */
  private sender(m: Membership): Account | undefined {
    return m.invitedBy === undefined ? undefined : this.byEmail(m.invitedBy);
  }

  /** Whether an offer's sender may still invite there, so the offer can still be accepted. */
  private honoured(m: Membership): boolean {
    try {
      this.mayInvite(this.sender(m), m.org, m.roles);
      return true;
    } catch {
      return false;
    }
  }

  /** Refuses an invitation or offer whose sender may no longer invite there. */
  private stillInvited(by: Account | undefined, org: string, roles: readonly string[]): void {
    try {
      this.mayInvite(by, org, roles);
    } catch {
      throw new Refused('whoever invited you can no longer do so; ask for a new invitation');
    }
  }

  /**
   * Accepts an invitation: the person's own consent to the membership. Refused when the account was closed, when
   * they are paused there, when whoever invited them may no longer invite, or when they could not get in.
   */
  async accept(token: string, o: { name?: string; password?: string } = {}): Promise<Account> {
    const p = this.take(token, 'invite');
    const a = this.accounts.get(p.account)!;
    if (a.state === 'offboarded' || this.closedIn(a.id, p.org!)) throw new Refused('this account was closed');
    const m = this.memberships.find((x) => x.org === p.org && x.account === a.id);
    if (m?.paused) throw new Refused('you are paused there');
    this.stillInvited(this.accounts.get(p.by!), p.org!, [p.role!]);
    if (a.state !== 'invited') this.admit(a.id);
    if (a.state === 'invited') {
      if (!o.password) throw new Refused('choose a password to accept');
      a.passwordHash = await this.h.hash(o.password);
      a.name = o.name?.trim() || a.email;
      a.state = 'active';
    }
    a.emailConfirmed = true;
    delete a.reopened;
    if (m) {
      m.roles = [...new Set([...m.roles, p.role!])];
      delete m.offered;
    } else this.memberships.push({ org: p.org!, account: a.id, roles: [p.role!], since: this.now() });
    a.current ??= { org: p.org!, role: p.role! };
    return a;
  }

  /** Whether a membership grants its roles now: accepted, not paused, and the account not deactivated. */
  private live(m: Membership | undefined): m is Membership {
    return m !== undefined && !m.paused && !m.offered && this.accounts.get(m.account)?.state !== 'deactivated';
  }

  /** The roles a person holds in an organisation now: none where they are paused, have not accepted, or are deactivated. */
  rolesIn(account: string, org: string): string[] {
    const m = this.memberships.find((x) => x.org === org && x.account === account);
    return this.live(m) ? m.roles : [];
  }

  private closedIn(account: string, org: string): boolean {
    return this.closed.some((c) => c.org === org && c.account === account);
  }

  /** The organisations and roles a person can switch between, for the top bar. */
  choices(account: string): { org: string; name: string; role: string }[] {
    return this.memberships.filter((m) => m.account === account && this.live(m)).flatMap((m) => m.roles.map((role) => ({ org: m.org, name: this.orgs.get(m.org)?.name ?? m.org, role })));
  }

  switchTo(account: string, org: string, role: string): void {
    if (!this.rolesIn(account, org).includes(role)) throw new Refused('you do not hold that role there');
    this.accounts.get(account)!.current = { org, role };
  }

  deactivate(by: string, account: string): void {
    const a = this.accounts.get(account);
    if (!a || a.state !== 'active') throw new Refused('only an active account can be deactivated');
    a.state = 'deactivated';
    this.endElevationsOf(account);
    void this.h.record?.(by, 'deactivate', account);
  }

  reactivate(by: string, account: string): void {
    const a = this.accounts.get(account);
    if (!a || a.state !== 'deactivated') throw new Refused('only a deactivated account can be reactivated');
    a.state = 'active';
    void this.h.record?.(by, 'reactivate', account);
  }

  /** Gives an account platform standing (support, break-glass staff). Only the platform calls this. */
  grantPlatform(by: string, account: string): void {
    const a = this.accounts.get(account);
    if (a?.state !== 'active') throw new Refused('only an active account is given platform standing');
    a.platform = true;
    void this.h.record?.(by, 'grant-platform', account);
  }

  /**
   * Takes platform standing away, ending the elevations taken with it; with no accepted membership left, what they
   * were given outside memberships goes too (revokeAll), owed if that fails. Only the platform calls this. Refusals
   * are thrown at once; the promise settles when the revocation does.
   */
  revokePlatform(by: string, account: string): Promise<void> {
    const a = this.accounts.get(account);
    if (!a?.platform) throw new Refused('they have no platform standing');
    delete a.platform;
    this.endElevationsOf(account, (e) => e.org === undefined);
    void this.h.record?.(by, 'revoke-platform', account);
    return handled(this.owed(account, undefined) ? this.settle('revoke-platform', [this.revoking(a, undefined)]) : Promise.resolve());
  }

  /**
   * Lets in someone every organisation they accepted has paused or closed, to nothing until an organisation has them
   * again; the organisations' pauses and closes stand. Only the platform calls this.
   */
  restoreAccess(by: string, account: string): void {
    const a = this.accounts.get(account);
    if (a?.state !== 'active' || !this.shutOut(a)) throw new Refused('they are not shut out');
    a.reopened = true;
    void this.h.record?.(by, 'restore-access', account);
  }

  /** Closes an account for good: every membership and every grant goes, and it cannot sign in again. */
  async offboard(by: string, account: string): Promise<void> {
    const a = this.accounts.get(account);
    if (!a) throw new Refused('no such account');
    for (let i = this.memberships.length - 1; i >= 0; i--) if (this.memberships[i]!.account === account) this.closeMembership(i);
    await this.attempt(a, undefined);
    a.state = 'offboarded';
    delete a.passwordHash;
    delete a.current;
    this.endElevationsOf(account);
    for (const [k, p] of this.pending) if (p.account === account) this.pending.delete(k);
    await this.h.record?.(by, 'offboard', account);
  }

  /**
   * Starts acting as someone (support) or emergency access (break-glass): time-boxed, reasoned, recorded, announced.
   * The person asking must get in (admit), and nobody acts as someone who could not. Taken in an organisation
   * (`org`), it needs a live membership there, and acting as someone there needs an owner or admin acting as a
   * live member. Taken outside any organisation, it needs platform standing.
   */
  async elevate(kind: Elevation['kind'], by: string, o: { as?: string; reason: string; minutes: number; org?: string }): Promise<Elevation> {
    if (o.reason.trim().length < 15) throw new Refused('write the reason in a sentence: it is recorded and reviewed');
    if (!Number.isFinite(o.minutes) || o.minutes < 1 || o.minutes > (kind === 'break-glass' ? 240 : 60)) throw new Refused(`${kind} lasts at most ${kind === 'break-glass' ? 4 : 1} hour${kind === 'break-glass' ? 's' : ''}`);
    if (kind === 'act-as' && (!o.as || !this.accounts.has(o.as))) throw new Refused('name the person to act as');
    if (o.as === by) throw new Refused('you cannot act as yourself');
    const actor = this.admit(by);
    if (kind === 'act-as') {
      try {
        this.admit(o.as!);
      } catch {
        throw new Refused('they cannot get in, so nobody acts as them');
      }
    }
    if (o.org === undefined) {
      if (!actor.platform) throw new Refused('outside an organisation, only someone with platform standing elevates');
    } else {
      const mine = this.rolesIn(by, o.org);
      if (!mine.length) throw new Refused('you hold nothing there');
      if (kind === 'act-as' && !mine.some((r) => r === 'owner' || r === 'admin')) throw new Refused('only an owner or admin acts as someone there');
      if (kind === 'act-as' && !this.rolesIn(o.as!, o.org).length) throw new Refused('they hold nothing there');
    }
    const e: Elevation = { id: this.id('elev'), kind, by, ...(o.as ? { as: o.as } : {}), reason: o.reason.trim(), ...(o.org === undefined ? {} : { org: o.org }), from: this.now(), until: this.now() + o.minutes * 60_000 };
    this.elevations.push(e);
    await this.h.record?.(by, kind, o.as ?? '*', { reason: e.reason, until: e.until, ...(o.org === undefined ? {} : { org: o.org }) });
    await this.h.announce?.(e);
    return e;
  }

  /** The elevation in force for a person now, if any. */
  active(by: string): Elevation | undefined {
    const t = this.now();
    return this.elevations.find((e) => e.by === by && e.ended === undefined && e.until > t);
  }

  /** Ends the elevations held by, or acting as, an account that can no longer act: those `which` picks, or all. */
  private endElevationsOf(account: string, which: (e: Elevation) => boolean = () => true): void {
    const t = this.now();
    for (const e of this.elevations) if (e.ended === undefined && e.until > t && (e.by === account || e.as === account) && which(e)) e.ended = t;
  }

  end(id: string): void {
    const e = this.elevations.find((x) => x.id === id);
    if (e && e.ended === undefined) e.ended = this.now();
  }

  /** Elevations still waiting for review, oldest first: every one is reviewed after it ends. */
  toReview(): Elevation[] {
    const t = this.now();
    return this.elevations.filter((e) => e.ended !== undefined || e.until <= t).sort((a, b) => a.from - b.from);
  }

  // -------------------------------------------------------------- a verified identity: no passwords, no links

  /** The roles of an active owner or admin of the organisation, who is not asking about themselves; or refused. */
  private manager(by: string, org: string, target?: string): string[] {
    const here = this.memberships.find((m) => m.org === org && m.account === by);
    if (this.accounts.get(by)?.state !== 'active' || here?.paused) throw new Refused('only an active account manages people');
    const mine = this.rolesIn(by, org);
    if (!mine.some((r) => r === 'owner' || r === 'admin')) throw new Refused('only an owner or admin manages people');
    if (target === by) throw new Refused('nobody changes their own access');
    return mine;
  }

  /** The membership here: accepted, or an offer to an address that has not signed in yet; or refused. */
  private member(org: string, account: string): Membership {
    const m = this.memberships.find((x) => x.org === org && x.account === account);
    if (!m) throw new Refused('not a member here');
    if (m.offered && this.accounts.get(account)!.state !== 'invited') throw new Refused('they have not accepted yet');
    return m;
  }

  /** Moves a membership to the closed records of its organisation. */
  private closeMembership(i: number): void {
    const [m] = this.memberships.splice(i, 1);
    this.closed.push({ org: m!.org, account: m!.account, since: m!.since });
  }

  /** When a person can no longer use the organisation they are in now, moves them to what they can still use. */
  private leave(account: string, org: string): void {
    const a = this.accounts.get(account)!;
    if (a.current?.org !== org) return;
    const [next] = this.choices(account);
    if (next) a.current = { org: next.org, role: next.role };
    else delete a.current;
  }

  /**
   * Offers a person a membership with a role (only an owner offers "owner"), for a new address or an account that
   * exists; it grants nothing until the person accepts it (join). Nobody offers themselves one, a closed account
   * stays closed, and a member is given a new role, not invited.
   */
  inviteVerified(by: string, org: string, email: string, role: string, name: string): Account {
    const mine = this.manager(by, org);
    if (role === 'owner' && !mine.includes('owner')) throw new Refused('only an owner makes someone an owner');
    const address = norm(email);
    if (!plainAddress(address)) throw new Refused('give an email address');
    let a = this.byEmail(address);
    if (a?.id === by) throw new Refused('nobody changes their own access');
    if (a?.state === 'offboarded' || (a && this.closedIn(a.id, org))) throw new Refused('this account was closed');
    if (a && this.memberships.some((m) => m.org === org && m.account === a!.id)) throw new Refused('already a member: change their role instead');
    if (!a) {
      a = { id: this.id('acct'), email: address, name: name.trim() || address, state: 'invited', emailConfirmed: false, created: this.now() };
      this.accounts.set(a.id, a);
    }
    this.memberships.push({ org, account: a.id, roles: [role], since: this.now(), invitedBy: this.accounts.get(by)!.email, offered: true });
    void this.h.record?.(by, 'invite', a.id, { org, role });
    return a;
  }

  /**
   * The person accepts a membership an organisation offered them: their consent, given once they are in, while the
   * offer is not paused and whoever made it may still invite there.
   */
  join(account: string, org: string): void {
    const a = this.admit(account);
    const m = this.memberships.find((x) => x.org === org && x.account === account);
    if (!m?.offered) throw new Refused('nothing to accept there');
    if (m.paused) throw new Refused('you are paused there');
    this.stillInvited(this.sender(m), org, m.roles);
    delete m.offered;
    delete a.reopened;
    a.current ??= { org, role: m.roles[0]! };
    void this.h.record?.(account, 'join', account, { org });
  }

  /**
   * A sign-in whose address the identity provider verified. The first one makes an invited address active; it
   * accepts no offer, which the person does with join().
   */
  signInVerified(email: string, verified: boolean): Account {
    if (!verified) throw new Refused('that address is not verified');
    const a = this.byEmail(email);
    if (!a) throw new Refused('that address is not invited');
    if (a.state === 'invited') {
      a.state = 'active';
      a.emailConfirmed = true;
      void this.h.record?.(a.id, 'first-sign-in', a.id);
    }
    return this.admit(a.id);
  }

  /** Replaces a member's role. Only an owner makes someone an owner, and nobody changes their own. */
  setRole(by: string, org: string, account: string, role: string): void {
    const mine = this.manager(by, org, account);
    if (role === 'owner' && !mine.includes('owner')) throw new Refused('only an owner makes someone an owner');
    this.member(org, account).roles = [role];
    void this.h.record?.(by, 'set-role', account, { org, role });
  }

  /**
   * What a person loses when an organisation pauses or closes them: the elevations taken there (all of them, once
   * they are shut out), what they hold there (revokeIn), and, with `everything`, what they were given outside
   * memberships (revokeAll). Settles when the revocations do; one that fails is kept as a job and reported.
   */
  private async shut(by: string, action: string, account: string, org: string, everything: boolean): Promise<void> {
    this.leave(account, org);
    this.endElevationsOf(account, (e) => e.org === org);
    const a = this.accounts.get(account)!;
    if (this.shutOut(a)) this.endElevationsOf(account);
    const recorded = this.h.record?.(by, action, account, { org });
    await this.settle(action, [this.revoking(a, org), ...(everything ? [this.revoking(a, undefined)] : [])], recorded);
  }

  /** Waits for revocations (and an audit entry); reports the first that failed, after every one has settled. */
  private async settle(action: string, revocations: readonly Promise<void>[], recorded?: Promise<void>): Promise<void> {
    const [audit, ...tried] = await Promise.allSettled([recorded, ...revocations]);
    const failed = tried.find((x): x is PromiseRejectedResult => x.status === 'rejected');
    if (failed) throw new Error(`the ${action} is made, but ending what they hold there failed; retryRevocations() tries again`, { cause: failed.reason });
    if (audit!.status === 'rejected') throw audit!.reason;
  }

  /** One revocation now; if it fails, it is kept as a job, and the failure reported. */
  private async revoking(a: Account, org: string | undefined): Promise<void> {
    try {
      await this.attempt(a, org);
    } catch (e) {
      this.jobs.enqueue(REVOKE, { email: a.email, ...(org === undefined ? {} : { org }) } satisfies Revocation, { key: `${a.email}@${org ?? '*'}` });
      throw e;
    }
  }

  /**
   * One attempt at a revocation through its hook (none: nothing to do), given up after the timeout. Its signal is
   * aborted on timeout and when the person is resumed there first.
   */
  private async attempt(a: Account, org: string | undefined): Promise<void> {
    const key = `${a.email}@${org ?? '*'}`;
    const ac = new AbortController();
    this.inflight.set(key, ac);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => {
      timer = setTimeout(() => {
        ac.abort();
        no(new Error(`no answer within ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });
    try {
      await Promise.race([org === undefined ? this.h.revokeAll?.(a.id, ac.signal) : this.h.revokeIn?.(a.id, org, ac.signal), late]);
    } finally {
      clearTimeout(timer);
      if (this.inflight.get(key) === ac) this.inflight.delete(key);
    }
  }

  /** Whether a revocation is still owed: the membership is still paused or closed, or nothing accepted is left. */
  private owed(account: string, org: string | undefined): boolean {
    if (org === undefined) return !this.accounts.get(account)!.platform && !this.memberships.some((m) => m.account === account && !m.offered);
    const m = this.memberships.find((x) => x.org === org && x.account === account);
    return m === undefined || m.paused === true;
  }

  /** The revocations still owed, by address and organisation: failed, and not yet done or found no longer needed. */
  get unrevoked(): { email: string; org?: string }[] {
    return [...this.jobs.jobs.values()].filter((j) => j.kind === REVOKE && j.state !== 'done' && j.state !== 'cancelled').map((j) => ({ ...(j.payload as Revocation) }));
  }

  /**
   * Runs every owed revocation now, the dead ones included; returns how many are still owed. Each person's run one
   * at a time, different people's side by side; a person whose revocations a retry is already running is left to it.
   * A person resumed since is skipped, so their new sessions are not revoked.
   */
  async retryRevocations(): Promise<number> {
    const owed = [...this.jobs.jobs.values()].filter((j) => j.kind === REVOKE);
    for (const j of owed) j.runAt = 0;
    this.jobs.replay((j) => j.kind === REVOKE);
    const byPerson = new Map<string, string[]>();
    for (const j of owed) {
      const email = (j.payload as Revocation).email;
      byPerson.set(email, [...(byPerson.get(email) ?? []), j.id]);
    }
    await Promise.all(
      [...byPerson].filter(([email]) => !this.busy.has(email)).map(async ([email, ids]) => {
        this.busy.add(email);
        try {
          for (const id of ids) await this.jobs.runOne(id);
        } finally {
          this.busy.delete(email);
        }
      }),
    );
    return this.unrevoked.length;
  }

  /**
   * Closes the door on a member here, invited or active, keeping everything; resume() opens it again. Refusals are
   * thrown at once; the promise settles when what they hold here is revoked, and rejects if that fails.
   */
  pause(by: string, org: string, account: string): Promise<void> {
    this.manager(by, org, account);
    const m = this.member(org, account);
    if (m.paused) throw new Refused('already paused here');
    m.paused = true;
    // A caller that does not wait still leaves no unhandled rejection: a failed revocation stays owed as a job.
    return handled(this.shut(by, 'pause', account, org, false));
  }

  /** Opens the door here again: only the organisation that paused a membership resumes it. */
  resume(by: string, org: string, account: string): void {
    this.manager(by, org, account);
    const m = this.member(org, account);
    if (!m.paused) throw new Refused('not paused here');
    delete m.paused;
    // A revocation still running for this door is called off: their new sessions are theirs.
    this.inflight.get(`${this.accounts.get(account)!.email}@${org}`)?.abort();
    void this.h.record?.(by, 'resume', account, { org });
  }

  /**
   * Closes a member for good here: the record is kept and the door stays closed. The account itself is the
   * platform's to close (offboard), even when this was its last organisation; then what they were given outside
   * memberships goes (revokeAll), unless they have platform standing. An offer not yet accepted is withdrawn. Like
   * pause, a caller that does not wait leaves no unhandled rejection.
   */
  close(by: string, org: string, account: string): Promise<void> {
    return handled(this.closing(by, org, account));
  }

  private async closing(by: string, org: string, account: string): Promise<void> {
    this.manager(by, org, account);
    const i = this.memberships.findIndex((x) => x.org === org && x.account === account && x.offered);
    if (i >= 0) {
      this.memberships.splice(i, 1);
      return this.h.record?.(by, 'withdraw', account, { org });
    }
    this.closeMembership(this.memberships.indexOf(this.member(org, account)));
    const last = !this.accounts.get(account)!.platform && !this.memberships.some((m) => m.account === account && !m.offered);
    await this.shut(by, 'close', account, org, last);
  }

  /** The organisation's people as a store keeps them, and the people it closed, whose records it keeps. Nobody else. */
  rows(org: string): Row[] {
    return [...this.accounts.values()].flatMap((a): Row[] => {
      const m = this.memberships.find((x) => x.org === org && x.account === a.id);
      if (!m) {
        const c = this.closed.find((x) => x.org === org && x.account === a.id);
        return c ? [{ email: a.email, name: a.name, state: 'offboarded', roles: [], since: c.since }] : [];
      }
      const by = m.invitedBy;
      const state: State = m.paused ? 'deactivated' : m.offered ? 'invited' : a.state;
      // What `state` says of the account when nothing more is written; anything else is written out.
      const told = state === 'deactivated' ? 'active' : state;
      const own = a.state === told ? {} : { account: a.state, ...(m.paused ? { paused: true as const } : {}) };
      const offer = m.offered && a.state !== 'invited' ? { offered: true as const } : {};
      return [{ email: a.email, name: a.name, state, roles: [...m.roles], since: m.since, ...(by ? { invitedBy: by } : {}), ...own, ...offer }];
    });
  }

  /** Loads an organisation's people from a store. An address listed twice is refused. */
  restore(org: string, rows: readonly Row[]): void {
    for (const r of rows) {
      const email = norm(r.email);
      if (this.byEmail(email)) throw new Refused(`${email} is listed twice`);
      // A person kept as paused is a paused membership: the organisation paused them, not the account. The account's
      // own state, where the row writes it, is kept, so a platform deactivation stays one. An invited address, or a
      // row marked offered, is an offer the person has not accepted.
      const state: State = r.account ?? (r.state === 'deactivated' ? 'active' : r.state);
      const paused = r.account === undefined ? r.state === 'deactivated' : r.paused === true;
      const offered = r.offered === true || state === 'invited';
      const a: Account = { id: this.id('acct'), email, name: r.name, state, emailConfirmed: state !== 'invited', created: r.since };
      this.accounts.set(a.id, a);
      if (r.state === 'offboarded') this.closed.push({ org, account: a.id, since: r.since });
      else this.memberships.push({ org, account: a.id, roles: [...r.roles], since: r.since, ...(r.invitedBy ? { invitedBy: r.invitedBy } : {}), ...(paused ? { paused: true as const } : {}), ...(offered ? { offered: true as const } : {}) });
    }
  }
}
