/** node:dns/promises for the browser build: the page resolves no names, so a lookup says so plainly. */
export async function lookup(host: string): Promise<never> {
  throw new Error(`no name lookups from the browser build (${host})`);
}

export default { lookup };
