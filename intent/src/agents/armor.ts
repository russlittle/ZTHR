import { ED25519, sshString, type PublicKey } from '../governance/sshsig.ts';

/**
 * Wrap an Ed25519 signature over `signedData(namespace, hash, message)` as -----BEGIN SSH SIGNATURE-----, the form
 * `ssh-keygen -Y sign` writes. The signer can be anything that holds the private key, such as a Cloud KMS key.
 * Kept out of governance/sshsig.ts, which is person-signed: this only writes the form that file reads.
 */
export function armor(key: PublicKey, signature: Buffer, namespace: string, hash: 'sha256' | 'sha512' = 'sha512', reserved: Buffer = Buffer.alloc(0)): string {
  if (key.type !== ED25519) throw new Error('only an ssh-ed25519 key signs here');
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const blob = Buffer.concat([Buffer.from('SSHSIG'), version, sshString(key.blob), sshString(namespace), sshString(reserved), sshString(hash), sshString(Buffer.concat([sshString(ED25519), sshString(signature)]))]);
  return `-----BEGIN SSH SIGNATURE-----\n${blob.toString('base64').replace(/.{1,70}/g, '$&\n')}-----END SSH SIGNATURE-----\n`;
}
