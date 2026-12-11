/**
 * The invitation door, checked by the receiver itself: the same door the studio's pages show (intent/src/gate.ts),
 * held where no page can reach. A request is let through only when it carries a Firebase ID token for this project,
 * signed by Google's published keys, for a verified address, whose invitation at access/{email} is open and includes
 * the area asked for. The people block decides that last part, exactly as it does for the page.
 *
 * The token is checked with the jwt block (RS256 only, issuer and audience this project, expiry, a subject). Google's
 * keys are fetched once and refreshed when an unknown key id appears, at most once a minute. An invitation is read
 * from Firestore with the receiver's own service account and kept for a minute, so pausing someone on the People page
 * closes this door within a minute.
 */
import { createPublicKey, type JsonWebKey, type KeyObject } from 'node:crypto';
import { checkClaims, verifyJws, type Claims } from '../../intent/blocks/jwt/index.ts';
import { areaPolicy, mayOpen, type AccessRecord } from '../../intent/blocks/people/index.ts';

export const FIREBASE_JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export class NotSignedIn extends Error {}
export class NotInvited extends Error {}

export interface Gate {
  /** The invited person's address, or throws NotSignedIn (401) or NotInvited (403). */
  check(authorization: string | undefined, area: string): Promise<string>;
}

export interface InviteGateOptions {
  /** The Firebase project the tokens are issued for, and whose Firestore holds the invitations. */
  readonly project: string;
  readonly fetch?: typeof fetch;
  /** Milliseconds. */
  readonly now?: () => number;
  /** An access token for Firestore's REST API: the service account Cloud Run gives the receiver. */
  readonly accessToken?: () => Promise<string>;
  readonly jwksUri?: string;
  /** How long an invitation read is kept, in milliseconds. */
  readonly recordTtlMs?: number;
}

type Jwk = JsonWebKey & { kid?: string };
type Value = { booleanValue?: boolean; stringValue?: string; integerValue?: string; arrayValue?: { values?: Value[] }; timestampValue?: string };

/** A Firestore REST document's fields as an access record; anything not understood is left out. */
export function recordOf(fields: Record<string, Value> | undefined): AccessRecord | undefined {
  if (!fields) return undefined;
  const str = (k: string) => (typeof fields[k]?.stringValue === 'string' ? fields[k]!.stringValue : undefined);
  const areas = fields['areas']?.arrayValue ? (fields['areas'].arrayValue.values ?? []).map((v) => v.stringValue).filter((v): v is string => typeof v === 'string') : undefined;
  const r: Record<string, unknown> = { active: fields['active']?.booleanValue === true };
  if (str('state')) r['state'] = str('state');
  if (str('role')) r['role'] = str('role');
  if (areas) r['areas'] = areas;
  return r as unknown as AccessRecord;
}

async function metadataToken(): Promise<string> {
  const res = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });
  if (!res.ok) throw new Error(`no service account token (${res.status})`);
  const t = ((await res.json()) as { access_token?: string }).access_token;
  if (!t) throw new Error('no service account token');
  return t;
}

export class InviteGate implements Gate {
  private readonly o: Required<Omit<InviteGateOptions, 'fetch'>> & { fetch: typeof fetch };
  private keys = new Map<string, KeyObject>();
  private fetchedAt = -Infinity;
  private readonly records = new Map<string, { r: AccessRecord | undefined; at: number }>();

  constructor(o: InviteGateOptions) {
    if (!/^[a-z][a-z0-9-]{4,29}$/.test(o.project)) throw new Error(`not a Firebase project id: ${o.project}`);
    this.o = { fetch: o.fetch ?? fetch, now: o.now ?? Date.now, accessToken: o.accessToken ?? metadataToken, jwksUri: o.jwksUri ?? FIREBASE_JWKS, recordTtlMs: o.recordTtlMs ?? 60_000, project: o.project };
  }

  private async key(kid: string | undefined): Promise<KeyObject | undefined> {
    if (!kid) return undefined;
    const now = this.o.now();
    if (!this.keys.has(kid) && now - this.fetchedAt > 60_000) {
      this.fetchedAt = now;
      const res = await this.o.fetch(this.o.jwksUri);
      if (!res.ok) throw new Error(`Google's signing keys could not be fetched (${res.status})`);
      const next = new Map<string, KeyObject>();
      for (const k of ((await res.json()) as { keys?: Jwk[] }).keys ?? []) {
        if (k.kty === 'RSA' && typeof k.kid === 'string') next.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
      }
      this.keys = next;
    }
    return this.keys.get(kid);
  }

  /** The verified address a Firebase ID token names, or throws NotSignedIn. */
  async who(authorization: string | undefined): Promise<string> {
    const m = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization?.trim() ?? '');
    if (!m) throw new NotSignedIn('sign in to use the model reader');
    const token = m[1]!;
    let claims: Claims;
    try {
      const kid = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8'))?.kid as string | undefined;
      const k = await this.key(kid);
      const { header, payload } = verifyJws(token, () => k, { algorithms: ['RS256'] });
      claims = JSON.parse(payload.toString('utf8')) as Claims;
      if (typeof claims !== 'object' || claims === null) throw new Error('claims are not an object');
      checkClaims(claims, header, { now: () => Math.floor(this.o.now() / 1000), issuer: `https://securetoken.google.com/${this.o.project}`, audience: this.o.project, requireExp: true, requireSub: true });
    } catch {
      throw new NotSignedIn('your sign-in could not be checked; sign in again');
    }
    const email = typeof claims['email'] === 'string' ? claims['email'].toLowerCase() : '';
    if (!email || claims['email_verified'] !== true) throw new NotSignedIn('this account has no verified email address');
    return email;
  }

  private async record(email: string): Promise<AccessRecord | undefined> {
    const now = this.o.now();
    const hit = this.records.get(email);
    if (hit && now - hit.at < this.o.recordTtlMs) return hit.r;
    const url = `https://firestore.googleapis.com/v1/projects/${this.o.project}/databases/(default)/documents/access/${encodeURIComponent(email)}`;
    const res = await this.o.fetch(url, { headers: { authorization: `Bearer ${await this.o.accessToken()}` } });
    let r: AccessRecord | undefined;
    if (res.status === 404) r = undefined;
    else if (res.ok) r = recordOf(((await res.json()) as { fields?: Record<string, Value> }).fields);
    else throw new Error(`the invitation could not be read (${res.status})`);
    this.records.set(email, { r, at: now });
    return r;
  }

  async check(authorization: string | undefined, area: string): Promise<string> {
    const email = await this.who(authorization);
    if (!mayOpen(await this.record(email), area, areaPolicy([area]))) throw new NotInvited(`${email} is not invited to ${area}`);
    return email;
  }
}
