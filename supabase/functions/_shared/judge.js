// Applies a recorded plan's pass mark. Pairs are pooled week by week because they share currencies and are not independent.
// following = gross - cost; reversing = -gross - cost; a coin toss at the same moments averages exactly -cost.
export function judge(byPair, plan) {
  const names = Object.keys(byPair), need = plan.pass;
  return plan.settings.flatMap((setting, s) => {
    const cells = names.map((p) => byPair[p][s]);
    if (cells.some((c) => Object.entries(setting).some(([k, v]) => c[k] !== v))) throw new Error('Results do not match the plan');
    const pool = (key) => { const m = {}; for (const c of cells) for (const [k, w] of Object.entries(c[key])) { const z = (m[k] ??= [0, 0, 0]); w.forEach((q, i) => { z[i] += q; }); } return m; };
    const total = [0, 1, 2].map((i) => cells.reduce((a, c) => a + c.total[i], 0)), weeks = Object.values(pool('weeks')), years = Object.entries(pool('years'));
    return plan.sides.map((side) => {
      const k = side === 'follow' ? 1 : -1, N = total[0], W = weeks.length;
      if (!N) return { ...setting, side, examples: 0, passed: false };
      const score = (cost) => { // average per trade, and how many standard errors it is from zero, one observation per week
        const net = (w) => k * w[1] - cost * w[2], mean = net(total) / N;
        const se = W > 1 ? Math.sqrt((weeks.reduce((a, w) => a + (net(w) - mean * w[0]) ** 2, 0) * W) / (W - 1)) / N : 0;
        return { mean, t: se > 0 ? mean / se : 0 };
      };
      const gross = score(0), net = score(1), double = score(2);
      const byYear = Object.fromEntries(years.map(([y, w]) => [y, (k * w[1] - w[2]) / w[0]]));
      const pairs = cells.filter((c) => c.total[0] && k * c.total[1] - c.total[2] > 0).length;
      const checks = {
        examples: N >= need.minExamples, beats_luck: net.t >= need.t, double_cost: double.mean > 0,
        years: Object.values(byYear).filter((z) => z > 0).length >= need.yearsPositive, pairs: pairs >= need.pairsPositive,
      };
      return { ...setting, side, examples: N, weeks: W, gross_bp: gross.mean, t_gross: gross.t, cost_bp: total[2] / N, net_bp: net.mean, t: net.t,
        net_2x_bp: double.mean, years: byYear, pairs_positive: pairs, pairs: names.length, checks, passed: Object.values(checks).every(Boolean) };
    });
  });
}
