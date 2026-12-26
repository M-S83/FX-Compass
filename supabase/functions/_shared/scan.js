// Historical follow/reverse test on real quoted spreads. Research only: nothing here can trade.
import { londonHour } from './time.js';

export const RULE = 'momentum-5m-v1';
export const PARAMS = { minMoveBp: 3, minSpreads: 3, minAgreeing: 4, horizons: [1, 5, 15] };
const BANDS = [['00-07', 0, 7], ['07-12', 7, 12], ['12-16', 12, 16], ['16-21', 16, 21], ['21-24', 21, 24]];

// Signal at the close of minute i: the 5-minute mid move is >= 3 bp and >= 3 spreads, and at least four of the five
// one-minute changes (including the last) agree. Enter at the close of i+1, leave at the close h minutes later,
// buying at ask and selling at bid. Any missing minute disqualifies the example; examples never overlap.
export function scan(rows, params = PARAMS) {
  const minute = rows.map((r) => r[0]), bid = rows.map((r) => r[4]), ask = rows.map((r) => r[8]);
  const mid = bid.map((b, i) => (b + ask[i]) / 2);
  const bandOf = (m) => { const h = londonHour(m); return BANDS.findIndex(([, a, b]) => h >= a && h < b); };

  // Every stored minute is counted once in exactly one London-time band.
  const bands = BANDS.map(([band]) => ({ band, minutes: 0, spread: 0, tests: 0, follow: 0, reverse: 0 }));
  let spreadSum = 0;
  for (let i = 0; i < rows.length; i++) {
    const s = ((ask[i] - bid[i]) / mid[i]) * 1e4, b = bands[bandOf(minute[i])];
    b.minutes++; b.spread += s; spreadSum += s;
  }

  const signals = [];
  for (let i = 5; i < rows.length - 1; i++) {
    if (minute[i] - minute[i - 5] !== 5) continue;
    const move = mid[i] - mid[i - 5], dir = Math.sign(move);
    if (!dir || (Math.abs(move) / mid[i - 5]) * 1e4 < params.minMoveBp - 1e-9) continue;
    if (Math.abs(move) < params.minSpreads * (ask[i] - bid[i])) continue;
    if (Math.sign(mid[i] - mid[i - 1]) !== dir) continue;
    let agree = 0;
    for (let k = i - 4; k <= i; k++) if (Math.sign(mid[k] - mid[k - 1]) === dir) agree++;
    if (agree >= params.minAgreeing) signals.push([i, dir]);
  }

  const results = params.horizons.map((h) => {
    let free = -Infinity, n = 0, gross = 0, follow = 0, follow2 = 0, reverse = 0;
    const days = new Set();
    for (const [i, dir] of signals) {
      const e = i + 1, x = e + h;
      if (minute[i] < free || x >= rows.length || minute[x] - minute[i] !== h + 1) continue;
      free = minute[x];
      const bp = 1e4 / mid[e];
      const long = (bid[x] - ask[e]) * bp, short = (bid[e] - ask[x]) * bp;
      const f = dir > 0 ? long : short, r = dir > 0 ? short : long, g = dir * (mid[x] - mid[e]) * bp;
      n++; gross += g; follow += f; reverse += r; follow2 += f * f; days.add(Math.floor(minute[i] / 1440));
      if (h === 5) { const b = bands[bandOf(minute[i])]; b.tests++; b.follow += f; b.reverse += r; }
    }
    const avg = (x) => (n ? x / n : null);
    const g = avg(gross), f = avg(follow), r = avg(reverse);
    return {
      horizon: h, tests: n, days: days.size, gross_bp: g, follow_bp: f, reverse_bp: r,
      follow_2x_bp: n ? 2 * f - g : null, reverse_2x_bp: n ? 2 * r + g : null,
      follow_sd: n > 1 ? Math.sqrt(Math.max(0, (follow2 - n * f * f) / (n - 1))) : null,
    };
  });
  return {
    minutes: rows.length, avg_spread_bp: rows.length ? spreadSum / rows.length : null, results,
    sessions: bands.map((b) => ({
      band: b.band, minutes: b.minutes, avg_spread_bp: b.minutes ? b.spread / b.minutes : null,
      tests: b.tests, follow_bp: b.tests ? b.follow / b.tests : null, reverse_bp: b.tests ? b.reverse / b.tests : null,
    })),
  };
}
