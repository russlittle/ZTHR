/**
 * GitHub Actions expressions (`${{ … }}` and `if:`), parsed and evaluated, so a workflow's conditions are read the way
 * the runner reads them rather than matched as text. Literals, context access (a.b, a['b'], a.*), !, ==, !=, <, <=,
 * >, >=, &&, || with the runner's coercions, and the functions a workflow can call. Every context name an expression
 * reads is reported, so a caller can see which variables and secrets a condition depends on.
 */

export type Value = string | number | boolean | null | Value[] | { [k: string]: Value };

type Tok = { t: 'str' | 'num' | 'id' | 'op' | 'eof'; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "'") {
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new Error(`unterminated string in ${src}`);
        if (src[i] === "'" && src[i + 1] === "'") {
          s += "'";
          i += 2;
        } else if (src[i] === "'") {
          i++;
          break;
        } else s += src[i++];
      }
      out.push({ t: 'str', v: s });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if ('!<>()[].,*'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    const num = /^(?:0x[0-9a-f]+|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/i.exec(src.slice(i));
    if (num && !/[A-Za-z_]/.test(src[i - 1] ?? '')) {
      out.push({ t: 'num', v: num[0] });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i));
    if (id) {
      out.push({ t: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    throw new Error(`cannot read ${JSON.stringify(src.slice(i, i + 10))} in ${src}`);
  }
  out.push({ t: 'eof', v: '' });
  return out;
}

export type Node =
  | { k: 'lit'; v: Value }
  | { k: 'ctx'; name: string }
  | { k: 'idx'; obj: Node; key: Node | '*' }
  | { k: 'not'; e: Node }
  | { k: 'bin'; op: string; l: Node; r: Node }
  | { k: 'call'; fn: string; args: Node[] };

export function parseExpr(src: string): Node {
  const ts = lex(src);
  let p = 0;
  const peek = () => ts[p]!;
  const eat = (v?: string) => {
    const t = ts[p]!;
    if (v !== undefined && t.v !== v) throw new Error(`expected ${v} at ${t.v || 'end'} in ${src}`);
    p++;
    return t;
  };
  const or = (): Node => {
    let l = and();
    while (peek().v === '||') {
      eat();
      l = { k: 'bin', op: '||', l, r: and() };
    }
    return l;
  };
  const and = (): Node => {
    let l = cmp();
    while (peek().v === '&&') {
      eat();
      l = { k: 'bin', op: '&&', l, r: cmp() };
    }
    return l;
  };
  const cmp = (): Node => {
    let l = unary();
    while (['==', '!=', '<', '<=', '>', '>='].includes(peek().v) && peek().t === 'op') {
      const op = eat().v;
      l = { k: 'bin', op, l, r: unary() };
    }
    return l;
  };
  const unary = (): Node => {
    if (peek().v === '!' && peek().t === 'op') {
      eat();
      return { k: 'not', e: unary() };
    }
    return postfix(primary());
  };
  const postfix = (n: Node): Node => {
    for (;;) {
      if (peek().v === '.' && peek().t === 'op') {
        eat();
        if (peek().v === '*') {
          eat();
          n = { k: 'idx', obj: n, key: '*' };
        } else n = { k: 'idx', obj: n, key: { k: 'lit', v: eat().v } };
      } else if (peek().v === '[' && peek().t === 'op') {
        eat();
        if (peek().v === '*') {
          eat();
          eat(']');
          n = { k: 'idx', obj: n, key: '*' };
        } else {
          const key = or();
          eat(']');
          n = { k: 'idx', obj: n, key };
        }
      } else return n;
    }
  };
  const primary = (): Node => {
    const t = eat();
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.v === '(' && t.t === 'op') {
      const e = or();
      eat(')');
      return e;
    }
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (peek().v === '(' && peek().t === 'op') {
        eat();
        const args: Node[] = [];
        if (peek().v !== ')') {
          args.push(or());
          while (peek().v === ',') {
            eat();
            args.push(or());
          }
        }
        eat(')');
        return { k: 'call', fn: t.v.toLowerCase(), args };
      }
      // Context names are case-insensitive on the runner: VARS.X, Vars.X and vars.X are one read.
      return { k: 'ctx', name: t.v.toLowerCase() };
    }
    throw new Error(`unexpected ${t.v || 'end'} in ${src}`);
  };
  const e = or();
  if (peek().t !== 'eof') throw new Error(`trailing ${peek().v} in ${src}`);
  return e;
}

export const truthy = (v: Value | undefined): boolean => !(v === undefined || v === null || v === false || v === '' || v === 0 || (typeof v === 'number' && Number.isNaN(v)));

const toNum = (v: Value | undefined): number => (v === null || v === undefined ? 0 : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' ? v : typeof v === 'string' ? (v.trim() === '' ? 0 : Number(v)) : NaN);

export const toStr = (v: Value | undefined): string => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

function eq(a: Value | undefined, b: Value | undefined): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'object' || typeof b === 'object') return a === b;
  return toNum(a) === toNum(b);
}

export interface Scope {
  readonly ctx: Readonly<Record<string, Value>>;
  /** Status functions, from the job so far. */
  readonly status?: { success: boolean; failure: boolean; cancelled: boolean };
  /** Every context path read, as "vars.X", "secrets.Y", "steps.z.outputs.w". */
  readonly reads?: Set<string>;
}

function pathOf(n: Node): string | null {
  if (n.k === 'ctx') return n.name;
  if (n.k === 'idx' && n.key !== '*' && n.key.k === 'lit') {
    const b = pathOf(n.obj);
    // Variable and secret names are case-insensitive too: one setting, however it is spelled.
    return b === null ? null : `${b}.${b === 'vars' || b === 'secrets' ? toStr(n.key.v).toUpperCase() : toStr(n.key.v)}`;
  }
  return null;
}

export function evaluate(n: Node, s: Scope): Value {
  switch (n.k) {
    case 'lit':
      return n.v;
    case 'ctx': {
      s.reads?.add(n.name);
      return s.ctx[n.name] ?? null;
    }
    case 'idx': {
      const p = pathOf(n);
      if (p) s.reads?.add(p);
      const o = evaluate(n.obj, s);
      if (n.key === '*') return Array.isArray(o) ? o : o && typeof o === 'object' ? Object.values(o) : [];
      const k = toStr(evaluate(n.key, s));
      if (Array.isArray(o)) return o[Number(k)] ?? null;
      if (o && typeof o === 'object') {
        const hit = Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
        return hit === undefined ? null : (o[hit] ?? null);
      }
      return null;
    }
    case 'not':
      return !truthy(evaluate(n.e, s));
    case 'bin': {
      if (n.op === '&&') {
        const l = evaluate(n.l, s);
        return truthy(l) ? evaluate(n.r, s) : l;
      }
      if (n.op === '||') {
        const l = evaluate(n.l, s);
        return truthy(l) ? l : evaluate(n.r, s);
      }
      const l = evaluate(n.l, s);
      const r = evaluate(n.r, s);
      if (n.op === '==') return eq(l, r);
      if (n.op === '!=') return !eq(l, r);
      const [a, b] = typeof l === 'string' && typeof r === 'string' ? [l.toLowerCase(), r.toLowerCase()] : [toNum(l), toNum(r)];
      return n.op === '<' ? a < b : n.op === '<=' ? a <= b : n.op === '>' ? a > b : a >= b;
    }
    case 'call': {
      const a = n.args.map((x) => evaluate(x, s));
      const st = s.status ?? { success: true, failure: false, cancelled: false };
      switch (n.fn) {
        case 'success':
          return st.success;
        case 'failure':
          return st.failure;
        case 'always':
          return true;
        case 'cancelled':
          return st.cancelled;
        case 'contains': {
          const [h, x] = a;
          return Array.isArray(h) ? h.some((y) => eq(y, x ?? null)) : toStr(h).toLowerCase().includes(toStr(x).toLowerCase());
        }
        case 'startswith':
          return toStr(a[0]).toLowerCase().startsWith(toStr(a[1]).toLowerCase());
        case 'endswith':
          return toStr(a[0]).toLowerCase().endsWith(toStr(a[1]).toLowerCase());
        case 'format':
          return toStr(a[0]).replace(/\{(\d+)\}/g, (_, i: string) => toStr(a[Number(i) + 1]));
        case 'join':
          return Array.isArray(a[0]) ? a[0].map(toStr).join(a.length > 1 ? toStr(a[1]) : ',') : toStr(a[0]);
        case 'tojson':
          return JSON.stringify(a[0] ?? null);
        case 'fromjson':
          try {
            return JSON.parse(toStr(a[0])) as Value;
          } catch {
            return null;
          }
        case 'hashfiles':
          return '';
        default:
          throw new Error(`unknown function ${n.fn}`);
      }
    }
  }
}

/** Evaluate an `if:` (bare, or wrapped in ${{ }}). Without one, the runner's default is success(). */
export function condition(src: string | boolean | undefined, s: Scope): boolean {
  if (src === undefined || src === '') return evaluate({ k: 'call', fn: 'success', args: [] }, s) as boolean;
  if (typeof src === 'boolean') return src;
  const t = src.trim();
  const inner = /^\$\{\{([\s\S]*)\}\}$/.exec(t)?.[1] ?? t;
  const n = parseExpr(inner);
  const usesStatus = (x: Node): boolean => (x.k === 'call' && ['success', 'failure', 'always', 'cancelled'].includes(x.fn)) || (x.k === 'not' && usesStatus(x.e)) || (x.k === 'bin' && (usesStatus(x.l) || usesStatus(x.r))) || (x.k === 'call' && x.args.some(usesStatus));
  const v = truthy(evaluate(n, s));
  return usesStatus(n) ? v : v && (s.status?.success ?? true);
}

/** Substitute every ${{ … }} in a string, as the runner does before a script or input is used. */
export function interpolate(text: string, s: Scope): string {
  return text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, e: string) => toStr(evaluate(parseExpr(e), s)));
}

/** Every context path an expression-bearing string reads, without evaluating it for effect. */
export function readsOf(text: string | boolean | undefined, bare = false): Set<string> {
  const reads = new Set<string>();
  if (typeof text !== 'string') return reads;
  const exprs = bare && !/\$\{\{/.test(text) ? [text] : [...text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]!);
  const walk = (n: Node): void => {
    const p = pathOf(n);
    if (p) {
      reads.add(p);
      return;
    }
    if (n.k === 'idx') {
      walk(n.obj);
      if (n.key !== '*') walk(n.key);
    }
    if (n.k === 'not') walk(n.e);
    if (n.k === 'bin') {
      walk(n.l);
      walk(n.r);
    }
    if (n.k === 'call') n.args.forEach(walk);
  };
  for (const e of exprs) {
    try {
      walk(parseExpr(e));
    } catch {
      /* unreadable expressions are reported by the simulator */
    }
  }
  return reads;
}
