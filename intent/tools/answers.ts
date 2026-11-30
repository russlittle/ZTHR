/**
 * Every library block declares the needs it answers. This drafts the answers of any block that has none, from the
 * block's own words: the clauses of its purpose, and the first sentence of the doc comment that opens its code (or,
 * for a block from the reference library, the first sentence of its page's "Use it for"). A drafted answer is a
 * start; sharpen it in catalog.json, and the reachability test holds every block to being found by a need.
 *
 *   node tools/answers.ts            report the blocks with no answers
 *   node tools/answers.ts --write    draft them into catalog/catalog.json
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stems } from '../src/answers.ts';

/** Split at commas and semicolons that are not inside brackets. */
function clauses(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === ',' || ch === ';')) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.replace(/^\s*(and|or|with)\s+/i, '').replace(/[.\s]+$/, '').trim());
}

/** The first sentence of a text, without markdown. */
const firstSentence = (text: string) => (text.replace(/`/g, '').replace(/\s+/g, ' ').trim().match(/^(.+?[.!?])(\s|$)/)?.[1] ?? text.trim()).replace(/[.!?]$/, '');

/** The doc comment that opens a file, as plain text. */
export function leadComment(code: string): string {
  const m = /^\s*\/\*\*([\s\S]*?)\*\//.exec(code);
  return m ? m[1]!.split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join(' ').replace(/\s+/g, ' ').trim() : '';
}

/** A first draft of what a block answers, from its purpose and its own opening words. */
export function draft(purpose: string, opening: string): string[] {
  const [head, tail] = purpose.includes(': ') ? [purpose.slice(0, purpose.indexOf(': ')), purpose.slice(purpose.indexOf(': ') + 2)] : ['', purpose];
  // A clause cut from a list is a fragment unless it carries a need of its own, so clauses need more words.
  const parts: [string, number][] = [...(head ? [[head, 3] as [string, number]] : []), ...clauses(tail).map((c): [string, number] => [c, 4])];
  if (opening) parts.push([firstSentence(opening), 3]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const [p, least] of parts) {
    const a = p.charAt(0).toLowerCase() + p.slice(1);
    const key = stems(a).sort().join(' ');
    if (stems(a).length < least || seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out.length ? out : [purpose.charAt(0).toLowerCase() + purpose.slice(1)];
}

interface Entry {
  name: string;
  purpose: string;
  home?: string;
  answers?: string[];
  infrastructure?: string;
}

/** The opening words of a block: its code's doc comment, or its reference page's "Use it for". */
export function opening(root: string, e: Entry): string {
  if (e.home) {
    const f = join(root, '..', e.home, 'index.ts');
    return existsSync(f) ? leadComment(readFileSync(f, 'utf8')) : '';
  }
  const f = join(root, 'catalog', 'blocks', `${e.name}.json`);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { usedFor?: string }).usedFor ?? '' : '';
}

if (import.meta.main) {
  const root = join(import.meta.dirname, '..');
  const path = join(root, 'catalog', 'catalog.json');
  const cat = JSON.parse(readFileSync(path, 'utf8')) as { blocks: Entry[] };
  const missing = cat.blocks.filter((b) => !b.answers?.length);
  if (process.argv.includes('--write')) {
    for (const b of missing) b.answers = draft(b.purpose, opening(root, b));
    writeFileSync(path, `${JSON.stringify(cat, null, 2)}\n`);
    console.log(`${missing.length} block${missing.length === 1 ? '' : 's'} drafted`);
  } else {
    for (const b of missing) console.log(`${b.name}: no answers`);
    if (missing.length) process.exitCode = 1;
  }
}
