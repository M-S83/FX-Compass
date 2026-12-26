import test from 'node:test';
import assert from 'node:assert/strict';
import { minuteOf } from '../supabase/functions/_shared/time.js';
import { PLAN, strengthJudge, strengthTest, weekly } from '../supabase/functions/_shared/strength.js';

const flat = Object.fromEntries(PLAN.currencies.map((c) => [c, [[0, 2]]]));
// Eight currencies with their own weekly value path; pairs are exact ratios. `drift` makes past strength persist.
function world(seed, weeks, { drift = 0, spread = 1e-4, set } = {}) {
  let s = seed; const u = () => (s = (s * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const v = Object.fromEntries(PLAN.currencies.map((c) => [c, [0]])), trend = {};
  for (let w = 1; w < weeks; w++) for (const c of PLAN.currencies) {
    if (w % 60 === 1) trend[c] = drift * g();
    v[c].push(set ? set(c, w) : v[c][w - 1] + trend[c] + 0.01 * g());
  }
  const t0 = minuteOf('2005-01-05T16:00:00Z'), w0 = weekly([[t0 - 1440, 1, 1, 1, 1, 1, 1, 1, 1, 1], [t0, 1, 1, 1, 1, 1, 1, 1, 1, 1]])[0][0];
  return Object.fromEntries(PLAN.pairs.map((p) => { const [a, b] = p.split('_');
    return [p, v[a].map((x, w) => { const m = 1e5 * Math.exp(x - v[b][w]); return [w0 + w, m, m * (1 - spread / 2), m * (1 + spread / 2), t0 + w * 10080]; })]; }));
}
const run = (w, plan = PLAN, rates = flat) => strengthJudge(strengthTest(w, rates, plan), plan);

test('random prices do not pass, lasting strength does, and a huge cost removes it', () => {
  assert.equal(run(world(7, 980)).filter((v) => v.passed).length, 0);
  assert.ok(run(world(7, 980, { drift: 0.004 })).some((v) => v.passed));
  assert.ok(!run(world(7, 980, { drift: 0.004, spread: 0.08 })).some((v) => v.passed));
});
const small = { ...PLAN, explore: ['2005-01-01', '2006-01-01'], settings: [{ lookback: 1, hold: 1, width: 1 }, { lookback: 1, hold: 4, width: 1 }] };
test('one trade worked by hand, including interest, spread and fee', () => {
  // AUD rises 1% a week, JPY falls 1% a week, everything else is still.
  const w = world(1, 3, { set: (c, i) => (c === 'AUD' ? 0.01 * i : c === 'JPY' ? -0.01 * i : 0) });
  const [r] = strengthTest(w, { ...flat, AUD: [[0, 5]], JPY: [[0, 1]] }, small);
  assert.deepEqual(r.picks, { 'AUD>JPY': 1 });
  const z = r.weeks[0][1], near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ${b}`);
  near(z[0], (Math.exp(0.02) - 1) * 1e4); near(z[1], 0.04 * (7 / 365) * 1e4);
  near(z[2], ((1 + Math.exp(0.02)) / 2) * 1e-4 * 1e4); near(z[3], 0.0112 * (7 / 365) * 1e4);
});
test('it sells a pair when the strong currency is quoted second', () => {
  const w = world(1, 3, { set: (c, i) => (c === 'JPY' ? 0.01 * i : c === 'AUD' ? -0.01 * i : 0) });
  const [r] = strengthTest(w, flat, small);
  assert.deepEqual(r.picks, { 'JPY>AUD': 1 }); assert.ok(r.weeks[0][1][0] > 0);
});
test('four-week holds: full size only once four overlapping parts are open, and each trade pays one spread', () => {
  const w = world(3, 12), [, r] = strengthTest(w, flat, small);
  assert.equal(r.trades, 12 - 1 - 4); // weeks 1..7
  const paid = r.weeks.reduce((a, [, z]) => a + z[2], 0);
  assert.ok(Math.abs(paid - (r.trades / 4) * 1) < 0.05);
});
test('later prices cannot change earlier decisions or results', () => {
  const a = world(5, 400), b = Object.fromEntries(Object.entries(a).map(([p, r]) => [p, r.map((x, i) => (i < 300 ? x : [x[0], x[1] * 2, x[2] * 2, x[3] * 2, x[4]]))]));
  const cut = a.AUD_CAD[290][0], early = (x) => strengthTest(x, flat).map((v) => v.weeks.filter(([w]) => w < cut));
  assert.deepEqual(early(a), early(b));
});
test('a missing week is skipped, not filled in', () => {
  const a = world(5, 300); a.EUR_USD.splice(100, 1);
  const r = strengthTest(a, flat); assert.ok(r[0].skipped > 0); assert.ok(run(a).every((v) => Number.isFinite(v.t)));
});
test('weekly prices: signal comes from the candle before the entry quote', () => {
  const t = minuteOf('2010-06-06T15:00:00Z'), rows = [0, 1, 2, 3, 4, 5].map((d) => [t + d * 1440, 100 + d, 0, 0, 110 + d, 200 + d, 0, 0, 210 + d, 1]);
  assert.deepEqual(weekly(rows).map((r) => r.slice(1)), [[162, 103, 203, t + 3 * 1440]]);
});
