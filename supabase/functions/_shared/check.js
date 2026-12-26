// The live rules tried on past one-minute prices before they go live: every weekday of 2023. Fixed before any result was seen.
import { PLAN, simulate } from './rules.js';

const days = []; for (let d = Date.UTC(2023, 0, 2); d < Date.UTC(2023, 11, 30); d += 864e5) if (![0, 6].includes(new Date(d).getUTCDay())) days.push(new Date(d).toISOString().slice(0, 10));
export const CHECK = { id: 'live-m1-v1-2023', rules: PLAN, days,
  // 3 rules here plus 46 earlier tries = 49, so one-sided 5% becomes 0.05/49, which is t >= 3.09.
  pass: { t: 3.09, minExamples: 300, quartersPositive: 3, doubleCost: true } };

// Signals on the same day are not independent, so each day counts as one observation.
export function verdict(signals, plan = CHECK) {
  const need = plan.pass, mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
  const rules = Object.keys(plan.rules.rules).map((rule) => {
    const all = signals.filter((s) => s.rule === rule), s = all.filter((x) => x.eligible);
    if (!s.length) return { rule, found: all.length, examples: 0, passed: false };
    const net = mean(s.map((x) => x.result_bp)), cost = mean(s.map((x) => x.cost_bp)), byDay = {}, quarters = {}, lessons = {}, ends = {};
    for (const x of s) { const d = (byDay[x.day] ??= [0, 0]); d[0]++; d[1] += x.result_bp; (quarters[Math.ceil(Number(x.day.slice(5, 7)) / 3)] ??= []).push(x.result_bp); lessons[x.lesson] = (lessons[x.lesson] ?? 0) + 1; ends[x.reason] = (ends[x.reason] ?? 0) + 1; }
    const d = Object.values(byDay), se = d.length > 1 ? Math.sqrt((d.reduce((a, [n, sum]) => a + (sum - net * n) ** 2, 0) * d.length) / (d.length - 1)) / s.length : 0;
    const q = Object.fromEntries(Object.entries(quarters).map(([k, x]) => [k, mean(x)])), t = se > 0 ? net / se : 0;
    const checks = { examples: s.length >= need.minExamples, beats_luck: t >= need.t, double_cost: net - cost > 0, quarters: Object.values(q).filter((x) => x > 0).length >= need.quartersPositive };
    return { rule, found: all.length, examples: s.length, days: d.length, gross_bp: net + cost, cost_bp: cost, net_bp: net, net_2x_bp: net - cost, t, win_share: s.filter((x) => x.result_bp > 0).length / s.length, quarters: q, ends, lessons, checks, passed: Object.values(checks).every(Boolean) };
  });
  return { rules, accounts: simulate(signals, plan.rules).books };
}
