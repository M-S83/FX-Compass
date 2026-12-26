import test from 'node:test';
import assert from 'node:assert/strict';
import { isMarketOpen, minuteOf } from '../supabase/functions/_shared/time.js';
import { MAJORS, PLAN, judge, trendTest } from '../supabase/functions/_shared/trend.js';

const START = minuteOf('2019-01-06T23:00:00Z');
function market(seed, hours, { drift = 0, spread = 10 } = {}) {
  let s = seed; const u = () => (s = (s * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const rows = []; let p = 1e6, last = 0;
  for (let m = START; rows.length < hours; m += 60) {
    if (!isMarketOpen(m + 10)) continue;
    const o = p; last = drift * last + 1000 * g(); p = Math.round(p + last);
    const c = p; rows.push([m, o, Math.max(o, c), Math.min(o, c), c, o + spread, Math.max(o, c) + spread, Math.min(o, c) + spread, c + spread, 1]);
  }
  return rows;
}
const pool = (opt, hours = 12000) => Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`P${i}`, trendTest(market(11 + i * 97, hours, opt))]));
const loose = { ...PLAN, pass: { ...PLAN.pass, yearsPositive: 2, pairsPositive: 5 } };

test('the 28 majors use the usual names', () => {
  assert.equal(MAJORS.length, 28); assert.equal(new Set(MAJORS).size, 28);
  for (const p of ['EUR_USD', 'GBP_NZD', 'USD_JPY', 'CHF_JPY', 'NZD_CAD', 'AUD_NZD', 'EUR_GBP']) assert.ok(MAJORS.includes(p), p);
});
test('random prices do not pass, and simply lose the spread', () => {
  const v = judge(pool({}), loose);
  assert.equal(v.length, 18); assert.equal(v.filter((x) => x.passed).length, 0);
  for (const x of v) assert.ok(Math.abs(x.cost_bp - 0.1) < 0.02);
  for (let i = 0; i < 18; i += 2) assert.ok(Math.abs((v[i].net_bp + v[i + 1].net_bp) / 2 + v[i].cost_bp) < 1e-9); // coin toss = -cost
});
test('a real, planted trend is found, and only in the right direction', () => {
  const v = judge(pool({ drift: 0.35 }), loose);
  assert.ok(v.some((x) => x.side === 'follow' && x.passed)); assert.ok(!v.some((x) => x.side === 'reverse' && x.passed));
});
test('a wide spread turns the same trend into a loss', () => {
  assert.ok(!judge(pool({ drift: 0.35, spread: 20000 }), loose).some((x) => x.passed));
});
test('one example worked by hand', () => {
  const plan = { ...PLAN, volatilityHours: 4, lookbacks: [2], holds: [2] };
  const T = minuteOf('2019-01-08T10:00:00Z'), mk = (i, bo, bc) => [T + i * 60, bo, 0, 0, bc, bo + 10, 0, 0, bc + 20, 1];
  const rows = [mk(0, 0, 1e6), mk(1, 0, 1001000), mk(2, 0, 1e6), mk(3, 0, 1002000), mk(4, 0, 1010000), mk(5, 1010100, 0), mk(6, 0, 1012000), mk(7, 1, 1)];
  const [r] = trendTest(rows.slice(0, 7), plan), m0 = 1010105;
  assert.equal(r.total[0], 1);
  assert.ok(Math.abs(r.total[1] - ((1012010 - m0) / m0) * 1e4) < 1e-9);
  assert.ok(Math.abs(r.total[2] - (15 / m0) * 1e4) < 1e-9);
  const net = r.total[1] - r.total[2]; // buy at 1010110, sell at 1012000
  assert.ok(Math.abs(net - ((1012000 - 1010110) / m0) * 1e4) < 1e-9);
});
test('no trade crosses 17:00 New York, a gap, or uses the reopening hour', () => {
  const T = minuteOf('2019-01-08T10:00:00Z'), plan = { ...PLAN, volatilityHours: 4, lookbacks: [2], holds: [2] };
  const base = [1e6, 1001000, 1e6, 1002000, 1010000, 1010100, 1012000];
  const at = (last, gap = 0) => trendTest(base.map((c, i) => [T + (i + last - 14 + (i > 5 ? gap : 0)) * 60, c, c, c, c, c + 10, c + 10, c + 10, c + 10, 1]), plan)[0].total[0];
  assert.equal(at(14), 1); assert.equal(at(14, 1), 0);
  assert.equal(at(14 + 5), 1);  // last held hour 16:00-17:00 New York is allowed
  assert.equal(at(14 + 6), 0);  // would run past 17:00
  assert.equal(at(14 + 7), 0);  // would enter at 17:00
});
test('later prices cannot change earlier decisions', () => {
  const a = market(5, 3000), b = a.map((r, i) => (i < 2000 ? r : [r[0], ...r.slice(1, 9).map((p) => p * 2), 1]));
  const cut = Math.floor((a[1900][0] / 1440 + 4) / 7) - 1, early = (rows) => trendTest(rows).map((v) => Object.entries(v.weeks).filter(([w]) => Number(w) < cut));
  assert.deepEqual(early(a), early(b));
});
