/**
 * Lays certificates from a calibration run onto the current tree, but only those whose block is unchanged since it
 * was gauged. A certificate for code that has since moved on would replace a newer measurement with an older one.
 *
 *   node tools/mutation/adopt.ts <dir>   prints the adopted blocks, one per line; stale ones are reported on stderr
 */
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { INTENT, fingerprint, resultPath } from './lib.ts';

export interface Adoption {
  adopted: string[];
  stale: string[];
}

export function adopt(dir: string, blocks = join(INTENT, 'blocks')): Adoption {
  const out: Adoption = { adopted: [], stale: [] };
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const cert = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { block?: string; fingerprint?: string };
    if (!cert.block || `${cert.block}.json` !== name) continue;
    if (!existsSync(join(blocks, cert.block)) || cert.fingerprint !== fingerprint(cert.block, blocks)) {
      out.stale.push(cert.block);
      continue;
    }
    out.adopted.push(cert.block);
  }
  return out;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: node tools/mutation/adopt.ts <dir>');
    process.exit(2);
  }
  const a = adopt(dir);
  for (const b of a.adopted) copyFileSync(join(dir, `${b}.json`), resultPath(b));
  for (const b of a.stale) console.error(`${b}: the block changed after it was gauged, so the certificate on the branch stands`);
  console.log(a.adopted.join('\n'));
}
