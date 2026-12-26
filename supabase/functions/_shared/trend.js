// Experiment "trend-h1-v1": does a steady trend continue for a few hours, after real spreads?
// Fixed before any result was seen. Any change needs a new id. Research only: nothing here can trade.
import { DAY, newYorkOffset } from './time.js';

const M = ['AUD', 'CAD', 'CHF', 'EUR', 'GBP', 'JPY', 'NZD', 'USD'];
const ORDER = ['EUR', 'GBP', 'AUD', 'NZD', 'USD', 'CAD', 'CHF', 'JPY']; // market convention for which currency comes first
export const MAJORS = M.flatMap((a) => M.filter((b) => b !== a).map((b) => [a, b])).filter(([a, b]) => ORDER.indexOf(a) < ORDER.indexOf(b)).map((p) => p.join('_')).sort();

export const PLAN = {
  id: 'trend-h1-v1', pairs: MAJORS, lookbacks: [8, 24, 72], holds: [2, 4, 8], volatilityHours: 120, strength: 1,
  explore: ['2019-01-01', '2024-01-01'], locked: ['2024-01-01', '2026-12-26'],
  // 9 settings x follow/reverse = 18 tries, so one-sided 5% becomes 0.05/18, which is t >= 2.77.
  pass: { t: 2.77, yearsPositive: 4, pairsPositive: 15, doubleCost: true, minExamples: 1000 },
};
export const variants = PLAN.lookbacks.flatMap((lookback) => PLAN.holds.map((hold) => ({ lookback, hold })));

const tradingDay = (m) => Math.floor((m + newYorkOffset(m) + 7 * 60) / DAY); // days roll over at 17:00 New York
const nyHour = (m) => Math.floor((((m + newYorkOffset(m)) % DAY) + DAY) % DAY / 60);

// rows: hourly [minute, bidO..bidC, askO..askC, volume]. The signal uses closes up to hour i; entry is the opening quote
// of hour i+1 and exit the closing quote of the last held hour, all inside one trading day, so no overnight financing.
export function trendTest(rows, plan = PLAN) {
  const n = rows.length, t = rows.map((r) => r[0]), log = rows.map((r) => Math.log((r[4] + r[8]) / 2));
  const s1 = new Float64Array(n), s2 = new Float64Array(n); // running sums of hourly changes and their squares
  for (let i = 1; i < n; i++) { const d = log[i] - log[i - 1]; s1[i] = s1[i - 1] + d; s2[i] = s2[i - 1] + d * d; }
  const v = plan.volatilityHours, sd = new Float64Array(n);
  for (let i = v; i < n; i++) { const a = s1[i] - s1[i - v], b = s2[i] - s2[i - v]; sd[i] = Math.sqrt(Math.max(0, (b - (a * a) / v) / (v - 1))); }
  const day = t.map(tradingDay), hour = t.map(nyHour);
  return plan.lookbacks.flatMap((lookback) => plan.holds.map((hold) => {
    const weeks = new Map(), years = new Map(), all = [0, 0, 0];
    let free = 0;
    for (let i = Math.max(v, lookback); i + hold < n; i++) {
      const e = i + 1, x = i + hold;
      if (e < free || !sd[i]) continue;
      const strength = (log[i] - log[i - lookback]) / (sd[i] * Math.sqrt(lookback));
      if (Math.abs(strength) < plan.strength) continue;
      if (t[x] - t[i] !== hold * 60 || day[e] !== day[x] || hour[e] === 17) continue; // gap, overnight, or the costly reopening hour
      const r0 = rows[e], r1 = rows[x], m0 = (r0[1] + r0[5]) / 2, m1 = (r1[4] + r1[8]) / 2;
      const gross = (Math.sign(strength) * (m1 - m0) / m0) * 1e4, cost = ((r0[5] - r0[1] + r1[8] - r1[4]) / 2 / m0) * 1e4;
      free = x + 1;
      for (const [map, key] of [[weeks, Math.floor((day[e] + 4) / 7)], [years, new Date(t[e] * 60000).getUTCFullYear()]]) {
        const w = map.get(key) ?? [0, 0, 0]; w[0]++; w[1] += gross; w[2] += cost; map.set(key, w);
      }
      all[0]++; all[1] += gross; all[2] += cost;
    }
    const pack = (m) => Object.fromEntries([...m].map(([k, a]) => [k, a.map((z) => Math.round(z * 1e4) / 1e4)]));
    return { lookback, hold, total: all, weeks: pack(weeks), years: pack(years) };
  }));
}

// Pools the pairs week by week, because pairs share currencies and are not independent.
// following = gross - cost; reversing = -gross - cost; a coin toss at the same moments averages exactly -cost.
export function judge(byPair, plan = PLAN) {
  const names = Object.keys(byPair), out = [];
  plan.lookbacks.forEach((lookback, a) => plan.holds.forEach((hold, b) => {
    const cells = names.map((p) => byPair[p][a * plan.holds.length + b]);
    if (cells.some((c) => c.lookback !== lookback || c.hold !== hold)) throw new Error('Results do not match the plan');
    const pool = (key) => { const m = {}; for (const c of cells) for (const [k, w] of Object.entries(c[key])) { const z = (m[k] ??= [0, 0, 0]); w.forEach((q, i) => { z[i] += q; }); } return m; };
    const total = [0, 1, 2].map((i) => cells.reduce((s, c) => s + c.total[i], 0)), weeks = Object.values(pool('weeks')), years = pool('years');
    for (const side of ['follow', 'reverse']) {
      const k = side === 'follow' ? 1 : -1, net = (w) => k * w[1] - w[2], N = total[0];
      const mean = N ? net(total) / N : 0;
      // Standard error of the per-trade average, treating each week as one observation.
      const W = weeks.length, ss = weeks.reduce((s, w) => s + (net(w) - mean * w[0]) ** 2, 0);
      const se = N && W > 1 ? Math.sqrt((ss * W) / (W - 1)) / N : Infinity, tstat = se > 0 && Number.isFinite(se) ? mean / se : 0;
      const r = {
        lookback, hold, side, examples: N, gross_bp: N ? (k * total[1]) / N : null, cost_bp: N ? total[2] / N : null, net_bp: mean,
        net_2x_bp: N ? (k * total[1] - 2 * total[2]) / N : null, t: tstat, t_gross: se > 0 && Number.isFinite(se) ? (k * total[1]) / N / se : 0,
        years: Object.fromEntries(Object.entries(years).map(([y, w]) => [y, net(w) / w[0]])),
        pairs_positive: cells.filter((c) => c.total[0] && net(c.total) > 0).length, pairs: names.length,
      };
      const need = plan.pass, checks = {
        examples: N >= need.minExamples, beats_luck: tstat >= need.t, double_cost: r.net_2x_bp > 0,
        years: Object.values(r.years).filter((z) => z > 0).length >= need.yearsPositive, pairs: r.pairs_positive >= need.pairsPositive,
      };
      out.push({ ...r, checks, passed: Object.values(checks).every(Boolean) });
    }
  }));
  return out;
}
