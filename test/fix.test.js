import test from 'node:test';
import assert from 'node:assert/strict';
import { PLAN, moments, quotes, trades, verdict, weekdays } from '../supabase/functions/_shared/fix.js';

const utc = (day) => moments(day).map((m) => new Date(m * 60000).toISOString().slice(11, 16));
test('the four moments follow London and New York clocks, including the weeks their clocks disagree', () => {
  assert.deepEqual(utc('2021-01-12'), ['07:00', '13:15', '16:00', '21:45']);
  assert.deepEqual(utc('2021-07-13'), ['06:00', '12:15', '15:00', '20:45']);
  assert.deepEqual(utc('2021-03-16'), ['07:00', '13:15', '16:00', '20:45']); // New York has changed, London has not
});
test('only weekdays inside the plan are used, and nothing from 2024', () => {
  assert.equal(weekdays('2020-02').length, 20); assert.equal(PLAN.months.length, 48);
  assert.equal(PLAN.months.at(-1), '2023-12'); assert.ok(PLAN.months.flatMap(weekdays).every((d) => d >= '2020-01-01' && d < '2024-01-01'));
});
test('one day worked by hand: right side of the spread, right direction, slippage charged', () => {
  const day = { EUR_USD: { '2021-01-12': [[100000, 100010, 0], [99900, 99910, 0], [99900, 99910, 0], [100100, 100110, 0]] } };
  const [a, b] = trades(day), near = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, `${x} ${y}`);
  near(a.net, ((100000 - 99910) / 100005) * 1e4 - 0.2); near(b.net, ((100100 - 99910) / 99905) * 1e4 - 0.2);
  near(a.gross, (100 / 100005) * 1e4); near(a.cost, (10 / 100005) * 1e4 + 0.2);
  assert.equal(trades({ EUR_USD: { '2021-01-12': [[1, 2, 0], null, null, [1, 2, 0]] } }).length, 0);
});
test('quotes: the first real minute is used, and a gap longer than five minutes means no trade', async () => {
  const seen = [], oanda = { candles: async (p, d, from, to) => { seen.push(to - from); const gap = from % 1440 === 960 ? 9 : p === 'GBP_USD' ? 2 : 0; const m = from + gap; return { rows: m < to ? [[m, 10, 0, 0, 0, 12, 0, 0, 0, 1]] : [] }; } };
  const q = await quotes(oanda, { EUR_USD: 5, GBP_USD: 5 }, '2021-01');
  assert.deepEqual(q.EUR_USD['2021-01-12'], [[10, 12, 0], [10, 12, 0], null, [10, 12, 0]]); assert.equal(q.GBP_USD['2021-01-12'][0][2], 2);
  assert.equal(seen.length, 21 * 2 * 4); assert.ok(seen.every((x) => x === 5));
});
// Random days with an optional real pattern of `edge` bp per trade.
function world(edge, spread = 14, seed = 11) {
  let s = seed; const u = () => (s = (s * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  return Object.fromEntries(PLAN.pairs.map((p) => [p, Object.fromEntries(PLAN.months.flatMap(weekdays).map((d) => {
    const a = 110000, b = a * (1 + (-edge + 25 * g()) / 1e4), e = b * (1 + (edge + 25 * g()) / 1e4), q = (x) => [x - spread / 2, x + spread / 2, 0];
    return [d, [q(a), q(b), q(b), q(e)]];
  }))]));
}
test('random prices fail, a strong pattern passes, costs can remove it, and a faint one is unclear', () => {
  assert.equal(verdict(world(0)).outcome, 'failed'); const good = verdict(world(6)); assert.equal(good.outcome, 'passed');
  assert.equal(good.skipped, 0); assert.ok(Math.abs(good.main.cost_bp - (14 / 11 + 0.2)) < 0.02); assert.equal(good.main.days, 1043);
  assert.equal(verdict(world(6, 90)).outcome, 'failed');
  const v = verdict(world(2)); assert.equal(v.passed, v.outcome === 'passed'); if (v.main.net_bp > 0 && v.main.t < 2) assert.equal(v.outcome, 'unclear');
});
