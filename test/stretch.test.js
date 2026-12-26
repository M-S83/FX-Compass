import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarketOpen, minuteOf } from '../supabase/functions/_shared/time.js';
import * as trend from '../supabase/functions/_shared/trend.js';
import { PLAN, stretchTest } from '../supabase/functions/_shared/stretch.js';
import { judge } from '../supabase/functions/_shared/judge.js';

const START = minuteOf('2018-12-10T00:00:00Z');
function market(seed, hours, { back = 0, spread = 10 } = {}) { // back: share of each large hourly move undone in the next hour
  let s = seed; const u = () => (s = (s * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const rows = []; let p = 1e6, last = 0;
  for (let m = START; rows.length < hours; m += 60) {
    if (!isMarketOpen(m + 10)) continue;
    const o = p; last = (Math.abs(last) > 1500 ? -back * last : 0) + 1000 * g(); p = Math.round(p + last);
    rows.push([m, o, 0, 0, p, o + spread, 0, 0, p + spread, 1]);
  }
  return rows;
}
const pool = (opt) => Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i}`, stretchTest(market(11 + i * 97, 15000, opt))]));
const loose = { ...PLAN, pass: { ...PLAN.pass, yearsPositive: 2, pairsPositive: 5, minExamples: 200 } };

test('the plan covers the same 28 pairs and 12 settings', () => { assert.deepEqual(PLAN.pairs, trend.PLAN.pairs); assert.equal(PLAN.settings.length, 12); });
test('random prices do not pass', () => assert.equal(judge(pool({}), loose).filter((v) => v.passed).length, 0));
test('a planted reversal is found, and a wide spread removes it', () => {
  assert.ok(judge(pool({ back: 0.6 }), loose).some((v) => v.passed));
  assert.ok(!judge(pool({ back: 0.6, spread: 20000 }), loose).some((v) => v.passed));
});
test('the new judge agrees with round one', () => {
  const data = Object.fromEntries([3, 5, 7].map((s) => [`P${s}`, trend.trendTest(market(s, 6000))]));
  const old = trend.judge(data), now = judge(data, { ...trend.PLAN, settings: trend.variants, sides: ['follow', 'reverse'] });
  old.forEach((o, i) => { for (const k of ['examples', 'net_bp', 't', 'cost_bp', 'net_2x_bp', 'pairs_positive', 'passed']) assert.ok(o[k] === now[i][k] || Math.abs(o[k] - now[i][k]) < 1e-6, k); });
});
const plan = { ...PLAN, volatilityHours: 4, settings: [{ lookback: 1, strength: 2, hold: 2 }] };
// Quiet hours, one jump, then a partial return. `hour` is the UTC hour at which the trade would open (winter, so London time).
const story = (hour, gap = 0, day = '2019-01-08') => { const T = minuteOf(`${day}T00:00:00Z`) + (hour - 6) * 60;
  return [1e6, 1001000, 1e6, 1001000, 1e6, 1010000, 1009000, 1006000, 1006000].map((c, i, a) => { const o = i ? a[i - 1] : c; return [T + (i + (i > 6 ? gap : 0)) * 60, o, 0, 0, c, o + 10, 0, 0, c + 20, 1]; }); };
test('one example worked by hand', () => {
  const [r] = stretchTest(story(10), plan), m0 = 1010005;
  assert.equal(r.total[0], 1);
  // Reversing: sell at the opening bid 1010000, buy back at the closing ask 1006020.
  assert.ok(Math.abs(-r.total[1] - r.total[2] - ((1010000 - 1006020) / m0) * 1e4) < 1e-9);
});
test('only busy hours, no gaps, and no warm-up trades', () => {
  const n = (...a) => stretchTest(story(...a), plan)[0].total[0];
  assert.equal(n(7), 0); assert.equal(n(8), 1);     // opens at 08:00 London
  assert.equal(n(19), 1); assert.equal(n(20), 0);   // 19:00-21:00 London ends at 16:00 New York
  assert.equal(n(10, 1), 0);
  assert.equal(n(10, 0, '2018-12-18'), 0);
});
test('later prices cannot change earlier decisions', () => {
  const a = market(5, 4000), b = a.map((r, i) => (i < 3000 ? r : r.map((p, k) => (k && k < 9 ? p * 2 : p))));
  const cut = Math.floor((a[2900][0] / 1440 + 4) / 7) - 1, early = (rows) => stretchTest(rows).map((v) => Object.entries(v.weeks).filter(([w]) => Number(w) < cut));
  assert.deepEqual(early(a), early(b));
});
