/**
 * The key that signs certification reviews. A certification review counts only with this signature, checked against
 * the public key a person registered in control/people.json ("reviewers", role "cert-review") at the trusted base.
 * Verifying needs no secret, so pull-request CI checks it as well as anything else; signing needs the private key,
 * which lives only where the API runs, as a Cloud KMS Ed25519 key no agent shell can reach.
 *
 * The review is signed as an SSH signature (namespace zthr-cert-review) over a canonical rendering of every field the
 * ledger keeps for it, so an edited field or a review moved to another block or hash is caught. Each signed review also
 * carries its place in the key's chain in that ledger (a sequence number and the hash of the key's previous review),
 * the ledger's path inside intent/ and the repository's root commit, so a dropped review shows as a gap and a review
 * copied into another ledger does not count.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, sign as edSign, type KeyObject } from 'node:crypto';
import type { ReviewRecord } from './ledger.ts';

export const CERT_NAMESPACE = 'zthr-cert-review';
/** The role a certifier-review key is listed under in control/people.json "reviewers". */
export const CERT_ROLE = 'cert-review';

export interface CertSigner {
  /** The public key, as an ssh-ed25519 line. */
  readonly key: string;
  /** A raw Ed25519 signature over the bytes given. */
  readonly sign: (data: Buffer) => Buffer;
}

/** What is signed: every field of the review, in a fixed order, whatever order the ledger line has. */
export function certReviewMessage(r: Omit<ReviewRecord, 'signature'>): string {
  const e = r.evidence;
  const c = r.chain;
  return JSON.stringify({
    schema: 'zthr-cert-review/2',
    chain: c ? { seq: c.seq, prev: c.prev, ledger: c.ledger, repo: c.repo } : null,
    equivalent: r.equivalent ? [...r.equivalent] : [],
    change: r.change,
    verdict: r.verdict,
    checked: r.checked,
    findings: r.findings.map((f) => ({ what: f.what, severity: f.severity, path: f.path ?? null, line: f.line ?? null })),
    by: { role: r.by.role, family: r.by.family, agent: r.by.agent },
    at: r.at,
    evidence: e ? { provider: e.provider, model: e.model, response: e.response, tree: e.tree, subject: e.subject ?? null } : null,
  });
}

/** The hash a review's successor names as `prev`: of the signed message, so it covers every signed field. */
export const reviewHash = (r: Omit<ReviewRecord, 'signature'>): string => createHash('sha256').update(certReviewMessage(r)).digest('hex');

/** The repository a ledger belongs to: its root commit, which no other repository shares and no change can alter. */
export function repoId(dir: string): string | null {
  const r = spawnSync('git', ['-C', dir, 'rev-list', '--max-parents=0', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout.split('\n').filter(Boolean).sort()[0] ?? null) : null;
}

/** A signer holding the private key in this process: for tests, and for a person signing on their own machine. */
export const localCertSigner = (key: string, privateKey: KeyObject): CertSigner => ({ key, sign: (data) => edSign(null, data, privateKey) });

/** How the KMS signer runs gcloud: given as an argument, so nothing here reaches the network on its own. */
export type Run = (args: readonly string[]) => { status: number | null; stderr: string };

/**
 * A signer backed by a Cloud KMS Ed25519 key version (EC_SIGN_ED25519), through gcloud in the signing environment.
 * `version` is the full resource name: projects/P/locations/L/keyRings/R/cryptoKeys/K/cryptoKeyVersions/N.
 */
export function kmsCertSigner(version: string, key: string, run: Run): CertSigner {
  const m = /^projects\/([^/]+)\/locations\/([^/]+)\/keyRings\/([^/]+)\/cryptoKeys\/([^/]+)\/cryptoKeyVersions\/(\d+)$/.exec(version);
  if (!m) throw new Error(`${version} is not a Cloud KMS key version name`);
  const [, project, location, keyring, cryptoKey, n] = m;
  return {
    key,
    sign: (data) => {
      const dir = mkdtempSync(join(tmpdir(), 'zthr-cert-sign-'));
      try {
        writeFileSync(join(dir, 'in'), data);
        const r = run(['kms', 'asymmetric-sign', '--project', project!, '--location', location!, '--keyring', keyring!, '--key', cryptoKey!, '--version', n!, '--input-file', join(dir, 'in'), '--signature-file', join(dir, 'sig')]);
        if (r.status !== 0) throw new Error(`Cloud KMS did not sign: ${r.stderr.trim().split('\n').at(-1)}`);
        return readFileSync(join(dir, 'sig'));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * The signer the API runs with: ZTHR_CERT_KMS_KEY names the KMS key version and ZTHR_CERT_KEY its public key line.
 * Without both, the API has no signer and refuses certification reviews.
 */
export function certSignerFromEnv(env: NodeJS.ProcessEnv, run: Run): { certSigner?: CertSigner } {
  const version = env['ZTHR_CERT_KMS_KEY']?.trim();
  const key = env['ZTHR_CERT_KEY']?.trim();
  return version && key ? { certSigner: kmsCertSigner(version, key, run) } : {};
}
