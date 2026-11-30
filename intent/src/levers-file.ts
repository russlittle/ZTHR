/** The levers file, read from the repository: src/levers.ts says what each lever is and checks its values. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LEVERS, LEVERS_FILE, parseLevers, type Levers } from './levers.ts';

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/** The levers as the repository holds them; the defaults when the file is absent. */
export function levers(root = ROOT): { levers: Levers; problems: string[]; found: boolean } {
  const p = join(root, LEVERS_FILE);
  if (!existsSync(p)) return { levers: DEFAULT_LEVERS, problems: [], found: false };
  try {
    return { ...parseLevers(JSON.parse(readFileSync(p, 'utf8'))), found: true };
  } catch {
    return { levers: DEFAULT_LEVERS, problems: [`${LEVERS_FILE} is not JSON`], found: true };
  }
}


export { LEVERS_FILE };
