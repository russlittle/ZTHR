/**
 * Which copy of the studio's work to keep when the person's private space is reached: the one in this browser or the
 * one saved in their workspace. The newer one wins, by when each was saved, so a browser holding last week's work
 * does not overwrite this morning's, and a new intent the person has just started, blank on purpose, is not filled
 * back in with the one before it.
 */

export interface Copy {
  /** The saved state, as JSON. */
  readonly json: string | null;
  /** When it was saved (ISO 8601), when known. */
  readonly at: string | null;
}

const words = (json: string | null): string => {
  if (!json) return '';
  try {
    const w = (JSON.parse(json) as { words?: unknown }).words;
    return typeof w === 'string' ? w : '';
  } catch {
    return '';
  }
};
const time = (at: string | null): number | null => {
  if (!at) return null;
  const t = Date.parse(at);
  return Number.isFinite(t) ? t : null;
};

/**
 * 'remote' to take the workspace's copy into this browser, 'local' to keep this browser's and save it to the
 * workspace, 'same' when there is nothing to move.
 */
export function pickCopy(local: Copy, remote: Copy): 'remote' | 'local' | 'same' {
  if (!remote.json || !words(remote.json).trim()) return words(local.json).trim() || local.at ? 'local' : 'same';
  if (local.json === remote.json) return 'same';
  const l = time(local.at);
  const r = time(remote.at);
  // Both dated: the newer wins, and a tie keeps what is on screen.
  if (l !== null && r !== null) return r > l ? 'remote' : 'local';
  // Undated (saved before saves were dated): what was written here wins over the workspace, as it always has.
  return words(local.json).trim() ? 'local' : 'remote';
}
