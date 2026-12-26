// Experiment "strength-w1-v1": do the strongest major currencies keep beating the weakest over the next one to four weeks?
// Fixed before any result was seen. Any change needs a new id. Research only: nothing here can trade.
import { DAY } from './time.js';

export const PLAN = {
  id: 'strength-w1-v1',
  currencies: ['AUD', 'CAD', 'CHF', 'EUR', 'GBP', 'JPY', 'NZD', 'USD'],
  pairs: ['AUD_CAD', 'AUD_CHF', 'AUD_JPY', 'AUD_NZD', 'AUD_USD', 'CAD_CHF', 'CAD_JPY', 'CHF_JPY', 'EUR_AUD', 'EUR_CAD', 'EUR_CHF', 'EUR_GBP', 'EUR_JPY', 'EUR_NZD',
    'EUR_USD', 'GBP_AUD', 'GBP_CAD', 'GBP_CHF', 'GBP_JPY', 'GBP_NZD', 'GBP_USD', 'NZD_CAD', 'NZD_CHF', 'NZD_JPY', 'NZD_USD', 'USD_CAD', 'USD_CHF', 'USD_JPY'],
  settings: [4, 13, 26, 52].flatMap((lookback) => [1, 4].flatMap((hold) => [1, 2].map((width) => ({ lookback, hold, width })))),
  sides: ['follow'],
  brokerFeePercentPerYear: 1.12, // the highest of today's fees on these pairs, applied to every year
  explore: ['2006-01-01', '2024-01-01'], locked: ['2024-01-01', '2026-12-26'],
  // 16 tries here plus 30 earlier = 46, so one-sided 5% becomes 0.05/46, which is t >= 3.07.
  pass: { t: 3.07, yearsPositive: 12, bothHalvesPositive: true, doubleCost: true },
};
const weekOf = (m) => Math.floor((Math.floor(m / DAY) + 4) / 7); // weeks start on Sunday

// One price per week: the first daily candle that starts on Wednesday, Thursday or Friday (11:00 New York). The signal uses
// the close of the candle before it; the trade uses this candle's opening quote. Returns [week, signalMid, bid, ask, minute].
export function weekly(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const [m, bid, , , , ask] = rows[i], day = (Math.floor(m / DAY) + 4) % 7, w = weekOf(m), p = rows[i - 1];
    if (day < 3 || day > 5 || out.at(-1)?.[0] === w || m - p[0] > 4 * DAY) continue;
    out.push([w, (p[4] + p[8]) / 2, bid, ask, m]);
  }
  return out;
}

// rates: { USD: [[minute, percent], ...ascending] }
export function strengthTest(byPair, rates, plan = PLAN) {
  const maps = Object.fromEntries(plan.pairs.map((p) => [p, new Map(byPair[p].map((r) => [r[0], r]))]));
  const all = [...maps[plan.pairs[0]].keys()].sort((a, b) => a - b), lo = all[0], hi = all.at(-1);
  const ok = (w) => plan.pairs.every((p) => maps[p].has(w));
  const usable = new Set(); for (let w = lo; w <= hi; w++) if (ok(w)) usable.add(w);
  const from = Date.parse(plan.explore[0]) / 60000, to = Date.parse(plan.explore[1]) / 60000;
  const at = (p, w) => maps[p].get(w), mid = (r) => (r[2] + r[3]) / 2;
  const rate = (c, m) => { let v = null; for (const [t, x] of rates[c]) { if (t > m) break; v = x; } if (v === null) throw new Error(`No interest rate for ${c}`); return v; };
  const rank = (w, back) => {
    const s = Object.fromEntries(plan.currencies.map((c) => [c, 0]));
    for (const p of plan.pairs) { const [a, b] = p.split('_'), d = Math.log(at(p, w)[1] / at(p, w - back)[1]); s[a] += d; s[b] -= d; }
    return [...plan.currencies].sort((a, b) => s[b] - s[a] || (a < b ? -1 : 1));
  };
  return plan.settings.map(({ lookback, hold, width }) => {
    const weeks = new Map(), picks = {}; let trades = 0, skipped = 0;
    const add = (w, part) => { const z = weeks.get(w) ?? [0, 0, 0, 0]; part.forEach((x, i) => { z[i] += (x / width / hold) * 1e4; }); weeks.set(w, z); };
    for (let w = lo + lookback; w + hold <= hi; w++) {
      if (!usable.has(w) || !usable.has(w - lookback) || !usable.has(w + hold)) { if (usable.has(w)) skipped++; continue; }
      const start = at(plan.pairs[0], w)[4], end = at(plan.pairs[0], w + hold)[4];
      if (start < from || end >= to) continue;
      const order = rank(w, lookback);
      for (let k = 0; k < width; k++) {
        const strong = order[k], weak = order[7 - k], p = maps[`${strong}_${weak}`] ? `${strong}_${weak}` : `${weak}_${strong}`, dir = p.startsWith(strong) ? 1 : -1;
        trades++; picks[`${strong}>${weak}`] = (picks[`${strong}>${weak}`] ?? 0) + 1;
        // Valued every week at mid prices; half the spread is charged on the way in and half on the way out. The trade is
        // sized equally in money terms at entry, and all figures are a share of that size.
        const m0 = mid(at(p, w));
        let last = w;
        for (let v = w + 1; v <= w + hold; v++) {
          if (!usable.has(v)) continue; // the next usable week carries the move
          const a = at(p, last), b = at(p, v), years = (b[4] - a[4]) / DAY / 365;
          const half = (last === w ? (a[3] - a[2]) / 2 : 0) + (v === w + hold ? (b[3] - b[2]) / 2 : 0);
          add(v, [(dir * (mid(b) - mid(a))) / m0, ((rate(strong, a[4]) - rate(weak, a[4])) / 100) * years, half / m0, (plan.brokerFeePercentPerYear / 100) * years]);
          last = v;
        }
      }
    }
    // Weekly results of the whole book (a quarter of it renewed each week when holding four weeks).
    const list = [...weeks].sort((a, b) => a[0] - b[0]);
    return { lookback, hold, width, trades, skipped, picks, weeks: list };
  });
}

const score = (x) => { const n = x.length, m = x.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(x.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1)); return { mean: m, sd, t: (m / sd) * Math.sqrt(n) }; };
export function strengthJudge(results, plan = PLAN) {
  const need = plan.pass, year = (w) => new Date((w * 7 - 4 + 3) * 86400000).getUTCFullYear(), perYear = (bp) => (bp * 52.18) / 100;
  return results.map(({ lookback, hold, width, trades, skipped, weeks }) => {
    const net = (z, c = 1) => z[0] + z[1] - c * (z[2] + z[3]), all = weeks.map(([, z]) => net(z)), s = score(all);
    const avg = (i) => perYear(weeks.reduce((a, [, z]) => a + z[i], 0) / weeks.length), years = {};
    for (const [w, z] of weeks) (years[year(w)] ??= []).push(net(z));
    const sums = Object.fromEntries(Object.entries(years).map(([y, x]) => [y, x.reduce((a, b) => a + b, 0) / 100]));
    const split = Object.keys(sums).map(Number).sort()[Math.floor(Object.keys(sums).length / 2)];
    const halves = [weeks.filter(([w]) => year(w) < split), weeks.filter(([w]) => year(w) >= split)].map((h) => perYear(h.reduce((a, [, z]) => a + net(z), 0) / h.length));
    const double = perYear(weeks.reduce((a, [, z]) => a + net(z, 2), 0) / weeks.length);
    let peak = 0, sum = 0, worst = 0; for (const x of all) { sum += x; peak = Math.max(peak, sum); worst = Math.max(worst, peak - sum); }
    const positive = Object.values(sums).filter((z) => z > 0).length;
    const checks = { beats_luck: s.t >= need.t, double_cost: double > 0, years: positive >= need.yearsPositive, halves: halves.every((h) => h > 0) };
    // Percent of trade size per year, without leverage.
    return { lookback, hold, width, side: 'follow', trades, skipped, weeks: weeks.length, price_pct: avg(0), interest_pct: avg(1), spread_pct: avg(2), fee_pct: avg(3),
      net_pct: perYear(s.mean), net_2x_pct: double, t: s.t, t_price: score(weeks.map(([, z]) => z[0])).t, swing_pct: (s.sd * Math.sqrt(52.18)) / 100, worst_drop_pct: worst / 100, halves, years: sums, years_positive: positive, checks, passed: Object.values(checks).every(Boolean) };
  });
}
