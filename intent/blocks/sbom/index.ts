/**
 * Software bills of materials: reading and writing the two formats everyone exchanges, naming a package the same way
 * in both, and finding which components are affected by known vulnerabilities.
 *
 * - PURL: `parsePurl` and `formatPurl` for package URLs (pkg:npm/%40scope/name@1.2.3?arch=x86#sub), with the type
 *   normalisation the spec asks for (lower-case types, npm and github names, pypi names with _ as -), percent-encoding
 *   in both directions, and refusal of anything malformed.
 * - One model for both formats (`Sbom`: components with name, version, purl, licenses, hashes, and the dependency
 *   graph). `parseCycloneDx` and `writeCycloneDx` read and write CycloneDX JSON 1.4 to 1.6 (nested components,
 *   license ids, names and expressions, hashes, dependencies); `parseSpdx` and `writeSpdx` read and write SPDX 2.2 and
 *   2.3 JSON (packages, purl external references, checksums, DEPENDS_ON and DESCRIBES relationships). Input is
 *   checked for size, depth and count before it is trusted; unknown fields are ignored, never copied through.
 * - `matchAdvisories`: for every component with a purl, the advisories whose package and version ranges include it
 *   (introduced <= version < fixed, or <= lastAffected, or a listed version), using the upkeep block's version
 *   comparison; each finding says whether the component is direct or reached through others, with a shortest path
 *   from the root. `fromUpkeep` turns an upkeep Advisory into this block's shape.
 * - VEX: `applyVex` takes statements (not_affected, fixed, affected, under_investigation) and moves findings that
 *   are not affected or fixed out of the active list, with the reason kept; `parseVex` and `writeVex` use CycloneDX's
 *   `vulnerabilities[].analysis` form.
 * - `diffSboms` (added, removed, version changed) and `failing` (findings at or above a severity) for pipelines.
 *
 * Out of scope: SPDX tag-value and RDF, XML CycloneDX, fetching advisories, and signing.
 */
import { randomUUID } from 'node:crypto';
import { compare } from '../upkeep/index.ts';
import type { Advisory } from '../upkeep/index.ts';

export class SbomError extends Error {}

// -------------------------------------------------------------------------------------------------------------
// PURL

export interface Purl {
  readonly type: string;
  readonly namespace?: string;
  readonly name: string;
  readonly version?: string;
  readonly qualifiers?: Readonly<Record<string, string>>;
  readonly subpath?: string;
}

const TYPE = /^[a-z][a-z0-9.+-]*$/;
const dec = (s: string): string => {
  try {
    const r = decodeURIComponent(s);
    if (/[\u0000-\u001f]/.test(r)) throw new SbomError('a package URL contains control characters');
    return r;
  } catch (e) {
    if (e instanceof SbomError) throw e;
    throw new SbomError('a package URL has a bad percent escape');
  }
};
/** Percent-encode everything but the unreserved characters and ":" (the package URL canonical form); encodeURIComponent alone leaves !'()* bare. */
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%3A/gi, ':');
const QUALIFIER_KEY = /^[a-z][a-z0-9._-]*$/;

function normalise(p: Purl): Purl {
  const lower = ['npm', 'github', 'bitbucket', 'gitlab', 'golang', 'composer', 'cargo', 'gem', 'nuget', 'hex', 'pub', 'swift', 'cocoapods'].includes(p.type);
  const lowerName = ['npm', 'github', 'bitbucket', 'gitlab', 'pypi'].includes(p.type);
  let name = p.name;
  let namespace = p.namespace;
  if (p.type === 'pypi') name = name.toLowerCase().replace(/_/g, '-');
  else if (lowerName) {
    name = name.toLowerCase();
    namespace = namespace?.toLowerCase();
  }
  void lower;
  let qualifiers: Record<string, string> | undefined;
  if (p.qualifiers) {
    for (const [lk, v] of Object.entries(p.qualifiers).map(([k, v]) => [k.toLowerCase(), v] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if (!QUALIFIER_KEY.test(lk)) throw new SbomError(`bad qualifier key ${JSON.stringify(lk.slice(0, 20))}`);
      if (qualifiers && Object.hasOwn(qualifiers, lk)) throw new SbomError(`the qualifier ${JSON.stringify(lk)} appears twice`);
      if (v !== '') (qualifiers ??= {})[lk] = v;
    }
  }
  if (['deb', 'rpm', 'apk', 'alpm'].includes(p.type)) namespace = namespace?.toLowerCase();
  return { type: p.type, ...(namespace ? { namespace } : {}), name, ...(p.version ? { version: p.version } : {}), ...(qualifiers ? { qualifiers } : {}), ...(p.subpath ? { subpath: p.subpath } : {}) };
}

export function parsePurl(text: string): Purl {
  if (typeof text !== 'string' || text.length > 2048) throw new SbomError('a package URL is text of at most 2048 characters');
  if (!/^pkg:/i.test(text)) throw new SbomError('a package URL starts with pkg:');
  let rest = text.slice(4).replace(/^\/+/, '');
  let subpath: string | undefined;
  const h = rest.indexOf('#');
  if (h >= 0) {
    subpath = rest
      .slice(h + 1)
      .split('/')
      .filter((s) => s !== '' && s !== '.' && s !== '..')
      .map(dec)
      .join('/');
    rest = rest.slice(0, h);
  }
  let qualifiers: Record<string, string> | undefined;
  const q = rest.indexOf('?');
  if (q >= 0) {
    qualifiers = {};
    const keys = new Set<string>();
    for (const kv of rest.slice(q + 1).split('&')) {
      if (kv === '') continue;
      const eq = kv.indexOf('=');
      if (eq <= 0) throw new SbomError('a qualifier is key=value');
      const k = kv.slice(0, eq).toLowerCase();
      if (!QUALIFIER_KEY.test(k)) throw new SbomError(`bad qualifier key ${JSON.stringify(k.slice(0, 20))}`);
      if (keys.has(k)) throw new SbomError(`the qualifier ${JSON.stringify(k)} appears twice`);
      keys.add(k);
      const val = dec(kv.slice(eq + 1));
      if (val !== '') qualifiers[k] = val;
    }
    rest = rest.slice(0, q);
  }
  const slash = rest.indexOf('/');
  if (slash <= 0) throw new SbomError('a package URL needs a type and a name');
  const type = rest.slice(0, slash).toLowerCase();
  if (!TYPE.test(type)) throw new SbomError(`bad package type ${JSON.stringify(type.slice(0, 20))}`);
  let path = rest.slice(slash + 1);
  let version: string | undefined;
  const at = path.lastIndexOf('@');
  if (at > path.lastIndexOf('/') && at > 0) {
    version = dec(path.slice(at + 1));
    if (version === '') throw new SbomError('a package URL has an empty version');
    path = path.slice(0, at);
  }
  const segs = path.split('/').filter((s) => s !== '');
  if (!segs.length) throw new SbomError('a package URL needs a name');
  // An @ belongs to the version separator or opens a scope (an unencoded npm scope is tolerated); anywhere else it must be %40.
  if (segs.some((g, i) => g.indexOf('@', 1) >= 0 || (i === segs.length - 1 && g.startsWith('@')))) throw new SbomError('an @ in a package URL name must be written %40');
  const name = dec(segs[segs.length - 1]!);
  const ns = segs.slice(0, -1).map(dec);
  if (name === '' || ns.some((s) => s === '')) throw new SbomError('a package URL has an empty part');
  return normalise({ type, ...(ns.length ? { namespace: ns.join('/') } : {}), name, ...(version ? { version } : {}), ...(qualifiers && Object.keys(qualifiers).length ? { qualifiers } : {}), ...(subpath ? { subpath } : {}) });
}

export function formatPurl(p: Purl): string {
  if (!TYPE.test(p.type)) throw new SbomError(`bad package type ${JSON.stringify(String(p.type).slice(0, 20))}`);
  if (!p.name) throw new SbomError('a package URL needs a name');
  const n = normalise(p);
  for (const part of [n.namespace, n.name, n.version, n.subpath, ...Object.values(n.qualifiers ?? {})]) if (part !== undefined && /[\u0000-\u001f]/.test(part)) throw new SbomError('a package URL contains control characters');
  const nsParts = n.namespace?.split('/');
  if (nsParts?.some((g) => g === '')) throw new SbomError('a package URL has an empty part');
  const subParts = n.subpath?.split('/');
  if (subParts?.some((g) => g === '' || g === '.' || g === '..')) throw new SbomError('a package URL subpath has an empty, . or .. segment');
  let s = `pkg:${n.type}/`;
  if (nsParts) s += `${nsParts.map(enc).join('/')}/`;
  s += enc(n.name);
  if (n.version) s += `@${enc(n.version)}`;
  if (n.qualifiers) {
    const parts = Object.keys(n.qualifiers).map((k) => `${k}=${enc(n.qualifiers![k]!)}`);
    if (parts.length) s += `?${parts.join('&')}`;
  }
  if (subParts) s += `#${subParts.map(enc).join('/')}`;
  return s;
}

/** The same package, whatever the spelling: type, namespace, name (not version or qualifiers). */
export const purlKey = (p: Purl): string => `${p.type}/${p.namespace ?? ''}/${p.name}`;

// -------------------------------------------------------------------------------------------------------------
// Model

export interface Component {
  readonly ref: string;
  readonly name: string;
  readonly version?: string;
  readonly type: string;
  readonly purl?: string;
  readonly licenses: readonly string[];
  readonly hashes: readonly { readonly alg: string; readonly value: string }[];
  readonly supplier?: string;
}
export interface Sbom {
  readonly format: 'cyclonedx' | 'spdx';
  readonly specVersion: string;
  readonly serial?: string;
  readonly created?: string;
  readonly tool?: string;
  readonly name?: string;
  readonly root?: string;
  /** The version of the root when the root is described by the document itself and is not one of the components. */
  readonly rootVersion?: string;
  readonly components: readonly Component[];
  /** ref -> refs it depends on */
  readonly dependencies: Readonly<Record<string, readonly string[]>>;
}

const LIMITS = { bytes: 50_000_000, components: 100_000, depth: 40, edges: 1_000_000 };
const str = (x: unknown, max = 2000): string | undefined => (typeof x === 'string' && x.length > 0 && x.length <= max ? x : undefined);
const obj = (x: unknown): Record<string, unknown> | undefined => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
/** The own entries of a record by a key that came from a document: a ref like "constructor" must not find Object.prototype. */
const own = <T>(r: Readonly<Record<string, T>>, k: string): T | undefined => (Object.hasOwn(r, k) ? r[k] : undefined);

/**
 * SPDX license expression (SPDX 2.3 annex D): license ids (with an optional +), LicenseRef-s, WITH exceptions, AND, OR
 * and parentheses, with WITH binding tighter than AND and AND tighter than OR. Operators are upper case; ids are not
 * checked against the SPDX list. NONE and NOASSERTION are whole-field values, not parts of an expression.
 */
export function isLicenseExpression(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0 || text.length > 1000) return false;
  const tokens = text.match(/[()]|[^\s()]+/g) ?? [];
  const OPS = ['AND', 'OR', 'WITH', 'NONE', 'NOASSERTION'];
  let i = 0;
  const simple = (): boolean => {
    const t = tokens[i];
    if (t === undefined || OPS.includes(t)) return false;
    if (!/^(?:(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+|(?!LicenseRef-)[A-Za-z0-9.-]+\+?)$/.test(t)) return false;
    i++;
    return true;
  };
  const exception = (): boolean => {
    const t = tokens[i];
    if (t === undefined || OPS.includes(t) || !/^(?:(?:DocumentRef-[A-Za-z0-9.-]+:)?AdditionRef-[A-Za-z0-9.-]+|[A-Za-z0-9.-]+)$/.test(t)) return false;
    i++;
    return true;
  };
  const primary = (depth: number): boolean => {
    if (tokens[i] === '(') {
      if (depth > 20) return false;
      i++;
      if (!or(depth + 1) || tokens[i] !== ')') return false;
      i++;
      return true;
    }
    if (!simple()) return false;
    if (tokens[i] === 'WITH') {
      i++;
      return exception();
    }
    return true;
  };
  const and = (depth: number): boolean => {
    if (!primary(depth)) return false;
    while (tokens[i] === 'AND') {
      i++;
      if (!primary(depth)) return false;
    }
    return true;
  };
  const or = (depth: number): boolean => {
    if (!and(depth)) return false;
    while (tokens[i] === 'OR') {
      i++;
      if (!and(depth)) return false;
    }
    return true;
  };
  return or(0) && i === tokens.length;
}

/** Hash algorithms both formats can carry: the CycloneDX and SPDX spellings and the length of the value in hex digits. */
const HASHES: Readonly<Record<string, { readonly cdx: string; readonly spdx: string; readonly hex: number }>> = {
  MD5: { cdx: 'MD5', spdx: 'MD5', hex: 32 },
  SHA1: { cdx: 'SHA-1', spdx: 'SHA1', hex: 40 },
  SHA256: { cdx: 'SHA-256', spdx: 'SHA256', hex: 64 },
  SHA384: { cdx: 'SHA-384', spdx: 'SHA384', hex: 96 },
  SHA512: { cdx: 'SHA-512', spdx: 'SHA512', hex: 128 },
  SHA3256: { cdx: 'SHA3-256', spdx: 'SHA3-256', hex: 64 },
  SHA3384: { cdx: 'SHA3-384', spdx: 'SHA3-384', hex: 96 },
  SHA3512: { cdx: 'SHA3-512', spdx: 'SHA3-512', hex: 128 },
  BLAKE2B256: { cdx: 'BLAKE2b-256', spdx: 'BLAKE2b-256', hex: 64 },
  BLAKE2B384: { cdx: 'BLAKE2b-384', spdx: 'BLAKE2b-384', hex: 96 },
  BLAKE2B512: { cdx: 'BLAKE2b-512', spdx: 'BLAKE2b-512', hex: 128 },
  BLAKE3: { cdx: 'BLAKE3', spdx: 'BLAKE3', hex: 64 },
};
/** A hash in the model's spelling (the CycloneDX algorithm name, lower-case hex), or nothing when the algorithm is unknown or the value is not that algorithm's length of hex. */
function hashOf(alg: string | undefined, value: string | undefined): { alg: string; value: string } | undefined {
  if (!alg || !value) return undefined;
  const h = own(HASHES, alg.toUpperCase().replace(/-/g, ''));
  return h && value.length === h.hex && /^[0-9a-fA-F]+$/.test(value) ? { alg: h.cdx, value: value.toLowerCase() } : undefined;
}
const spdxAlg = (alg: string): string | undefined => own(HASHES, alg.toUpperCase().replace(/-/g, ''))?.spdx;

const CDX_TYPES: Readonly<Record<string, readonly string[]>> = {
  '1.4': ['application', 'framework', 'library', 'container', 'operating-system', 'device', 'firmware', 'file'],
  '1.5': ['application', 'framework', 'library', 'container', 'platform', 'operating-system', 'device', 'device-driver', 'firmware', 'file', 'machine-learning-model', 'data'],
  '1.6': ['application', 'framework', 'library', 'container', 'platform', 'operating-system', 'device', 'device-driver', 'firmware', 'file', 'machine-learning-model', 'data', 'cryptographic-asset'],
};
const UUID_URN = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function load(input: unknown): Record<string, unknown> {
  let v = input;
  if (typeof input === 'string') {
    if (input.length > LIMITS.bytes) throw new SbomError('the SBOM is too large');
    try {
      v = JSON.parse(input);
    } catch {
      throw new SbomError('the SBOM is not valid JSON');
    }
  }
  const o = obj(v);
  if (!o) throw new SbomError('the SBOM is not a JSON object');
  return o;
}

function checkPurl(p: string | undefined): string | undefined {
  if (!p) return undefined;
  try {
    return formatPurl(parsePurl(p));
  } catch {
    return undefined;
  }
}

// ---- CycloneDX

export function parseCycloneDx(input: unknown): Sbom {
  const o = load(input);
  if (o.bomFormat !== 'CycloneDX') throw new SbomError('this is not a CycloneDX document (bomFormat)');
  const spec = str(o.specVersion, 10);
  if (!spec || !/^1\.[4-6]$/.test(spec)) throw new SbomError(`CycloneDX ${String(o.specVersion).slice(0, 10)} is not supported (1.4 to 1.6)`);
  const comps: Component[] = [];
  const seen = new Set<string>();
  const walk = (list: unknown[], depth: number) => {
    if (depth > LIMITS.depth) throw new SbomError('components are nested too deeply');
    for (const raw of list) {
      const c = obj(raw);
      if (!c) continue;
      if (comps.length >= LIMITS.components) throw new SbomError('too many components');
      const name = str(c.name, 500);
      if (!name) throw new SbomError('a component has no name');
      const purl = checkPurl(str(c.purl, 2048));
      const ref = str(c['bom-ref'], 1000) ?? purl ?? `${name}@${str(c.version, 200) ?? ''}`;
      if (seen.has(ref)) throw new SbomError(`two components have the ref ${JSON.stringify(ref.slice(0, 80))}`);
      seen.add(ref);
      const licenses: string[] = [];
      for (const l of arr(c.licenses)) {
        const lo = obj(l);
        const inner = obj(lo?.license);
        const lid = str(inner?.id, 200);
        const expr = str(lo?.expression, 500);
        const id = (lid && /^[A-Za-z0-9.+-]+$/.test(lid) ? lid : undefined) ?? str(inner?.name, 200) ?? (expr && isLicenseExpression(expr) ? expr : undefined);
        if (id) licenses.push(id);
      }
      const hashes = arr(c.hashes).flatMap((h) => {
        const ho = obj(h);
        const x = hashOf(str(ho?.alg, 20), str(ho?.content, 200));
        return x ? [x] : [];
      });
      const supplier = str(obj(c.supplier)?.name, 300);
      const version = str(c.version, 200);
      comps.push({ ref, name, ...(version ? { version } : {}), type: CDX_TYPES['1.6']!.includes(str(c.type, 40) ?? '') ? str(c.type, 40)! : 'library', ...(purl ? { purl } : {}), licenses, hashes, ...(supplier ? { supplier } : {}) });
      walk(arr(c.components), depth + 1);
    }
  };
  walk(arr(o.components), 0);
  const meta = obj(o.metadata);
  const rootComp = obj(meta?.component);
  let root: string | undefined;
  const rootVersion = str(rootComp?.version, 200);
  if (rootComp) {
    const rname = str(rootComp.name, 500);
    root = str(rootComp['bom-ref'], 1000) ?? (rname ? `${rname}@${str(rootComp.version, 200) ?? ''}` : undefined);
  }
  const depMap = new Map<string, string[]>();
  let edges = 0;
  for (const d of arr(o.dependencies)) {
    const dobj = obj(d);
    const ref = str(dobj?.ref, 1000);
    if (!ref) continue;
    const list = [...new Set(arr(dobj?.dependsOn).filter((x): x is string => typeof x === 'string'))];
    edges += list.length;
    if (edges > LIMITS.edges) throw new SbomError('too many dependency edges');
    depMap.set(ref, list);
  }
  // Object.fromEntries defines own properties, so a ref called "__proto__" is an entry and not the prototype.
  const deps: Record<string, string[]> = Object.fromEntries(depMap);
  const tools = obj(meta?.tools);
  const toolName = str(arr(tools?.components ?? meta?.tools).map((t) => obj(t)?.name).find((n) => typeof n === 'string') as string | undefined, 200);
  const serialRaw = str(o.serialNumber, 100);
  const serial = serialRaw && UUID_URN.test(serialRaw) ? serialRaw : undefined;
  const created = str(meta?.timestamp, 40);
  const name = str(rootComp?.name, 500);
  return { format: 'cyclonedx', specVersion: spec, ...(serial ? { serial } : {}), ...(created ? { created } : {}), ...(toolName ? { tool: toolName } : {}), ...(name ? { name } : {}), ...(root ? { root } : {}), ...(root && rootVersion && !seen.has(root) ? { rootVersion } : {}), components: comps, dependencies: deps };
}

/** The licenses of one component as the AND of its parts when every part is an SPDX expression; undefined when some part is free text. */
function combinedLicense(list: readonly string[]): string | undefined {
  if (!list.length || !list.every(isLicenseExpression)) return undefined;
  return list.length === 1 ? list[0]! : list.map((l) => (/\s/.test(l) ? `(${l})` : l)).join(' AND ');
}

export function writeCycloneDx(s: Sbom, o: { now?: () => Date; serial?: () => string; specVersion?: '1.4' | '1.5' | '1.6' } = {}): Record<string, unknown> {
  const specVersion = o.specVersion ?? '1.5';
  const refs = new Set(s.components.map((c) => c.ref));
  if (refs.size !== s.components.length) throw new SbomError('two components share a ref');
  const rootComp = s.root ? s.components.find((c) => c.ref === s.root) : undefined;
  const types = CDX_TYPES[specVersion] ?? CDX_TYPES['1.5']!;
  // The schema allows either any number of license entries or exactly one expression, never both: an expression for
  // the whole set when every license is one, otherwise a named license per entry.
  const licenses = (list: readonly string[]) => {
    const expression = combinedLicense(list);
    return expression !== undefined ? [{ expression }] : list.map((name) => ({ license: { name } }));
  };
  const comp = (c: Component) => ({
    type: types.includes(c.type) ? c.type : 'library',
    'bom-ref': c.ref,
    name: c.name,
    ...(c.version ? { version: c.version } : {}),
    ...(c.purl ? { purl: c.purl } : {}),
    ...(c.supplier ? { supplier: { name: c.supplier } } : {}),
    ...(c.licenses.length ? { licenses: licenses(c.licenses) } : {}),
    ...(hashesOf(c).length ? { hashes: hashesOf(c).map((h) => ({ alg: h.alg, content: h.value })) } : {}),
  });
  const hashesOf = (c: Component) => c.hashes.flatMap((h) => hashOf(h.alg, h.value) ?? []);
  const described = rootComp ? rootComp.ref : s.name && s.root ? s.root : undefined;
  const known = new Set([...refs, ...(described ? [described] : [])]);
  const serial = s.serial && UUID_URN.test(s.serial) ? s.serial : `urn:uuid:${(o.serial ?? randomUUID)()}`;
  return {
    bomFormat: 'CycloneDX',
    specVersion,
    serialNumber: serial,
    version: 1,
    metadata: {
      timestamp: s.created ?? (o.now ?? (() => new Date()))().toISOString(),
      // 1.4 lists tools as an array; 1.5 and later use an object with components.
      ...(s.tool ? { tools: specVersion === '1.4' ? [{ name: s.tool }] : { components: [{ type: 'application', name: s.tool }] } } : {}),
      ...(rootComp ? { component: comp(rootComp) } : s.name ? { component: { type: 'application', ...(s.root ? { 'bom-ref': s.root } : {}), name: s.name, ...(s.rootVersion ? { version: s.rootVersion } : {}) } } : {}),
    },
    components: s.components.filter((c) => c.ref !== s.root).map(comp),
    // Only refs the document defines, each dependency once: a dependsOn list is a set, and a dangling ref names nothing.
    dependencies: Object.keys(s.dependencies)
      .filter((ref) => known.has(ref))
      .sort()
      .map((ref) => ({ ref, dependsOn: [...new Set(s.dependencies[ref] ?? [])].filter((d) => known.has(d)).sort() })),
  };
}

// ---- SPDX

export function parseSpdx(input: unknown): Sbom {
  const o = load(input);
  const ver = str(o.spdxVersion, 20);
  const m = /^SPDX-(2\.[23])$/.exec(ver ?? '');
  if (!m) throw new SbomError(`${String(o.spdxVersion ?? 'this document').slice(0, 20)} is not SPDX 2.2 or 2.3 JSON`);
  const comps: Component[] = [];
  const seen = new Set<string>();
  for (const raw of arr(o.packages)) {
    const p = obj(raw);
    if (!p) continue;
    if (comps.length >= LIMITS.components) throw new SbomError('too many packages');
    const ref = str(p.SPDXID, 500);
    const name = str(p.name, 500);
    if (!ref || !/^SPDXRef-[A-Za-z0-9.-]+$/.test(ref) || !name) throw new SbomError('a package needs an SPDXID like SPDXRef-x and a name');
    if (seen.has(ref)) throw new SbomError(`two packages have the id ${ref}`);
    seen.add(ref);
    let purl: string | undefined;
    for (const r of arr(p.externalRefs)) {
      const ro = obj(r);
      if (ro?.referenceType === 'purl' && typeof ro.referenceLocator === 'string') purl = checkPurl(ro.referenceLocator) ?? purl;
    }
    const lic = [str(p.licenseConcluded, 500), str(p.licenseDeclared, 500)].find((l) => l && l !== 'NOASSERTION' && l !== 'NONE' && isLicenseExpression(l));
    const hashes = arr(p.checksums).flatMap((h) => {
      const ho = obj(h);
      const x = hashOf(str(ho?.algorithm, 20), str(ho?.checksumValue, 200));
      return x ? [x] : [];
    });
    const sup = str(p.supplier, 300);
    const version = str(p.versionInfo, 200);
    comps.push({ ref, name, ...(version ? { version } : {}), type: 'library', ...(purl ? { purl } : {}), licenses: lic ? [lic] : [], hashes, ...(sup && sup !== 'NOASSERTION' ? { supplier: sup.replace(/^(Organization|Person): /, '') } : {}) });
  }
  const deps: Record<string, string[]> = {};
  let root: string | undefined;
  let edges = 0;
  for (const r of arr(o.relationships)) {
    const ro = obj(r);
    const a = str(ro?.spdxElementId, 500);
    const b = str(ro?.relatedSpdxElement, 500);
    const t = str(ro?.relationshipType, 40);
    if (!a || !b || !t) continue;
    if (t === 'DESCRIBES' && a === 'SPDXRef-DOCUMENT') root ??= b;
    else if (t === 'DEPENDS_ON' && seen.has(a) && seen.has(b)) (deps[a] ??= []).push(b);
    else if (t === 'DEPENDENCY_OF' && seen.has(a) && seen.has(b)) (deps[b] ??= []).push(a);
    if (++edges > LIMITS.edges) throw new SbomError('too many relationships');
  }
  for (const k of Object.keys(deps)) deps[k] = [...new Set(deps[k])];
  const ci = obj(o.creationInfo);
  const tool = arr(ci?.creators).map((c) => (typeof c === 'string' ? /^Tool: (.+)$/.exec(c)?.[1] : undefined)).find(Boolean);
  const created = str(ci?.created, 40);
  const serial = str(o.documentNamespace, 500);
  const name = str(o.name, 500);
  return { format: 'spdx', specVersion: m[1]!, ...(serial ? { serial } : {}), ...(created ? { created } : {}), ...(tool ? { tool } : {}), ...(name ? { name } : {}), ...(root && seen.has(root) ? { root } : {}), components: comps, dependencies: deps };
}

export function writeSpdx(input: Sbom, o: { now?: () => Date; namespace?: () => string } = {}): Record<string, unknown> {
  const s: Sbom = input.root && !input.components.some((c) => c.ref === input.root) && input.name ? { ...input, components: [{ ref: input.root, name: input.name, ...(input.rootVersion ? { version: input.rootVersion } : {}), type: 'application', licenses: [], hashes: [] }, ...input.components] } : input;
  const idOf = (ref: string) => (/^SPDXRef-[A-Za-z0-9.-]+$/.test(ref) ? ref : `SPDXRef-${ref.replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'x'}`);
  const ids = new Map<string, string>();
  const used = new Set<string>(['SPDXRef-DOCUMENT']);
  for (const c of s.components) {
    let id = idOf(c.ref);
    let n = 1;
    while (used.has(id)) id = `${idOf(c.ref)}-${++n}`;
    used.add(id);
    ids.set(c.ref, id);
  }
  // A license that is not an SPDX expression (a free-text name) is declared as a LicenseRef with its text, as SPDX asks.
  const extracted = new Map<string, string>();
  const refOf = (text: string): string => {
    const base = `LicenseRef-${text.replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'x'}`;
    let id = base;
    for (let n = 2; extracted.has(id) && extracted.get(id) !== text; n++) id = `${base}-${n}`;
    extracted.set(id, text);
    return id;
  };
  const licenseOf = (list: readonly string[]): string => {
    if (!list.length) return 'NOASSERTION';
    const parts = list.map((l) => (isLicenseExpression(l) ? l : refOf(l)));
    return parts.length === 1 ? parts[0]! : parts.map((l) => (/\s/.test(l) ? `(${l})` : l)).join(' AND ');
  };
  const created = new Date(s.created ?? (o.now ?? (() => new Date()))());
  const checksums = (c: Component) =>
    c.hashes.flatMap((h) => {
      const x = hashOf(h.alg, h.value);
      return x ? [{ algorithm: spdxAlg(x.alg)!, checksumValue: x.value }] : [];
    });
  const rel: { spdxElementId: string; relationshipType: string; relatedSpdxElement: string }[] = [];
  if (s.root && ids.has(s.root)) rel.push({ spdxElementId: 'SPDXRef-DOCUMENT', relationshipType: 'DESCRIBES', relatedSpdxElement: ids.get(s.root)! });
  for (const a of Object.keys(s.dependencies).sort()) for (const b of [...(s.dependencies[a] ?? [])].sort()) if (ids.has(a) && ids.has(b)) rel.push({ spdxElementId: ids.get(a)!, relationshipType: 'DEPENDS_ON', relatedSpdxElement: ids.get(b)! });
  return {
    spdxVersion: `SPDX-${s.format === 'spdx' ? s.specVersion : '2.3'}`,
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: s.name ?? 'sbom',
    documentNamespace: s.serial?.startsWith('http') ? s.serial : (o.namespace ?? (() => `https://example.invalid/spdx/${randomUUID()}`))(),
    creationInfo: { created: (Number.isNaN(created.getTime()) ? (o.now ?? (() => new Date()))() : created).toISOString().replace(/\.\d+Z$/, 'Z'), creators: [`Tool: ${s.tool ?? 'sbom-block'}`] },
    packages: s.components.map((c) => ({
      SPDXID: ids.get(c.ref)!,
      name: c.name,
      ...(c.version ? { versionInfo: c.version } : {}),
      downloadLocation: 'NOASSERTION',
      filesAnalyzed: false,
      licenseConcluded: licenseOf(c.licenses),
      licenseDeclared: licenseOf(c.licenses),
      copyrightText: 'NOASSERTION',
      ...(c.supplier ? { supplier: `Organization: ${c.supplier}` } : {}),
      ...(checksums(c).length ? { checksums: checksums(c) } : {}),
      ...(c.purl ? { externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: c.purl }] } : {}),
    })),
    ...(extracted.size ? { hasExtractedLicensingInfos: [...extracted].map(([licenseId, text]) => ({ licenseId, extractedText: text, name: text.slice(0, 200) })) } : {}),
    relationships: rel,
  };
}

// -------------------------------------------------------------------------------------------------------------
// Vulnerabilities

export type Severity = 'low' | 'moderate' | 'high' | 'critical';
const RANK: Record<Severity, number> = { low: 1, moderate: 2, high: 3, critical: 4 };
export interface Range {
  readonly introduced?: string;
  readonly fixed?: string;
  readonly lastAffected?: string;
}
export interface Vuln {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly summary?: string;
  readonly severity: Severity;
  /** The package by purl type, namespace and name. */
  readonly package: { readonly type: string; readonly namespace?: string; readonly name: string };
  readonly ranges?: readonly Range[];
  readonly versions?: readonly string[];
}

/** An upkeep advisory (package name only, npm unless said) as a Vuln. */
export function fromUpkeep(a: Advisory, type = 'npm'): Vuln {
  const scoped = a.package.startsWith('@') ? a.package.slice(1).split('/') : undefined;
  return { id: a.id, severity: a.severity, package: scoped && scoped.length === 2 ? { type, namespace: `@${scoped[0]}`, name: scoped[1]! } : { type, name: a.package }, ranges: [{ ...(a.introducedIn ? { introduced: a.introducedIn } : {}), fixed: a.fixedIn }] };
}

export function inRanges(version: string, v: Pick<Vuln, 'ranges' | 'versions'>): boolean {
  if (v.versions?.includes(version)) return true;
  return (v.ranges ?? []).some((r) => {
    if (r.introduced && r.introduced !== '0' && compare(version, r.introduced) < 0) return false;
    if (r.fixed) return compare(version, r.fixed) < 0;
    if (r.lastAffected) return compare(version, r.lastAffected) <= 0;
    return true;
  });
}

export interface Finding {
  readonly vuln: string;
  readonly aliases: readonly string[];
  readonly severity: Severity;
  readonly component: string;
  readonly purl: string;
  readonly version: string;
  readonly fixedIn?: string;
  readonly summary?: string;
  /** direct: a dependency of the root; transitive: reached through others; unknown: no graph to say. */
  readonly via: 'direct' | 'transitive' | 'unknown';
  readonly path: readonly string[];
}

function pathsFromRoot(s: Sbom): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!s.root) return out;
  out.set(s.root, [s.root]);
  const q = [s.root];
  for (let i = 0; i < q.length; i++) {
    const cur = q[i]!;
    for (const n of own(s.dependencies, cur) ?? []) {
      if (out.has(n)) continue;
      out.set(n, [...out.get(cur)!, n]);
      q.push(n);
    }
  }
  return out;
}

export function matchAdvisories(s: Sbom, vulns: readonly Vuln[]): Finding[] {
  const byPkg = new Map<string, Vuln[]>();
  for (const v of vulns) {
    const k = purlKey({ type: v.package.type, ...(v.package.namespace ? { namespace: v.package.namespace } : {}), name: v.package.name });
    const nk = purlKey(normalise({ type: v.package.type, ...(v.package.namespace ? { namespace: v.package.namespace } : {}), name: v.package.name }));
    for (const key of new Set([k, nk])) (byPkg.get(key) ?? byPkg.set(key, []).get(key)!).push(v);
  }
  const paths = pathsFromRoot(s);
  const out: Finding[] = [];
  for (const c of s.components) {
    if (!c.purl || !c.version) continue;
    const p = parsePurl(c.purl);
    for (const v of byPkg.get(purlKey(p)) ?? []) {
      if (!inRanges(c.version, v)) continue;
      const path = paths.get(c.ref);
      const fixed = (v.ranges ?? []).map((r) => r.fixed).filter((x): x is string => !!x && compare(c.version!, x) < 0).sort(compare)[0];
      out.push({
        vuln: v.id,
        aliases: v.aliases ?? [],
        severity: v.severity,
        component: c.ref,
        purl: c.purl,
        version: c.version,
        ...(fixed ? { fixedIn: fixed } : {}),
        ...(v.summary ? { summary: v.summary } : {}),
        via: !path ? 'unknown' : path.length <= 2 ? 'direct' : 'transitive',
        path: path ?? [],
      });
    }
  }
  return out.sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.vuln.localeCompare(b.vuln) || a.component.localeCompare(b.component));
}

export const failing = (f: readonly Finding[], atLeast: Severity): Finding[] => f.filter((x) => RANK[x.severity] >= RANK[atLeast]);

// ---- VEX

export type VexStatus = 'not_affected' | 'affected' | 'fixed' | 'under_investigation';
export interface VexStatement {
  readonly vuln: string;
  /** A purl without version covers every version; with a version, that one; or a component ref. */
  readonly product: string;
  readonly status: VexStatus;
  readonly justification?: string;
  readonly detail?: string;
}

const CDX_STATE: Record<string, VexStatus> = { not_affected: 'not_affected', false_positive: 'not_affected', resolved: 'fixed', resolved_with_pedigree: 'fixed', exploitable: 'affected', in_triage: 'under_investigation' };
const JUSTIFICATIONS = ['code_not_present', 'code_not_reachable', 'requires_configuration', 'requires_dependency', 'requires_environment', 'protected_by_compiler', 'protected_at_runtime', 'protected_at_perimeter', 'protected_by_mitigating_control'];
const TO_CDX: Record<VexStatus, string> = { not_affected: 'not_affected', fixed: 'resolved', affected: 'exploitable', under_investigation: 'in_triage' };

export function parseVex(input: unknown): VexStatement[] {
  const o = load(input);
  const out: VexStatement[] = [];
  for (const raw of arr(o.vulnerabilities)) {
    const v = obj(raw);
    const id = str(v?.id, 200);
    const a = obj(v?.analysis);
    const status = own(CDX_STATE, str(a?.state, 40) ?? '');
    if (!id || !status) continue;
    for (const af of arr(v?.affects)) {
      const ref = str(obj(af)?.ref, 2048);
      if (!ref) continue;
      const j = str(a?.justification, 100);
      const just = j && JUSTIFICATIONS.includes(j) ? j : undefined;
      const detail = str(a?.detail, 2000);
      out.push({ vuln: id, product: ref, status, ...(just ? { justification: just } : {}), ...(detail ? { detail } : {}) });
    }
  }
  return out;
}

export function writeVex(statements: readonly VexStatement[]): Record<string, unknown> {
  for (const s of statements) {
    if (!Object.hasOwn(TO_CDX, s.status)) throw new SbomError(`${JSON.stringify(String(s.status).slice(0, 30))} is not a VEX status`);
    if (s.justification !== undefined && !JUSTIFICATIONS.includes(s.justification)) throw new SbomError(`${JSON.stringify(s.justification.slice(0, 40))} is not a CycloneDX justification`);
  }
  const byVuln = new Map<string, VexStatement[]>();
  for (const s of statements) (byVuln.get(`${s.vuln}\u0000${s.status}\u0000${s.justification ?? ''}\u0000${s.detail ?? ''}`) ?? byVuln.set(`${s.vuln}\u0000${s.status}\u0000${s.justification ?? ''}\u0000${s.detail ?? ''}`, []).get(`${s.vuln}\u0000${s.status}\u0000${s.justification ?? ''}\u0000${s.detail ?? ''}`)!).push(s);
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    vulnerabilities: [...byVuln.values()].map((g) => ({
      id: g[0]!.vuln,
      analysis: { state: TO_CDX[g[0]!.status], ...(g[0]!.justification ? { justification: g[0]!.justification } : {}), ...(g[0]!.detail ? { detail: g[0]!.detail } : {}) },
      affects: g.map((s) => ({ ref: s.product })),
    })),
  };
}

export interface Applied {
  readonly active: Finding[];
  readonly suppressed: { finding: Finding; statement: VexStatement }[];
}

function productMatches(st: VexStatement, f: Finding): boolean {
  if (st.product === f.component || st.product === f.purl) return true;
  if (st.product.startsWith('pkg:')) {
    try {
      const p = parsePurl(st.product);
      const fp = parsePurl(f.purl);
      return purlKey(p) === purlKey(fp) && (p.version === undefined || p.version === fp.version);
    } catch {
      return false;
    }
  }
  return false;
}

/** not_affected and fixed statements remove findings from the active list; the rest leave them. A later statement wins. */
export function applyVex(findings: readonly Finding[], statements: readonly VexStatement[]): Applied {
  const active: Finding[] = [];
  const suppressed: Applied['suppressed'] = [];
  for (const f of findings) {
    const ids = new Set([f.vuln, ...f.aliases]);
    const st = [...statements].reverse().find((s) => ids.has(s.vuln) && productMatches(s, f));
    if (st && (st.status === 'not_affected' || st.status === 'fixed')) suppressed.push({ finding: f, statement: st });
    else active.push(f);
  }
  return { active, suppressed };
}

// ---- Diff

export function diffSboms(a: Sbom, b: Sbom): { added: Component[]; removed: Component[]; changed: { name: string; from: string | undefined; to: string | undefined }[] } {
  const key = (c: Component) => (c.purl ? purlKey(parsePurl(c.purl)) : `name/${c.name}`);
  // A package can appear at several versions in one SBOM, so each package is the set of versions it is present at.
  const group = (s: Sbom) => {
    const m = new Map<string, Component[]>();
    for (const c of s.components) (m.get(key(c)) ?? m.set(key(c), []).get(key(c))!).push(c);
    return m;
  };
  const ga = group(a);
  const gb = group(b);
  const added = [...gb].filter(([k]) => !ga.has(k)).flatMap(([, cs]) => cs);
  const removed = [...ga].filter(([k]) => !gb.has(k)).flatMap(([, cs]) => cs);
  const changed: { name: string; from: string | undefined; to: string | undefined }[] = [];
  for (const [k, cs] of gb) {
    const before = ga.get(k);
    if (!before) continue;
    const va = new Set(before.map((c) => c.version));
    const vb = new Set(cs.map((c) => c.version));
    const gone = [...va].filter((v) => !vb.has(v));
    const came = [...vb].filter((v) => !va.has(v));
    for (let i = 0; i < Math.max(gone.length, came.length); i++) changed.push({ name: cs[0]!.name, from: gone[i], to: came[i] });
  }
  return { added, removed, changed };
}
