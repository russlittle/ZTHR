import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, load, percentile, slope, soak } from './index.ts';

test('percentiles and thresholds', () => {
  const s = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.deepEqual([percentile(s, 50), percentile(s, 95), percentile(s, 99)], [50, 95, 99]);
  const r = judge(s, 3, 10, { p95Ms: 90, maxErrorRate: 0.01, minRps: 20 });
  assert.equal(r.pass, false);
  assert.deepEqual(r.failures, ['p95 95 ms is over 90 ms', '2.91% errors is over 1.00%', '10.3 requests a second is under 20']);
  assert.equal(judge(s, 0, 1, { p99Ms: 100 }).pass, true);
});

test('load keeps the arrival rate even when the target is slow (open model)', async () => {
  let clock = 0;
  const starts: number[] = [];
  const target = () => {
    starts.push(clock);
    return new Promise<void>((r) => setTimeout(r, 1));
  };
  const r = await load(target, { rps: 10, seconds: 1, limits: { maxErrorRate: 0 }, now: () => clock, sleep: async (ms) => void (clock += ms) });
  assert.equal(r.sent, 10);
  assert.deepEqual(starts, [0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
  let n = 0;
  const flaky = await load(() => (++n % 5 ? Promise.resolve() : Promise.reject(new Error('503'))), { rps: 20, seconds: 1, limits: { maxErrorRate: 0.1 }, now: () => clock, sleep: async (ms) => void (clock += ms) });
  assert.equal(flaky.errors, 4);
  assert.equal(flaky.pass, false);
});

test('a soak finds a steady climb that no single sample would flag, and ignores noise', () => {
  const hour = 3_600_000;
  const leak = Array.from({ length: 48 }, (_, i) => ({ at: i * hour * 0.25, value: 200 + i * 0.25 * 3 + (i % 3) }));
  const v = soak(leak, 1);
  assert.ok(v.leak && Math.abs(v.perHour - 3) < 0.5, JSON.stringify(v));
  const flat = Array.from({ length: 48 }, (_, i) => ({ at: i * hour * 0.25, value: 200 + ((i * 7) % 11) }));
  assert.equal(soak(flat, 1).leak, false);
});

test('throughput is measured over the time the run really took, so a service that cannot keep up fails minRps', async () => {
  let clock = 0;
  const slow = async () => {
    await null;
    clock += 1000;
  };
  const r = await load(slow, { rps: 10, seconds: 1, limits: { minRps: 9 }, now: () => clock, sleep: async (ms) => void (clock += ms) });
  assert.equal(r.sent, 10);
  assert.equal(r.pass, false, JSON.stringify(r));
  assert.match(r.failures[0]!, /requests a second is under 9/);
});

test('a target that throws before returning a promise counts as an error, not a crashed run', async () => {
  let clock = 0;
  const r = await load(() => { throw new Error('bad config'); }, { rps: 5, seconds: 1, limits: {}, now: () => clock, sleep: async (ms) => void (clock += ms) });
  assert.deepEqual([r.sent, r.errors], [5, 5]);
});

test('a target that never answers times out as an error instead of hanging the run', async () => {
  let n = 0;
  const hangsSometimes = () => (++n % 2 ? new Promise<void>(() => {}) : Promise.resolve());
  const guard = new Promise<'hung'>((r) => setTimeout(() => r('hung'), 2000).unref());
  const run = load(hangsSometimes, { rps: 100, seconds: 0.04, timeoutMs: 50, limits: { maxErrorRate: 0.1 } });
  const r = await Promise.race([run, guard]);
  assert.notEqual(r, 'hung', 'the run finished');
  if (r === 'hung') return;
  assert.deepEqual([r.sent, r.ok, r.errors, r.timeouts], [4, 2, 2, 2]);
  assert.equal(r.pass, false);
  assert.match(r.failures[0]!, /50\.00% errors/);
  await assert.rejects(load(() => Promise.resolve(), { rps: 1, seconds: 1, timeoutMs: 0, limits: {} }), /time limit/);
});

test('a call that answers after its time limit is not counted twice', async () => {
  const late = () => new Promise<void>((r) => setTimeout(r, 60));
  const r = await load(late, { rps: 100, seconds: 0.01, timeoutMs: 20, limits: {} });
  await new Promise((res) => setTimeout(res, 80));
  assert.deepEqual([r.sent, r.ok, r.errors, r.timeouts], [1, 0, 1, 1]);
});

const HOUR = 3_600_000;
const line = (ys: number[]) => ys.map((value, i) => ({ at: i * HOUR, value }));

test('percentile is right at its edges: empty, one sample, ties, the ends, bad p', () => {
  assert.equal(percentile([], 50), 0);
  assert.equal(percentile([], 100), 0);
  assert.equal(percentile([7], 0), 7);
  assert.equal(percentile([7], 99), 7);
  assert.equal(percentile([1, 2, 3, 4], 0), 1);
  assert.equal(percentile([1, 2, 3, 4], 100), 4);
  assert.equal(percentile([5, 5, 5, 9], 50), 5);
  assert.equal(percentile([5, 5, 5, 9], 75), 5);
  assert.equal(percentile([5, 5, 5, 9], 76), 9);
});

test('DEFECT: a percentile outside 0 to 100, or not a number, throws instead of returning undefined', () => {
  for (const p of [NaN, -1, 101, Infinity]) assert.throws(() => percentile([1, 2], p), /0 to 100/);
});

test('judge sorts numerically, reports the largest latency, and treats limits as inclusive', () => {
  const unsorted = [10, 9, 100, 2, 1];
  const r = judge(unsorted, 0, 1, {});
  assert.deepEqual([r.p50, r.p95, r.p99, r.max], [9, 100, 100, 100]);
  assert.deepEqual(unsorted, [10, 9, 100, 2, 1], 'the input is not reordered');
  assert.equal(judge([], 2, 1, {}).max, 0);
  const lat = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(judge(lat, 0, 10, { p95Ms: 95, p99Ms: 99, maxErrorRate: 0, minRps: 10 }).pass, true, 'exactly at every limit passes');
  assert.equal(judge(lat, 0, 10, { p95Ms: 94 }).pass, false);
  assert.deepEqual(judge(lat, 0, 10, { p99Ms: 98 }).failures, ['p99 99 ms is over 98 ms']);
  assert.equal(judge(lat, 0, 10, { p99Ms: 98 }).pass, false);
  assert.equal(judge(lat, 0, 10, { minRps: 10.5 }).pass, false);
  assert.equal(judge(lat, 5, 10, { maxErrorRate: 5 / 105 }).pass, true, 'an error rate at its limit passes');
  assert.equal(judge(lat, 5, 10, { maxErrorRate: 0.04 }).pass, false);
  assert.equal(judge(lat, 1, 10, { maxErrorRate: 0.5 }).pass, true);
  assert.equal(judge([1e9, 1e9, 1e9], 9, 1, {}).pass, true, 'no limits set, nothing to fail');
});

test('DEFECT: judge refuses data it cannot trust and fails a run that measured nothing', () => {
  const none = judge([], 0, 10, { p95Ms: 100, maxErrorRate: 0.1 });
  assert.equal(none.pass, false);
  assert.deepEqual(none.failures, ['no requests were made, so nothing was measured']);
  assert.equal(judge([], 0, 10, {}).pass, false);
  assert.equal(judge([], 3, 10, {}).pass, true, 'all errors is a measurement; only limits can fail it');
  assert.equal(judge([1], 0, 1, {}).pass, true);
  assert.throws(() => judge([1, NaN], 0, 1, {}), /latency/);
  assert.throws(() => judge([1, -1], 0, 1, {}), /latency/);
  assert.throws(() => judge([Infinity], 0, 1, {}), /latency/);
  for (const e of [NaN, -1, 1.5, Infinity]) assert.throws(() => judge([1], e, 1, {}), /errors/);
  for (const sec of [0, -5, NaN, Infinity]) assert.throws(() => judge([1], 0, sec, {}), /seconds/);
  assert.throws(() => judge([1], 0, 1, { p95Ms: NaN }), /p95Ms/);
  assert.throws(() => judge([1], 0, 1, { minRps: -1 }), /minRps/);
  assert.throws(() => judge([1], 0, 1, { maxErrorRate: Infinity }), /maxErrorRate/);
});

test('DEFECT: load refuses a plan it cannot run: rate or duration not above 0, not a number, or too many calls to hold', async () => {
  const ok = () => Promise.resolve();
  for (const rps of [0, -1, NaN, Infinity]) await assert.rejects(load(ok, { rps, seconds: 1, limits: {} }), /rps/);
  for (const seconds of [0, -1, NaN, Infinity]) await assert.rejects(load(ok, { rps: 1, seconds, limits: {} }), /seconds/);
  for (const timeoutMs of [NaN, Infinity, -1, 2 ** 31]) await assert.rejects(load(ok, { rps: 1, seconds: 1, timeoutMs, limits: {} }), /time limit/);
  await assert.rejects(load(ok, { rps: 1000, seconds: 1e9, limits: {} }), /at most 1000000 calls/);
  await assert.rejects(load(ok, { rps: 10, seconds: 1, maxCalls: 9, limits: {} }), /at most 9 calls, and this one plans 10/);
  const r = await load(ok, { rps: 10, seconds: 1, maxCalls: 10, limits: {}, now: () => 0, sleep: async () => {} });
  assert.equal(r.sent, 10);
  const empty = await load(ok, { rps: 1, seconds: 0.1, limits: {}, now: () => 0, sleep: async () => {} });
  assert.equal(empty.sent, 0);
  assert.equal(empty.pass, false, 'a plan that rounds to no calls measured nothing');
});

test('load sleeps only when it is ahead of schedule, and measures latency as the target took', async () => {
  let clock = 5000;
  const slept: number[] = [];
  const target = async () => {
    clock += 7;
  };
  const r = await load(target, { rps: 10, seconds: 1, limits: { minRps: 10, p95Ms: 7 }, now: () => clock, sleep: async (ms) => {
    slept.push(ms);
    await null;
    clock += ms;
  } });
  assert.ok(slept.every((ms) => ms > 0), JSON.stringify(slept));
  assert.equal(slept.length, 9, 'no sleep before the first call, which is due now');
  assert.deepEqual([r.p50, r.p95, r.max], [7, 7, 7]);
  assert.equal(r.rps, 10, 'a run that kept to its plan reports the planned rate');
  assert.equal(r.pass, true, JSON.stringify(r));
});

test('a run that falls behind reports the rate it really achieved', async () => {
  let clock = 5000;
  const slow = async () => {
    await null;
    clock += 2000;
  };
  const r = await load(slow, { rps: 2, seconds: 1, limits: {}, now: () => clock, sleep: async (ms) => void (clock += ms) });
  assert.equal(r.sent, 2);
  assert.ok(r.rps < 1 && r.rps > 0.1, `rps ${r.rps}`);
});

test('with the real clock, calls are spaced by the rate', async () => {
  const starts: number[] = [];
  await load(() => (starts.push(performance.now()), Promise.resolve()), { rps: 20, seconds: 0.1, limits: {} });
  assert.equal(starts.length, 2);
  assert.ok(starts[1]! - starts[0]! >= 40, `${starts[1]! - starts[0]!} ms apart`);
});

test('a call that answers after its time limit, while the run is still going, is not counted again', async () => {
  let n = 0;
  const lateThenHang = () => (++n === 1 ? new Promise<void>((r) => setTimeout(r, 200)) : new Promise<void>(() => {}));
  const r = await load(lateThenHang, { rps: 10, seconds: 0.2, timeoutMs: 150, limits: {} });
  assert.deepEqual([r.sent, r.ok, r.errors, r.timeouts], [2, 0, 2, 2]);
});

test('DEFECT: a slope over samples that are not finite throws instead of returning NaN', () => {
  assert.throws(() => slope([{ at: 0, value: NaN }, { at: 1, value: 1 }]), /finite/);
  assert.throws(() => slope([{ at: Infinity, value: 1 }, { at: 1, value: 1 }]), /finite/);
});

test('slope and soak give exact answers on exact lines and judge noise by fit', () => {
  assert.equal(slope([]), 0);
  assert.equal(slope([{ at: 0, value: 5 }]), 0);
  assert.equal(slope([{ at: 0, value: 100 }, { at: HOUR, value: 105 }]), 5, 'two samples are enough');
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  near(slope(line([100, 102, 104])), 2);
  near(slope(line([104, 102, 100])), -2);
  assert.equal(slope([{ at: 0, value: 1 }, { at: 0, value: 9 }]), 0, 'no spread in time');
  const perfect = soak(line([100, 102, 104, 106]), 1);
  assert.ok(Math.abs(perfect.perHour - 2) < 1e-9);
  assert.ok(Math.abs(perfect.r2 - 1) < 1e-12, String(perfect.r2));
  assert.equal(perfect.leak, true);
  // r2 against an independent Pearson correlation
  const ys = [3, 9, 4, 12, 8, 15, 11];
  const xs = ys.map((_, i) => i);
  const mx = xs.reduce((a, b) => a + b) / xs.length;
  const my = ys.reduce((a, b) => a + b) / ys.length;
  const rr = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) ** 2 / (xs.reduce((a, x) => a + (x - mx) ** 2, 0) * ys.reduce((a, y) => a + (y - my) ** 2, 0));
  assert.ok(Math.abs(soak(line(ys), 0).r2 - rr) < 1e-9, `${soak(line(ys), 0).r2} vs ${rr}`);
  assert.equal(soak(line([5, 5, 5, 5]), 0).r2, 0, 'a flat gauge has no fit to speak of');
});

test('a soak leaks only when the climb is both too fast and a real trend', () => {
  assert.equal(soak(line([0, 2, 4, 6]), soak(line([0, 2, 4, 6]), 0).perHour).leak, false, 'exactly the allowed rate is not a leak');
  assert.equal(soak(line([0, 2, 4, 6]), 1.99).leak, true);
  assert.equal(soak(line([0, 2, 4, 6]), 5).leak, false, 'a steady but slow climb is fine');
  // r2 is exactly 0.5 here: a fit that is not strictly better than a coin flip is noise
  const half = soak(line([0, 3, 1, 4]), -1);
  assert.equal(half.r2, 0.5);
  assert.equal(half.leak, false);
  // a big spike gives a fast slope with a poor fit
  const spike = soak(line([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 50]), 0.5);
  assert.ok(spike.perHour > 0.5 && spike.r2 < 0.5, JSON.stringify(spike));
  assert.equal(spike.leak, false);
});

test('DEFECT: a soak with no trend to measure throws instead of passing', () => {
  assert.throws(() => soak([], 1), /at least two samples/);
  assert.throws(() => soak([{ at: 0, value: 1 }], 1), /at least two samples/);
  assert.throws(() => soak([{ at: 5, value: 1 }, { at: 5, value: 100 }], 1), /different times/);
  assert.throws(() => soak(line([1, NaN, 3]), 1), /finite/);
  assert.throws(() => soak(line([1, 2, 3]), NaN), /maxPerHour/);
});
