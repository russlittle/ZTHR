/**
 * SSH signatures made with a Cloud KMS key, so review evidence is signed by a key no agent, builder or pull request
 * can read: the private half never leaves KMS, and only the review seat's service account may use it to sign.
 *
 * The key is EC_SIGN_ED25519 (PureEdDSA over the raw data, Cloud KMS "Key purposes and algorithms"). The signature is
 * the SSHSIG format `ssh-keygen -Y sign` writes, over the same signed-data blob, so the judge verifies it with the
 * same code it verifies every person's and reviewer's signature with (sshsig.ts, beside this file) against the
 * public key listed in control/people.json ("reviewers") at the base.
 *
 *   GET  https://cloudkms.googleapis.com/v1/{version}/publicKey        -> { pem, algorithm, name }
 *   POST https://cloudkms.googleapis.com/v1/{version}:asymmetricSign  { data, dataCrc32c } -> { signature, name,
 *                                                                        verifiedDataCrc32c, signatureCrc32c }
 *
 * Every answer is checked: the key named is the key asked for, the algorithm is Ed25519, both checksums hold, and the
 * signature verifies against the key's own public half before it is written. Anything else throws: no signature.
 */
import { createPublicKey } from 'node:crypto';
import { ED25519, keyFromBlob, keyLine, signedData, sshString, verify, type PublicKey } from './sshsig.ts';

export const KMS_HOST = 'cloudkms.googleapis.com';
const VERSION = /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[A-Za-z0-9_-]{1,63}\/cryptoKeys\/[A-Za-z0-9_-]{1,63}\/cryptoKeyVersions\/[1-9][0-9]*$/;

export function isKeyVersion(name: string): boolean {
  return VERSION.test(name);
}

/** CRC32C (Castagnoli), as Cloud KMS checks it. */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32c(b: Buffer): number {
  let c = 0xffffffff;
  for (const byte of b) c = TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** An Ed25519 public key in PEM (SubjectPublicKeyInfo) as the SSH key the judge lists. Throws for any other key. */
export function sshKeyFromPem(pem: string): PublicKey {
  const k = createPublicKey(pem);
  if (k.asymmetricKeyType !== 'ed25519') throw new Error(`the key is ${String(k.asymmetricKeyType)}, not Ed25519`);
  const raw = Buffer.from(k.export({ format: 'jwk' }).x ?? '', 'base64url');
  const pub = keyFromBlob(Buffer.concat([sshString(ED25519), sshString(raw)]));
  if (!pub) throw new Error('not a usable Ed25519 key');
  return pub;
}

export const sshLineFromPem = (pem: string, comment = '') => keyLine(sshKeyFromPem(pem), comment);

const armor = (blob: Buffer) => `-----BEGIN SSH SIGNATURE-----\n${blob.toString('base64').replace(/.{1,70}/g, '$&\n')}-----END SSH SIGNATURE-----\n`;

/** Throws for any URL that is not Cloud KMS over HTTPS: the signer talks to nothing else. */
export function assertKmsHost(url: string): void {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.hostname !== KMS_HOST || u.port !== '') throw new Error(`refusing an endpoint outside Cloud KMS: ${url}`);
}

async function call(f: typeof fetch, url: string, token: string, body?: unknown): Promise<Record<string, unknown>> {
  assertKmsHost(url);
  const res = await f(url, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Cloud KMS answered ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as Record<string, unknown>;
}

/** The key version's public half, as the SSH key a judge lists; only an Ed25519 key of exactly this version. */
export async function kmsPublicKey(version: string, token: () => Promise<string>, f: typeof fetch = fetch): Promise<PublicKey> {
  if (!isKeyVersion(version)) throw new Error(`not a Cloud KMS key version: ${version}`);
  const pk = await call(f, `https://${KMS_HOST}/v1/${version}/publicKey`, await token());
  if (pk.algorithm !== 'EC_SIGN_ED25519') throw new Error(`the key's algorithm is ${String(pk.algorithm)}, not EC_SIGN_ED25519`);
  if (pk.name !== version) throw new Error(`Cloud KMS answered for ${String(pk.name)}, not ${version}`);
  return sshKeyFromPem(String(pk.pem ?? ''));
}

/** Sign `message` in `namespace` with the KMS key version; returns the armored SSHSIG, verified before it is returned. */
export async function kmsSshSign(message: string | Buffer, version: string, token: () => Promise<string>, namespace: string, f: typeof fetch = fetch): Promise<string> {
  if (!isKeyVersion(version)) throw new Error(`not a Cloud KMS key version: ${version}`);
  const base = `https://${KMS_HOST}/v1/${version}`;
  const pub = await kmsPublicKey(version, token, f);
  const data = signedData(namespace, 'sha512', typeof message === 'string' ? Buffer.from(message) : message);
  const s = await call(f, `${base}:asymmetricSign`, await token(), { data: data.toString('base64'), dataCrc32c: String(crc32c(data)) });
  if (s.name !== version) throw new Error(`Cloud KMS signed with ${String(s.name)}, not ${version}`);
  if (s.verifiedDataCrc32c !== true) throw new Error('Cloud KMS did not confirm the data checksum');
  const sig = Buffer.from(String(s.signature ?? ''), 'base64');
  if (s.signatureCrc32c !== undefined && String(s.signatureCrc32c) !== String(crc32c(sig))) throw new Error('the signature checksum does not match');
  if (sig.length !== 64) throw new Error(`an Ed25519 signature is 64 bytes, not ${sig.length}`);
  const blob = Buffer.concat([Buffer.from('SSHSIG'), Buffer.from([0, 0, 0, 1]), sshString(pub.blob), sshString(namespace), sshString(''), sshString('sha512'), sshString(Buffer.concat([sshString(ED25519), sshString(sig)]))]);
  const armored = armor(blob);
  const v = verify(message, armored, namespace, [pub]);
  if (!v.ok) throw new Error(`the signature does not verify against the key's own public half: ${v.why}`);
  return armored;
}

/** A review record signed in the review namespace. */
export const signRecord = (text: string, version: string, token: () => Promise<string>, f: typeof fetch = fetch) => kmsSshSign(text, version, token, 'zthr-review', f);
