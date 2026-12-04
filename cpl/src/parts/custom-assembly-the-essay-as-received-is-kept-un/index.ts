/**
 * The learning description as received: typed or pasted text, or any standard text file (Word, PDF, rich text,
 * Markdown, OpenDocument, plain text) read by the textfile block from its bytes. It is kept exactly as it came in,
 * with the kind of file, its name, its SHA-256 and when, and shown back as an escaped rendering of the original.
 */
import { read, Refused } from '../../../../intent/blocks/textfile/index.ts';

export { Refused };

export interface LearningDescription {
  readonly source: 'typed' | 'file';
  readonly fileName?: string;
  readonly kind: string;
  readonly text: string;
  /** Escaped HTML of the essay as it came in: safe to show. */
  readonly received: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly at: string;
  readonly warnings: readonly string[];
}

/** A typed or pasted essay, kept as typed. */
export function fromText(text: string, at: Date): LearningDescription {
  const f = read(new TextEncoder().encode(text));
  return { source: 'typed', kind: 'text', text, received: f.received, sha256: f.sha256, bytes: f.bytes, at: at.toISOString(), warnings: f.warnings };
}

/** An uploaded file, read from its bytes (the name is kept, never trusted for the type). */
export function fromFile(bytes: Uint8Array, fileName: string, at: Date): LearningDescription {
  const f = read(bytes);
  if (!f.text.trim()) throw new Refused('the file has no text in it to read');
  return { source: 'file', fileName, kind: f.kind, text: f.text, received: f.received, sha256: f.sha256, bytes: f.bytes, at: at.toISOString(), warnings: f.warnings };
}

export const wordCount = (s: string): number => (s.trim() ? s.trim().split(/\s+/).length : 0);
