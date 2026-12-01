/**
 * People: the admin surface every product the factory makes carries for its own people. An admin invites a person
 * by address and name, with a role (member or admin) and, if they like, the areas the person may open; pauses and
 * resumes them; makes them an admin; closes them for good; and switches Report a problem on or off. The roster says
 * who invited each person and when, what was last changed and by whom, and when each last signed in.
 *
 * Nothing here is decided twice. The accounts block decides who may do what to whom (only an active admin, never
 * about themselves, a closed record stays closed); the access-policy block decides which areas a person may open;
 * the audit block chains every change. A store keeps one record per address, access/{email}, and the product's
 * database rules enforce the same decisions where no page can reach: CASES is the table both are tried against.
 *
 * ```mermaid
 * stateDiagram-v2
 *   [*] --> invited: invite
 *   invited --> active: first verified sign-in
 *   invited --> deactivated: pause
 *   active --> deactivated: pause
 *   deactivated --> active: resume
 *   invited --> offboarded: close
 *   active --> offboarded: close
 *   deactivated --> offboarded: close
 *   offboarded --> [*]: the record is kept, the door stays closed
 * ```
 *
 * | Accounts state | Record | Door |
 * | --- | --- | --- |
 * | invited, active | active: true | open |
 * | deactivated | active: false | closed until resumed |
 * | offboarded | active: false | closed for good, record kept |
 */
import { AccessPolicy, type Rule } from '../access-policy/index.ts';
import { Accounts, Refused, type State } from '../accounts/index.ts';

export { Refused };

/** The one organisation a product's people belong to. */
export const ORG = 'people';
export type Role = 'member' | 'admin';
export const ROLES: readonly Role[] = ['member', 'admin'];
/** The area only admins open: the admin surface itself. */
export const ADMIN_AREA = 'admin';
/** The longest name or address a record holds. */
export const MAX_TEXT = 320;

/** One person's record as the store keeps it. Times are milliseconds; the store stamps them with its own clock. */
export interface AccessRecord {
  readonly active: boolean;
  readonly state?: State;
  readonly name?: string;
  readonly role?: string;
  /** The areas the person may open. Absent: every area but the admin surface. */
  readonly areas?: readonly string[];
  readonly invitedBy?: string;
  readonly at?: number;
  readonly changedBy?: string;
  readonly changedAt?: number;
}

export type Op = 'invite' | 'pause' | 'resume' | 'make-admin' | 'close' | 'feedback-on' | 'feedback-off';

export interface Ask {
  readonly op: Op;
  readonly email?: string;
  readonly name?: string;
  readonly role?: Role;
  readonly areas?: readonly string[];
}

/**
 * One write: the document, whether it must not exist yet (create), must exist (update) or either (set), and its
 * fields. The store adds `at` (on create) and `changedAt`, each from its own clock, and appends `audit` to the chain.
 */
export interface Change {
  readonly path: string;
  readonly mode: 'create' | 'update' | 'set';
  readonly fields: Readonly<Record<string, unknown>>;
  readonly audit: { readonly actor: string; readonly action: string; readonly target: string; readonly detail?: Readonly<Record<string, unknown>> };
}

/** One person on the roster. */
export interface Person {
  readonly email: string;
  readonly name: string;
  readonly state: State;
  readonly role: Role;
  readonly areas?: readonly string[];
  readonly invitedBy?: string;
  readonly at?: number;
  readonly changedBy?: string;
  readonly changedAt?: number;
  readonly lastSignIn?: number;
}

const norm = (e: string) => e.trim().toLowerCase();
const roleOf = (r: AccessRecord): Role => (r.role === 'admin' ? 'admin' : 'member');

/** A record's state; an invitation whose holder has signed in is active. A record without a state reads from `active`. */
export function stateOf(r: AccessRecord, signedIn: boolean): State {
  const s = r.state ?? (r.active ? 'active' : 'deactivated');
  return s === 'invited' && signedIn ? 'active' : s;
}

/** The rules that decide which areas a person opens: the admin surface for admins, every other area by grant. */
export function areaPolicy(areas: readonly string[]): AccessPolicy {
  // Opening an area is a read: nothing here grants a write.
  const rule = (id: string, subject: string[][]): Rule => ({ id, path: [`/${id}`, `/${id}/*`], methods: ['GET'], subject, policy: 'one_factor' });
  return new AccessPolicy({ rules: [rule(ADMIN_AREA, [['group:admin']]), ...areas.map((x) => rule(x, [['group:admin'], ['group:all-areas'], [`group:area:${x}`]]))] });
}

/** Whether a person whose record this is may open an area: only while the door is open, and only areas granted. */
export function mayOpen(r: AccessRecord | undefined, area: string, policy: AccessPolicy): boolean {
  if (!r?.active || stateOf(r, true) !== 'active') return false;
  const groups = roleOf(r) === 'admin' ? ['admin'] : r.areas ? r.areas.map((x) => `area:${x}`) : ['all-areas'];
  return policy.decide({ host: ORG, path: `/${area}`, method: 'GET', subject: { user: ORG, groups, level: 'one_factor' } }, 0).action === 'allow';
}

/** The write a change makes, whether or not it is allowed: the same write the database rules are tried against. */
export function write(by: string, ask: Ask): Change {
  const me = norm(by);
  if (ask.op === 'feedback-on' || ask.op === 'feedback-off') {
    const enabled = ask.op === 'feedback-on';
    return { path: 'config/feedback', mode: 'set', fields: { enabled, changedBy: me }, audit: { actor: me, action: ask.op, target: 'config/feedback' } };
  }
  const email = norm(ask.email ?? '');
  const path = `access/${email}`;
  const audit = { actor: me, action: ask.op, target: email };
  if (ask.op === 'invite') {
    const role = ask.role ?? 'member';
    const areas = ask.areas ? { areas: [...new Set(ask.areas)] } : {};
    const fields = { active: true, state: 'invited', name: (ask.name ?? '').trim() || email, role, ...areas, invitedBy: me, changedBy: me };
    return { path, mode: 'create', fields, audit: { ...audit, detail: { role, ...areas } } };
  }
  const fields: Record<Exclude<Op, 'invite' | 'feedback-on' | 'feedback-off'>, Record<string, unknown>> = {
    pause: { active: false, state: 'deactivated' },
    resume: { active: true, state: 'active' },
    'make-admin': { role: 'admin' },
    close: { active: false, state: 'offboarded' },
  };
  return { path, mode: 'update', fields: { ...fields[ask.op], changedBy: me }, audit };
}

/** A product's people, loaded from its store, deciding each change before it is written. */
export class People {
  readonly areas: readonly string[];
  readonly policy: AccessPolicy;
  private readonly a: Accounts;
  private readonly records: ReadonlyMap<string, AccessRecord>;
  private readonly seen: Readonly<Record<string, number>>;

  /** `records` by address; `seen`, when each address last signed in (ms). */
  constructor(o: { areas: readonly string[]; records: Readonly<Record<string, AccessRecord>>; seen?: Readonly<Record<string, number>> }) {
    this.areas = o.areas;
    this.policy = areaPolicy(o.areas);
    this.seen = o.seen ?? {};
    this.records = new Map(Object.entries(o.records).map(([e, r]) => [norm(e), r]));
    // Google sign-in proves the address: no passwords are kept and no links are sent, so these hooks are never used.
    const never = Promise.resolve.bind(Promise) as (x?: unknown) => Promise<never>;
    this.a = new Accounts({ send: never, hash: never, check: never }, { baseUrl: ORG });
    this.a.restore(
      ORG,
      [...this.records].map(([email, r]) => ({ email, name: r.name ?? email, state: stateOf(r, email in this.seen), roles: [roleOf(r)], since: 0 })),
    );
  }

  private id(email: string): string {
    return this.a.byEmail(email)?.id ?? email;
  }

  /** Whether this address belongs to an active admin. */
  isAdmin(email: string): boolean {
    const a = this.a.byEmail(email);
    return a?.state === 'active' && this.a.rolesIn(a.id, ORG).includes('admin');
  }

  /** Decides a change and returns the write it makes, or throws Refused with the reason. */
  async apply(by: string, ask: Ask): Promise<Change> {
    const me = this.id(by);
    const who = this.id(norm(String(ask.email)));
    if (ask.op === 'invite') {
      const role = ask.role ?? 'member';
      if (!ROLES.includes(role)) throw new Refused('the role is member or admin');
      for (const x of ask.areas ?? []) if (!this.areas.includes(x)) throw new Refused(`${x} is not an area here`);
      if ((ask.name?.trim().length ?? 0) > MAX_TEXT || (ask.email?.trim().length ?? 0) > MAX_TEXT) throw new Refused(`a name or address is at most ${MAX_TEXT} characters`);
      this.a.inviteVerified(me, ORG, String(ask.email), role, ask.name ?? '');
    } else if (ask.op === 'pause') await this.a.pause(me, ORG, who);
    else if (ask.op === 'resume') this.a.resume(me, ORG, who);
    else if (ask.op === 'close') await this.a.close(me, ORG, who);
    else if (ask.op === 'make-admin') {
      if (this.a.rolesIn(who, ORG).includes('admin')) throw new Refused('already an admin');
      this.a.setRole(me, ORG, who, 'admin');
    } else if (!this.isAdmin(by)) throw new Refused('only an active admin switches reporting');
    return write(by, ask);
  }

  /** Whether a person may open an area now. */
  canOpen(email: string, area: string): boolean {
    return mayOpen(this.records.get(norm(email)), area, this.policy);
  }

  /** Everyone, by address: their state, role, areas, who invited them and when, the last change, the last sign-in. */
  roster(): Person[] {
    return this.a
      .rows(ORG)
      .map((row): Person => {
        // A person invited since the records were read has no record yet: accounts holds what there is.
        const r: Partial<AccessRecord> = this.records.get(row.email) ?? {};
        const keep = <K extends keyof AccessRecord>(k: K) => (r[k] === undefined ? {} : { [k]: r[k] });
        const last = this.seen[row.email];
        return { email: row.email, name: row.name, state: row.state, role: (row.roles[0] as Role | undefined) ?? roleOf(r as AccessRecord), ...keep('areas'), ...keep('invitedBy'), ...keep('at'), ...keep('changedBy'), ...keep('changedAt'), ...(last === undefined ? {} : { lastSignIn: last }) };
      })
      .sort((x, y) => x.email.localeCompare(y.email));
  }
}

// ---------------------------------------------------------------- the cases the block and the rules both answer

/** The people the cases start from. Everyone who acts in them has signed in (SIGNED_IN). */
export const SEED: Readonly<Record<string, AccessRecord>> = {
  'admin@example.com': { active: true, state: 'active', name: 'Admin', role: 'admin' },
  'admin2@example.com': { active: true, state: 'active', name: 'Second admin', role: 'admin' },
  'member@example.com': { active: true, state: 'active', name: 'Member', role: 'member' },
  'invited@example.com': { active: true, state: 'invited', name: 'Invited', role: 'member' },
  'paused@example.com': { active: false, state: 'deactivated', name: 'Paused', role: 'member' },
  'pausedadmin@example.com': { active: false, state: 'deactivated', name: 'Paused admin', role: 'admin' },
  'closed@example.com': { active: false, state: 'offboarded', name: 'Closed', role: 'member' },
};
export const SIGNED_IN: readonly string[] = ['admin@example.com', 'admin2@example.com', 'member@example.com', 'pausedadmin@example.com'];

/** Each change, who asks for it, and whether it is allowed: the accounts block and the database rules must agree. */
export const CASES: readonly { readonly why: string; readonly by: string; readonly ask: Ask; readonly allowed: boolean }[] = [
  { why: 'an admin invites a member', by: 'admin@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New' }, allowed: true },
  { why: 'an admin invites an admin, with areas', by: 'admin@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New', role: 'admin', areas: ['cpl'] }, allowed: true },
  { why: 'nobody invites themselves', by: 'admin@example.com', ask: { op: 'invite', email: 'admin@example.com', name: 'Me', role: 'admin' }, allowed: false },
  { why: 'a member cannot invite', by: 'member@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New' }, allowed: false },
  { why: 'a paused admin cannot invite', by: 'pausedadmin@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New' }, allowed: false },
  { why: 'someone with no record cannot invite', by: 'stranger@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New' }, allowed: false },
  { why: 'an invitation never overwrites a person', by: 'admin@example.com', ask: { op: 'invite', email: 'member@example.com', name: 'Again' }, allowed: false },
  { why: 'a closed record is not invited again', by: 'admin@example.com', ask: { op: 'invite', email: 'closed@example.com', name: 'Back' }, allowed: false },
  { why: 'there is no third role', by: 'admin@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'New', role: 'owner' as Role }, allowed: false },
  { why: 'a name has a limit', by: 'admin@example.com', ask: { op: 'invite', email: 'new@example.com', name: 'x'.repeat(MAX_TEXT + 1) }, allowed: false },
  { why: 'an admin pauses a member', by: 'admin@example.com', ask: { op: 'pause', email: 'member@example.com' }, allowed: true },
  { why: 'an admin pauses an invitation not yet taken', by: 'admin@example.com', ask: { op: 'pause', email: 'invited@example.com' }, allowed: true },
  { why: 'an admin pauses another admin', by: 'admin@example.com', ask: { op: 'pause', email: 'admin2@example.com' }, allowed: true },
  { why: 'nobody pauses themselves', by: 'admin@example.com', ask: { op: 'pause', email: 'admin@example.com' }, allowed: false },
  { why: 'a member cannot pause', by: 'member@example.com', ask: { op: 'pause', email: 'admin@example.com' }, allowed: false },
  { why: 'a paused person is not paused twice', by: 'admin@example.com', ask: { op: 'pause', email: 'paused@example.com' }, allowed: false },
  { why: 'an admin resumes a paused person', by: 'admin@example.com', ask: { op: 'resume', email: 'paused@example.com' }, allowed: true },
  { why: 'an active person is not resumed', by: 'admin@example.com', ask: { op: 'resume', email: 'member@example.com' }, allowed: false },
  { why: 'an invitation is not resumed', by: 'admin@example.com', ask: { op: 'resume', email: 'invited@example.com' }, allowed: false },
  { why: 'a paused admin cannot resume themselves', by: 'pausedadmin@example.com', ask: { op: 'resume', email: 'pausedadmin@example.com' }, allowed: false },
  { why: 'a closed record is not resumed', by: 'admin@example.com', ask: { op: 'resume', email: 'closed@example.com' }, allowed: false },
  { why: 'an admin makes a member an admin', by: 'admin@example.com', ask: { op: 'make-admin', email: 'member@example.com' }, allowed: true },
  { why: 'an admin makes an invited person an admin', by: 'admin@example.com', ask: { op: 'make-admin', email: 'invited@example.com' }, allowed: true },
  { why: 'nobody grants themselves admin', by: 'member@example.com', ask: { op: 'make-admin', email: 'member@example.com' }, allowed: false },
  { why: 'an admin is not made admin again', by: 'admin@example.com', ask: { op: 'make-admin', email: 'admin2@example.com' }, allowed: false },
  { why: 'a closed record gets no role', by: 'admin@example.com', ask: { op: 'make-admin', email: 'closed@example.com' }, allowed: false },
  { why: 'an admin closes a member, keeping the record', by: 'admin@example.com', ask: { op: 'close', email: 'member@example.com' }, allowed: true },
  { why: 'an admin closes a paused person', by: 'admin@example.com', ask: { op: 'close', email: 'paused@example.com' }, allowed: true },
  { why: 'a closed record is not closed twice', by: 'admin@example.com', ask: { op: 'close', email: 'closed@example.com' }, allowed: false },
  { why: 'nobody closes themselves', by: 'admin@example.com', ask: { op: 'close', email: 'admin@example.com' }, allowed: false },
  { why: 'an admin switches reporting on', by: 'admin@example.com', ask: { op: 'feedback-on' }, allowed: true },
  { why: 'an admin switches reporting off', by: 'admin@example.com', ask: { op: 'feedback-off' }, allowed: true },
  { why: 'a member cannot switch reporting', by: 'member@example.com', ask: { op: 'feedback-on' }, allowed: false },
  { why: 'a paused admin cannot switch reporting', by: 'pausedadmin@example.com', ask: { op: 'feedback-off' }, allowed: false },
];
