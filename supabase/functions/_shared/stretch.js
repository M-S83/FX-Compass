// Experiment "stretch-h1-v1": after an unusually large, fast move, does the price partly come back?
// Fixed before any result was seen. Any change needs a new id. Research only: nothing here can trade.
import { DAY, londonOffset, newYorkOffset } from './time.js';

export const PLAN = {
  id: 'stretch-h1-v1',
  pairs: ['AUD_CAD', 'AUD_CHF', 'AUD_JPY', 'AUD_NZD', 'AUD_USD', 'CAD_CHF', 'CAD_JPY', 'CHF_JPY', 'EUR_AUD', 'EUR_CAD', 'EUR_CHF', 'EUR_GBP', 'EUR_JPY', 'EUR_NZD',
    'EUR_USD', 'GBP_AUD', 'GBP_CAD', 'GBP_CHF', 'GBP_JPY', 'GBP_NZD', 'GBP_USD', 'NZD_CAD', 'NZD_CHF', 'NZD_JPY', 'NZD_USD', 'USD_CAD', 'USD_CHF', 'USD_JPY'],
  settings: [1, 4, 8].flatMap((lookback) => [2, 3].flatMap((strength) => [2, 4].map((hold) => ({ lookback, strength, hold })))),
  sides: ['reverse'], volatilityHours: 120, opensLondon: 8, closesNewYork: 16,
  explore: ['2019-01-01', '2024-01-01'], locked: ['2024-01-01', '2026-12-26'],
  // 12 tries here plus 18 in round one = 30, so one-sided 5% becomes 0.05/30, which is t >= 2.94.
  pass: { t: 2.94, yearsPositive: 4, pairsPositive: 15, doubleCost: true, minExamples: 1000 },
};
const clock = (m, offset) => (((m + offset) % DAY) + DAY) % DAY; // minutes since local midnight

// rows: hourly [minute, bidO..bidC, askO..askC, volume]. The move ends at the close of hour i and is compared with the
// hourly volatility of the 120 hours before it began. Enter at the opening quote of hour i+1, leave at the closing quote
// of the last held hour. Totals are kept for following; reversing is its mirror image.
export function stretchTest(rows, plan = PLAN) {
  const first = Date.parse(plan.explore[0]) / 60000, n = rows.length, v = plan.volatilityHours;
  const t = rows.map((r) => r[0]), log = rows.map((r) => Math.log((r[4] + r[8]) / 2));
  const s1 = new Float64Array(n), s2 = new Float64Array(n);
  for (let i = 1; i < n; i++) { const d = log[i] - log[i - 1]; s1[i] = s1[i - 1] + d; s2[i] = s2[i - 1] + d * d; }
  const sd = (i) => { const a = s1[i] - s1[i - v], b = s2[i] - s2[i - v]; return Math.sqrt(Math.max(0, (b - (a * a) / v) / (v - 1))); };
  return plan.settings.map(({ lookback, strength, hold }) => {
    const weeks = {}, years = {}, total = [0, 0, 0];
    let free = 0;
    for (let i = v + lookback; i + hold < n; i++) {
      const e = i + 1, x = i + hold;
      if (e < free || t[e] < first || t[x] - t[i - lookback] !== (hold + lookback) * 60) continue; // busy, warm-up, or a gap
      const opens = clock(t[e], londonOffset(t[e])), closes = clock(t[x], newYorkOffset(t[x])) + 60;
      if (opens < plan.opensLondon * 60 || closes > plan.closesNewYork * 60 || closes <= hold * 60) continue;
      const s = sd(i - lookback), move = log[i] - log[i - lookback];
      if (!s || Math.abs(move) < strength * s * Math.sqrt(lookback)) continue;
      const r0 = rows[e], r1 = rows[x], m0 = (r0[1] + r0[5]) / 2, m1 = (r1[4] + r1[8]) / 2;
      const gross = (Math.sign(move) * (m1 - m0) / m0) * 1e4, cost = ((r0[5] - r0[1] + r1[8] - r1[4]) / 2 / m0) * 1e4;
      free = x + 1;
      const week = Math.floor((Math.floor(t[e] / DAY) + 4) / 7), year = new Date(t[e] * 60000).getUTCFullYear();
      for (const w of [(weeks[week] ??= [0, 0, 0]), (years[year] ??= [0, 0, 0]), total]) { w[0]++; w[1] += gross; w[2] += cost; }
    }
    return { lookback, strength, hold, total, weeks, years };
  });
}
