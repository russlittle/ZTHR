/**
 * Load and soak checks with pass/fail thresholds. A load run calls a target at a steady arrival rate (open model,
 * so a slow service does not quietly lower the load) for a duration, and reports throughput, error rate and latency
 * percentiles against limits. Every call has a time limit; one that has not settled by then counts as an error and
 * is no longer waited for, so a target that hangs fails the run instead of hanging it. A soak repeats it for longer and fits a line through memory (or any gauge) over time,
 * failing on a steady climb even when every single sample looks fine: the shape of a leak.
 */

export interface Limits {
  readonly p95Ms?: number;
  readonly p99Ms?: number;
  readonly maxErrorRate?: number;
  readonly minRps?: number;
}

export interface Report {
  readonly sent: number;
  readonly ok: number;
  readonly errors: number;
  readonly rps: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly pass: boolean;
  readonly failures: readonly string[];
}

/** The p-th percentile (nearest rank) of an ascending list; 0 for an empty list. `p` is a number from 0 to 100. */
export function percentile(sorted: readonly number[], p: number): number {
  if (!(p >= 0 && p <= 100)) throw new RangeError('a percentile is a number from 0 to 100');
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i]!;
}

/**
 * Judges a run. Data that cannot be trusted is refused, not passed: a latency that is not a number of milliseconds
 * from 0 up, an error count that is not a whole number, a duration that is not above 0, or a limit that is not a
 * number all throw, and a run that sent nothing fails, because nothing was measured.
 */
export function judge(latencies: readonly number[], errors: number, seconds: number, limits: Limits): Report {
  if (!Number.isInteger(errors) || errors < 0) throw new RangeError('errors is a whole number from 0 up');
  if (!(Number.isFinite(seconds) && seconds > 0)) throw new RangeError('seconds is a number above 0');
  for (const l of latencies) if (!(Number.isFinite(l) && l >= 0)) throw new RangeError('a latency is a number of milliseconds from 0 up');
  for (const [k, v] of Object.entries(limits)) if (v !== undefined && !(Number.isFinite(v) && v >= 0)) throw new RangeError(`the limit ${k} is a number from 0 up`);
  const s = [...latencies].sort((a, b) => a - b);
  const sent = latencies.length + errors;
  const r = { sent, ok: latencies.length, errors, rps: sent / seconds, p50: percentile(s, 50), p95: percentile(s, 95), p99: percentile(s, 99), max: s.at(-1) ?? 0 };
  const f: string[] = [];
  if (limits.p95Ms !== undefined && r.p95 > limits.p95Ms) f.push(`p95 ${r.p95} ms is over ${limits.p95Ms} ms`);
  if (limits.p99Ms !== undefined && r.p99 > limits.p99Ms) f.push(`p99 ${r.p99} ms is over ${limits.p99Ms} ms`);
  if (limits.maxErrorRate !== undefined && sent && errors / sent > limits.maxErrorRate) f.push(`${((errors / sent) * 100).toFixed(2)}% errors is over ${(limits.maxErrorRate * 100).toFixed(2)}%`);
  if (limits.minRps !== undefined && r.rps < limits.minRps) f.push(`${r.rps.toFixed(1)} requests a second is under ${limits.minRps}`);
  if (sent === 0) f.push('no requests were made, so nothing was measured');
  return { ...r, pass: f.length === 0, failures: f };
}

/**
 * Calls `target` at `rps` for `seconds`; calls start on schedule whether or not earlier ones have finished. A call
 * that has not settled within `timeoutMs` (30 seconds if not given) counts as an error and in `timeouts`; whatever it
 * does later is ignored. The time limit runs on real timers, apart from `now` and `sleep`. The reported rate is over
 * the whole run, until the last call settles or times out. The run keeps one latency per call, so a plan of more than
 * `maxCalls` (1,000,000 if not given) is refused before it starts; so are an `rps` or `seconds` that is not above 0.
 */
export async function load(target: () => Promise<unknown>, o: { rps: number; seconds: number; limits: Limits; timeoutMs?: number; maxCalls?: number; now?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<Report & { readonly timeouts: number }> {
  const timeoutMs = o.timeoutMs ?? 30_000;
  if (!(Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647)) throw new Error('a request time limit is a number of milliseconds above 0 and under 24 days');
  if (!(Number.isFinite(o.rps) && o.rps > 0)) throw new RangeError('rps is a number above 0');
  if (!(Number.isFinite(o.seconds) && o.seconds > 0)) throw new RangeError('seconds is a number above 0');
  const total = Math.round(o.rps * o.seconds);
  const maxCalls = o.maxCalls ?? 1_000_000;
  if (!(total <= maxCalls)) throw new RangeError(`a run is at most ${maxCalls} calls, and this one plans ${total}`);
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lat: number[] = [];
  let errors = 0;
  let timeouts = 0;
  const start = now();
  const running: Promise<void>[] = [];
  for (let i = 0; i < total; i++) {
    const due = start + (i * 1000) / o.rps;
    const wait = due - now();
    if (wait > 0) await sleep(wait);
    const t0 = now();
    let call: Promise<unknown>;
    try {
      call = Promise.resolve(target());
    } catch (e) {
      call = Promise.reject(e);
    }
    running.push(
      new Promise<void>((settle) => {
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          errors++;
          timeouts++;
          settle();
        }, timeoutMs);
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (ok) lat.push(now() - t0);
          else errors++;
          settle();
        };
        call.then(
          () => finish(true),
          () => finish(false),
        );
      }),
    );
  }
  await Promise.all(running);
  // Throughput over the time the run really took: a service that cannot keep up stretches it past the plan.
  return { ...judge(lat, errors, Math.max(o.seconds, (now() - start) / 1000), o.limits), timeouts };
}

/** Least-squares slope of samples over time, per hour. */
export function slope(samples: readonly { at: number; value: number }[]): number {
  for (const x of samples) if (!(Number.isFinite(x.at) && Number.isFinite(x.value))) throw new RangeError('a sample is a finite time and a finite value');
  const n = samples.length;
  if (n < 2) return 0;
  const mx = samples.reduce((s, x) => s + x.at, 0) / n;
  const my = samples.reduce((s, x) => s + x.value, 0) / n;
  const num = samples.reduce((s, x) => s + (x.at - mx) * (x.value - my), 0);
  const den = samples.reduce((s, x) => s + (x.at - mx) ** 2, 0);
  return den ? (num / den) * 3_600_000 : 0;
}

/**
 * A soak verdict: fails if the gauge climbs faster than `maxPerHour`, with the fit's strength to rule out noise.
 * Fewer than two samples, or samples that all share one time, cannot show a trend and throw instead of passing.
 */
export function soak(samples: readonly { at: number; value: number }[], maxPerHour: number): { perHour: number; r2: number; leak: boolean } {
  if (!Number.isFinite(maxPerHour)) throw new RangeError('maxPerHour is a number');
  if (samples.length < 2 || samples.every((x) => x.at === samples[0]!.at)) throw new RangeError('a soak needs at least two samples at different times');
  const perHour = slope(samples);
  const n = samples.length;
  const my = samples.reduce((s, x) => s + x.value, 0) / (n || 1);
  const mx = samples.reduce((s, x) => s + x.at, 0) / (n || 1);
  const b = perHour / 3_600_000;
  const ssTot = samples.reduce((s, x) => s + (x.value - my) ** 2, 0);
  const ssRes = samples.reduce((s, x) => s + (x.value - (my + b * (x.at - mx))) ** 2, 0);
  const r2 = ssTot ? 1 - ssRes / ssTot : 0;
  return { perHour, r2, leak: perHour > maxPerHour && r2 > 0.5 };
}
