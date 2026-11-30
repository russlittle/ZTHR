/**
 * How a person named on the schematic is recognised in a sentence: by the first word of their name that names
 * them, singular. An article or a word like "our" names no one, so "the outside service" is known by "outside".
 */
const NOT_A_NAME = new Set(['the', 'a', 'an', 'our', 'their', 'its', 'any', 'all', 'each', 'every', 'some', 'other', 'these', 'those']);

export function nameHead(name: string): string {
  const ws = name.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const w = ws.find((x) => !NOT_A_NAME.has(x)) ?? '';
  return w.replace(/(ies)$/, 'y').replace(/(?<!s)s$/, '').replace(/[^a-z]/g, '');
}
