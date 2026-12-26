import test from 'node:test';
import assert from 'node:assert/strict';
import { minuteOf } from '../supabase/functions/_shared/time.js';
import { PLAN, decide, expect, follow, inHours, learn, look, price, replay, series, simulate } from '../supabase/functions/_shared/rules.js';
import { CHECK, verdict } from '../supabase/functions/_shared/check.js';

const M = minuteOf, near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} is not ${b}`);
const bar = (m, o, h, l, c, sp = 10) => [m, o, h, l, c, o + sp, h + sp, l + sp, c + sp, 1];
const NOON = M('2023-03-07T12:00:00Z');
// Quiet noise around 100000, then one chosen last price.
function calm(end, { big = 40, small = 5, last = 100000, n = 300 } = {}) {
  const rows = []; for (let i = 0; i < n; i++) { const a = i < n - 61 ? big : small, c = i === n - 1 ? last : 100000 + (i % 2 ? a : -a), o = i ? rows[i - 1][4] : c; rows.push(bar(end - n + 1 + i, o, Math.max(o, c), Math.min(o, c), c)); } return rows;
}
const only = (rows, p = 'EUR_GBP') => ({ [p]: series(rows) });

test('breakout: fires after a quiet hour, in the right direction, and not after a busy one', () => {
  const rules = (o) => look(only(calm(NOON, o)), 'EUR_GBP', NOON).found.map((f) => [f.rule, f.side]);
  assert.deepEqual(rules({ last: 100100 }), [['breakout', 1]]); assert.deepEqual(rules({ last: 99900 }), [['breakout', -1]]);
  assert.deepEqual(rules({ last: 100000 }), []); assert.deepEqual(rules({ last: 100100, small: 40 }), []);
});
test('market opens: only the first move outside the opening range counts', () => {
  const day = (extra) => { const e = M('2023-03-07T08:00:00Z'), rows = []; for (let m = e - 300; m <= e + 40; m++) { const c = (extra[m - e] ?? 0) + 100000 + (m % 2 ? 20 : -20); rows.push(bar(m, c, c, c, c)); } return look(only(rows), 'EUR_GBP', e + 40).found.filter((f) => f.rule === 'open').map((f) => f.side); };
  assert.deepEqual(day({ 40: 60 }), [1]); assert.deepEqual(day({ 40: -60 }), [-1]); assert.deepEqual(day({ 40: 60, 25: 60 }), []); assert.deepEqual(day({}), []);
});
test('lagging pair: follows the leader, and the link between EUR/USD and USD/CHF is reversed', () => {
  const still = calm(NOON, { small: 40 }), moved = calm(NOON, { small: 40, last: 101500 });
  const f = (a, b, p) => look({ [a]: series(moved), [b]: series(still) }, p, NOON).found.filter((x) => x.rule === 'laggard').map((x) => x.side);
  assert.deepEqual(f('AUD_USD', 'NZD_USD', 'NZD_USD'), [1]); assert.deepEqual(f('EUR_USD', 'USD_CHF', 'USD_CHF'), [-1]); assert.deepEqual(f('AUD_USD', 'NZD_USD', 'AUD_USD'), []);
});
test('it stays out at night, at weekends and when prices are missing', () => {
  assert.ok(!inHours(M('2023-03-07T06:59:00Z')) && inHours(M('2023-03-07T07:00:00Z')) && inHours(M('2023-03-07T19:59:00Z')) && !inHours(M('2023-03-07T20:00:00Z')));
  assert.ok(inHours(M('2023-07-04T06:00:00Z')) && !inHours(M('2023-07-04T19:00:00Z')) && !inHours(M('2023-03-05T23:00:00Z')));
  const gappy = calm(NOON, { last: 100100 }).filter((r, i) => i % 3 || i === 299);
  assert.equal(look(only(gappy), 'EUR_GBP', NOON).state, 'not enough recent prices');
});
const setup = { rule: 'breakout', pair: 'EUR_GBP', minute: NOON, why: 'x', move: 0.001 };
test('results worked by hand: target, stop, jump past the stop, time limit, both in one bar', () => {
  const s = price({ ...setup, side: 1 }, { minute: NOON + 1, bid: 100000, ask: 100010 });
  near(s.stop, 100010 * 0.999); near(s.target, 100010 * 1.0015); assert.equal(s.eligible, true); assert.equal(s.close_by, NOON + 121);
  const run = (...b) => follow(s, b), at = NOON + 2;
  near(run(bar(at, 100000, 100200, 99990, 100150)).result_bp, 15 - 0.2);
  near(run(bar(at, 100000, 100010, 99900, 99905)).result_bp, -10 - 0.2);
  near(run(bar(at, 99800, 99810, 99700, 99800)).result_bp, ((99800 - 100010) / 100010) * 1e4 - 0.2);
  assert.equal(run(bar(at, 100000, 100200, 99900, 100000)).reason, 'stop');
  const t = run(bar(at, 100000, 100020, 99980, 100000), bar(NOON + 121, 100005, 100300, 99000, 100000)); assert.equal(t.reason, 'time'); near(t.result_bp, (-5 / 100010) * 1e4 - 0.2);
  near(t.cost_bp, (s.spread_bp + 10 / 100005 * 1e4) / 2 + 0.2, 1e-3); assert.equal(run(bar(at, 100000, 100020, 99980, 100000)), null);
  const d = price({ ...setup, side: -1 }, { minute: NOON + 1, bid: 100000, ask: 100010 });
  near(follow(d, [bar(at, 100000, 100000, 99800, 99900)]).result_bp, 15 - 0.2); near(follow(d, [bar(at, 100000, 100150, 100000, 100000)]).result_bp, -10 - 0.2);
});
test('wide spreads are refused and every trade closes before the New York close', () => {
  assert.equal(price({ ...setup, side: 1 }, { minute: NOON, bid: 100000, ask: 100030 }).eligible, false);
  assert.equal(price({ ...setup, side: 1 }, { minute: M('2023-03-07T19:59:00Z'), bid: 1e5, ask: 100010 }).close_by, M('2023-03-07T21:45:00Z'));
});
const acct = (o) => ({ equity: 500, peak: 500, dayPnl: 0, open: [], ...o }), sig = price({ ...setup, side: 1 }, { minute: NOON + 1, bid: 100000, ask: 100010 });
test('size and risk limits', () => {
  const d = (o, s = sig) => decide('steady', acct(o), s, {});
  assert.equal(d().notional, 2000); // four times the balance caps it: risking £2.50 over 10 bp would be £2,500
  assert.ok(d({}, { ...sig, move_bp: 20 }).notional * 0.002 <= 2.5);
  const o = (pair, notional = 1000) => ({ pair, notional });
  for (const [x, why] of [[{ dayPnl: -10.3 }, /Daily loss/], [{ equity: 400 }, /Paused/], [{ open: [o('AUD_NZD'), o('AUD_CAD'), o('USD_JPY')] }, /holding 3/], [{ open: [o('EUR_GBP')] }, /this pair/], [{ open: [o('EUR_USD'), o('EUR_JPY')] }, /one currency/], [{ open: [o('AUD_NZD', 4950)] }, /No room/]]) { const r = d(x); assert.equal(r.taken, false); assert.match(r.reason, why); assert.equal(r.notional, 0); }
});
test('learning: avoids what keeps losing, keeps what works, and can tell pairs apart; the comparison account does not learn', () => {
  const st = {}, give = (n, r, pair = 'EUR_GBP') => { for (let i = 0; i < n; i++) learn(st, { ...sig, pair }, r); };
  give(29, -5); assert.equal(decide('learning', acct(), sig, st).taken, true);
  give(1, -5); const no = decide('learning', acct(), sig, st); assert.equal(no.taken, false); assert.match(no.reason, /-\d/); assert.equal(decide('steady', acct(), sig, st).taken, true);
  give(400, 5, 'USD_JPY'); assert.ok(expect(st, { ...sig, pair: 'USD_JPY' }).bp > 0); assert.ok(expect(st, sig).bp < expect(st, { ...sig, pair: 'USD_JPY' }).bp);
});
test('learning only uses results that had already finished', () => {
  const mk = (i, opened, closed, r) => ({ ...sig, opened, closed, result_bp: r, pair: PLAN.pairs[i % 28] });
  const late = Array.from({ length: 60 }, (_, i) => mk(i, NOON, NOON + 5000, -9)), x = mk(3, NOON + 4000, NOON + 4100, 9);
  assert.equal(simulate([...late, x]).books.learning.trades, simulate([...late, x]).books.steady.trades);
  assert.equal(simulate([{ ...sig, closed: NOON + 9, result_bp: 10 }]).books.steady.equity, 502);
});
// 28 consistent pairs from eight currency values.
function world(seed, days, trend = 0) {
  let s = seed; const u = () => (s = (s * 48271) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const out = []; const cur = [...new Set(PLAN.pairs.flatMap((p) => p.split('_')))], v = Object.fromEntries(cur.map((c) => [c, 0])), push = Object.fromEntries(cur.map((c) => [c, 0]));
  for (const day of days) { const t0 = M(day + 'T00:00:00Z'), rows = Object.fromEntries(PLAN.pairs.map((p) => [p, []]));
    const prev = {}; for (let m = t0 + 120; m < t0 + 1320; m++) { for (const c of cur) { push[c] = push[c] * 0.97 + trend * g(); v[c] += 1e-4 * g() * (m % 240 < 120 ? 0.4 : 1.4) + push[c]; }
      for (const p of PLAN.pairs) { const [a, b] = p.split('_'), c = Math.round(1e6 * Math.exp(v[a] - v[b])), o = prev[p] ?? c; rows[p].push([m, o, Math.max(o, c), Math.min(o, c), c, o + 60, Math.max(o, c) + 60, Math.min(o, c) + 60, c + 60, 1]); prev[p] = c; } }
    out.push(...replay(rows, t0, t0 + 1440).map((x) => ({ ...x, day }))); }
  return out;
}
test('random prices do not pass; a planted trend does', () => {
  const plan = { ...CHECK, pass: { ...CHECK.pass, minExamples: 50, quartersPositive: 1 } }, days = CHECK.days.slice(0, 30);
  const a = verdict(world(11, days), plan); assert.equal(a.rules.filter((r) => r.passed).length, 0); assert.ok(a.rules.every((r) => r.examples > 50 && r.net_bp < 0 && Math.abs(r.gross_bp) < 1.5), JSON.stringify(a.rules.map((r) => [r.rule, r.examples, r.gross_bp])));
  assert.ok(verdict(world(11, days, 4e-5), plan).rules.some((r) => r.passed));
});
test('later prices cannot change an earlier decision', () => {
  const rows = calm(NOON, { last: 100100 }), more = [...rows, ...Array.from({ length: 60 }, (_, i) => bar(NOON + 1 + i, 2e5, 2e5, 2e5, 2e5))];
  assert.deepEqual(look(only(rows), 'EUR_GBP', NOON), look(only(more), 'EUR_GBP', NOON));
});
