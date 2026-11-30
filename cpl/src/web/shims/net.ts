/**
 * node:net's BlockList and isIP, for the browser build. The UAT page makes no outbound calls of its own (Banner is
 * off and the model readings are recorded), so the list only has to answer the blocks' checks the way Node does for
 * plain addresses.
 */
export function isIP(s: string): 0 | 4 | 6 {
  if (/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(s)) return 4;
  if (s.includes(':') && /^[0-9a-f:.]+$/i.test(s)) return 6;
  return 0;
}

const v4 = (s: string): number => s.split('.').reduce((n, x) => n * 256 + Number(x), 0);

export class BlockList {
  private readonly rules: ((a: string, t: string) => boolean)[] = [];
  addAddress(a: string, t = 'ipv4'): void {
    this.rules.push((x, tt) => tt === t && x.toLowerCase() === a.toLowerCase());
  }
  addRange(from: string, to: string, t = 'ipv4'): void {
    this.rules.push((x, tt) => tt === t && t === 'ipv4' && v4(x) >= v4(from) && v4(x) <= v4(to));
  }
  addSubnet(net: string, prefix: number, t = 'ipv4'): void {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    this.rules.push((x, tt) => tt === t && (t !== 'ipv4' ? x.toLowerCase().startsWith(net.toLowerCase().replace(/::$/, '')) : ((v4(x) & mask) >>> 0) === ((v4(net) & mask) >>> 0)));
  }
  check(a: string, t = 'ipv4'): boolean {
    return this.rules.some((r) => r(a, t));
  }
}

export default { isIP, BlockList };
