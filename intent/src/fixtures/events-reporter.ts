/**
 * A node:test reporter that writes each finished test as one JSON line: its name, nesting, kind (test or suite),
 * whether it was skipped or left to do, and whether it passed. The fixtures count tests from these events rather
 * than from text, so a skipped test is never a pass and a file with no tests is never one passing test.
 */
export default async function* events(source: AsyncIterable<{ type: string; data: Record<string, unknown> }>): AsyncGenerator<string> {
  for await (const e of source) {
    if (e.type !== 'test:pass' && e.type !== 'test:fail') continue;
    const d = e.data;
    const details = (d['details'] ?? {}) as { type?: string; error?: { message?: string } };
    yield `${JSON.stringify({ pass: e.type === 'test:pass', name: d['name'], nesting: d['nesting'], file: d['file'], kind: details.type ?? 'test', skip: d['skip'] !== undefined && d['skip'] !== false, todo: d['todo'] !== undefined && d['todo'] !== false, error: e.type === 'test:fail' ? String(details.error?.message ?? '').slice(0, 300) : undefined })}\n`;
  }
}
