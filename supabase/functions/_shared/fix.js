// Experiment "fix-m1-v1": does the dollar still rise before the European currency fixes and fall after them? The rule comes from
// Krohn, Mueller and Whelan (Bank of Canada working paper 2021-48), whose prices end in 2019. Fixed before any result was seen.
// Any change needs a new id. Research only: nothing here can trade.
import { DAY, londonOffset, newYorkOffset } from './time.js';

const [FROM, TO] = ['2020-01-01', '2024-01-01'];
const months = []; for (let y = 2020; y < 2024; y++) for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, '0')}`);
export const PLAN = {
  id: 'fix-m1-v1', pairs: ['EUR_USD', 'GBP_USD'], // the yen is left out because the paper already found it loses there
  explore: [FROM, TO], locked: ['2024-01-01', '2026-12-26'], months,
  // side: +1 buys the pair (sells the dollar), -1 sells the pair (buys the dollar)
  trades: { before: { side: -1, open: ['London', '07:00'], close: ['London', '13:15'] }, after: { side: 1, open: ['London', '16:00'], close: ['New York', '16:45'] } },
  waitMinutes: 5, slipBp: 0.1, // first real quote within five minutes, else no trade; slippage on every fill
  // One main test: both pairs and both trades together. Each day counts once. Parts are shown but cannot pass on their own.
  pass: { t: 2, yearsPositive: 3, minDays: 900 },
  otherwise: 'failed if the average after costs is zero or less, unclear if above zero without meeting every pass mark',
};
const clock = (day, [city, time]) => { const d = Date.parse(day + 'T00:00:00Z') / 60000, [h, m] = time.split(':').map(Number); return d + h * 60 + m - (city === 'London' ? londonOffset : newYorkOffset)(d + 720); };
export const weekdays = (month) => { const out = []; for (let d = new Date(month + '-01T00:00:00Z'); d.toISOString().startsWith(month); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10)); return out; };
export const moments = (day, plan = PLAN) => Object.values(plan.trades).flatMap((t) => [clock(day, t.open), clock(day, t.close)]);

// The bid and ask at the start of the first quoted minute at or after each of the four moments, or null. Eight requests at a time.
export async function quotes(oanda, precision, month, plan = PLAN) {
  const jobs = plan.pairs.flatMap((pair) => weekdays(month).flatMap((day) => moments(day, plan).map((m, i) => ({ pair, day, m, i })))), out = {};
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < jobs.length) {
      const { pair, day, m, i } = jobs[next++], [r] = (await oanda.candles(pair, precision[pair], m, m + plan.waitMinutes)).rows;
      ((out[pair] ??= {})[day] ??= [null, null, null, null])[i] = r ? [r[1], r[5], r[0] - m] : null;
    }
  }));
  return out;
}

const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
export function trades(data, plan = PLAN) {
  const out = [];
  for (const [pair, days] of Object.entries(data)) for (const [day, q] of Object.entries(days)) Object.entries(plan.trades).forEach(([name, { side }], k) => {
    const a = q[2 * k], b = q[2 * k + 1]; if (!a || !b) return;
    const entry = side > 0 ? a[1] : a[0], exit = side > 0 ? b[0] : b[1], start = (a[0] + a[1]) / 2;
    const gross = ((side * ((b[0] + b[1]) / 2 - start)) / start) * 1e4, net = ((side * (exit - entry)) / start) * 1e4 - 2 * plan.slipBp;
    out.push({ pair, day, name, gross, net, cost: gross - net });
  });
  return out;
}
function score(list, key) { // trades on one day are not independent, so each day is one observation
  const m = mean(list.map((x) => x[key])), days = {};
  for (const x of list) { const d = (days[x.day] ??= [0, 0]); d[0]++; d[1] += x[key]; }
  const d = Object.values(days), se = d.length > 1 ? Math.sqrt((d.reduce((a, [n, s]) => a + (s - m * n) ** 2, 0) * d.length) / (d.length - 1)) / list.length : 0;
  return { m, t: se > 0 ? m / se : 0, days: d.length };
}
function summary(list) {
  if (!list.length) return { trades: 0 };
  const g = score(list, 'gross'), n = score(list, 'net'), years = {}, before = {};
  for (const x of list) { (years[x.day.slice(0, 4)] ??= []).push(x.net); (before[x.day.slice(0, 4)] ??= []).push(x.gross); }
  const avg = (o) => Object.fromEntries(Object.entries(o).map(([y, x]) => [y, mean(x)]));
  return { trades: list.length, days: n.days, gross_bp: g.m, t_gross: g.t, cost_bp: mean(list.map((x) => x.cost)), net_bp: n.m, t: n.t, win_share: list.filter((x) => x.net > 0).length / list.length, years: avg(years), years_gross: avg(before) };
}
export function verdict(data, plan = PLAN) {
  const all = trades(data, plan), main = summary(all), need = plan.pass, parts = {};
  for (const pair of plan.pairs) for (const name of Object.keys(plan.trades)) parts[`${pair} ${name}`] = summary(all.filter((x) => x.pair === pair && x.name === name));
  const expected = plan.months.flatMap(weekdays).length * plan.pairs.length * 2;
  const checks = { days: main.days >= need.minDays, beats_luck: main.t >= need.t, years: Object.values(main.years ?? {}).filter((x) => x > 0).length >= need.yearsPositive };
  const passed = Object.values(checks).every(Boolean);
  return { outcome: passed ? 'passed' : main.net_bp > 0 ? 'unclear' : 'failed', passed, main, parts, skipped: expected - all.length, checks };
}
