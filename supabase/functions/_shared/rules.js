// The live watcher's rules, risk limits and learning. Pretend money only: nothing here can reach a broker.
// The same code runs on past prices and live. Any change to PLAN or the rules needs a new id, which starts a new record.
import { DAY, londonOffset, newYorkOffset } from './time.js';

export const PLAN = {
  id: 'live-m1-v1',
  pairs: ['AUD_CAD', 'AUD_CHF', 'AUD_JPY', 'AUD_NZD', 'AUD_USD', 'CAD_CHF', 'CAD_JPY', 'CHF_JPY', 'EUR_AUD', 'EUR_CAD', 'EUR_CHF', 'EUR_GBP', 'EUR_JPY', 'EUR_NZD',
    'EUR_USD', 'GBP_AUD', 'GBP_CAD', 'GBP_CHF', 'GBP_JPY', 'GBP_NZD', 'GBP_USD', 'NZD_CAD', 'NZD_CHF', 'NZD_JPY', 'NZD_USD', 'USD_CAD', 'USD_CHF', 'USD_JPY'],
  rules: {
    breakout: { quietMinutes: 60, quietShare: 0.6, beyond: 0.1 },
    open: { rangeMinutes: 15, untilMinutes: 90, beyond: 0.1 },
    laggard: { minutes: 10, leader: 3, follower: 1,
      links: [['AUD_USD', 'NZD_USD', 1], ['NZD_USD', 'AUD_USD', 1], ['EUR_USD', 'GBP_USD', 1], ['GBP_USD', 'EUR_USD', 1], ['EUR_USD', 'USD_CHF', -1],
        ['EUR_JPY', 'GBP_JPY', 1], ['GBP_JPY', 'EUR_JPY', 1], ['AUD_JPY', 'NZD_JPY', 1], ['NZD_JPY', 'AUD_JPY', 1]] },
  },
  history: 240, minReal: 200, holdMinutes: 120, target: 1.5, maxCostShare: 0.25, slipBp: 0.1,
  fromLondon: 7, untilNewYork: 15, closeNewYork: 16.75,
  account: { start: 500, riskShare: 0.005, maxTradeTimes: 4, maxTotalTimes: 10, maxOpen: 3, maxPerCurrency: 2, dayLossShare: 0.02, pauseDropShare: 0.2 },
  learning: { minExamples: 30, shrink: 30 },
};
export const BOOKS = ['learning', 'steady'];
const clock = (m, offset) => (((m + offset) % DAY) + DAY) % DAY;
export const londonDay = (m) => Math.floor((m + londonOffset(m)) / DAY);
export const block = (m) => { const h = clock(m, londonOffset(m)) / 60; return h < 12 ? 'morning' : h < 16 ? 'afternoon' : 'late'; };
export const inHours = (m, plan = PLAN) => { const d = (Math.floor(m / DAY) + 4) % 7; return d >= 1 && d <= 5 && clock(m, londonOffset(m)) >= plan.fromLondon * 60 && clock(m, newYorkOffset(m)) < plan.untilNewYork * 60; };

// A pair's completed minutes on a regular grid. Minutes without quotes repeat the last price but are never counted as real.
export function series(rows) {
  const base = rows[0][0], n = rows.at(-1)[0] - base + 1;
  const c = new Float64Array(n), hi = new Float64Array(n), lo = new Float64Array(n), sq = new Float64Array(n + 1), real = new Int32Array(n + 1), at = new Map();
  let j = 0;
  for (let k = 0; k < n; k++) {
    const r = rows[j][0] === base + k ? rows[j++] : null;
    if (r) { c[k] = (r[4] + r[8]) / 2; hi[k] = (r[2] + r[6]) / 2; lo[k] = (r[3] + r[7]) / 2; at.set(r[0], r); } else c[k] = hi[k] = lo[k] = c[k - 1];
    const d = k ? Math.log(c[k] / c[k - 1]) : 0;
    sq[k + 1] = sq[k] + d * d; real[k + 1] = real[k] + (r ? 1 : 0);
  }
  return { base, n, c, hi, lo, sq, real, at };
}
const span = (s, a, b) => { let h = -Infinity, l = Infinity; for (let k = a; k <= b; k++) { if (s.hi[k] > h) h = s.hi[k]; if (s.lo[k] < l) l = s.lo[k]; } return { h, l, r: h - l }; };
const noise = (s, k, v) => Math.sqrt((s.sq[k + 1] - s.sq[k + 1 - v]) / v); // typical one-minute move

// What do the rules say about `pair` once minute t has finished? Uses nothing after t.
export function look(all, pair, t, plan = PLAN) {
  const s = all[pair], v = plan.history;
  if (!inHours(t + 1, plan)) return { state: 'outside trading hours', found: [] };
  const k = s ? t - s.base : -1;
  if (!s || k < v || k >= s.n || !s.at.has(t) || s.real[k + 1] - s.real[k + 1 - v] < plan.minReal) return { state: 'not enough recent prices', found: [] };
  const sigma = noise(s, k, v), found = [], bp = (x) => (x * 1e4).toFixed(1);
  if (!(sigma > 0)) return { state: 'price not moving', found };
  const add = (rule, side, why) => found.push({ rule, pair, side, minute: t, move: sigma * Math.sqrt(plan.holdMinutes), why });

  const q = plan.rules.breakout, w = q.quietMinutes, box = span(s, k - w, k - 1);
  const usual = [1, 2, 3].reduce((a, i) => a + span(s, k - (i + 1) * w + (i === 3 ? 1 : 0), k - i * w - 1).r, 0) / 3;
  if (box.r > 0 && box.r <= q.quietShare * usual) {
    const side = s.c[k] > box.h + q.beyond * box.r ? 1 : s.c[k] < box.l - q.beyond * box.r ? -1 : 0;
    if (side) add('breakout', side, `Price broke ${side > 0 ? 'above' : 'below'} an unusually quiet hour (range ${bp(box.r / s.c[k])} bp, normally ${bp(usual / s.c[k])} bp).`);
  }
  const o = plan.rules.open;
  for (const [city, offset] of [['London', londonOffset(t)], ['New York', newYorkOffset(t)]]) {
    const since = clock(t, offset) - 8 * 60;
    if (since < o.rangeMinutes || since > o.untilMinutes) continue;
    const e = k - since, first = span(s, e, e + o.rangeMinutes - 1), up = first.h + o.beyond * first.r, down = first.l - o.beyond * first.r;
    let early = first.r <= 0; for (let i = e + o.rangeMinutes; i < k && !early; i++) early = s.c[i] > up || s.c[i] < down;
    const side = early ? 0 : s.c[k] > up ? 1 : s.c[k] < down ? -1 : 0;
    if (side) { add('open', side, `First move ${side > 0 ? 'above' : 'below'} the range set in the first ${o.rangeMinutes} minutes after 8am in ${city}.`); break; }
  }
  const g = plan.rules.laggard, root = Math.sqrt(g.minutes);
  for (const [lead, follow, sign] of g.links) {
    const l = follow === pair ? all[lead] : null, i = l ? t - l.base : -1;
    if (!l || i < v || i >= l.n || !l.at.has(t)) continue;
    const a = Math.log(l.c[i] / l.c[i - g.minutes]), side = Math.sign(a) * sign, own = Math.log(s.c[k] / s.c[k - g.minutes]) * side;
    if (Math.abs(a) >= g.leader * noise(l, i, v) * root && own <= g.follower * sigma * root) {
      add('laggard', side, `${lead.replace('_', '/')} moved ${bp(Math.abs(a))} bp in ${g.minutes} minutes and ${pair.replace('_', '/')} has not followed yet.`); break;
    }
  }
  return { state: found.length ? 'setup found' : 'no setup', found };
}

// Turns a setup into a priced signal. quote = { minute, bid, ask }: what could really be dealt at that moment.
export function price(setup, quote, plan = PLAN) {
  const mid = (quote.bid + quote.ask) / 2, spread = (quote.ask - quote.bid) / mid, entry = setup.side > 0 ? quote.ask : quote.bid;
  const opened = quote.minute, midnight = opened - clock(opened, newYorkOffset(opened));
  return {
    rule: setup.rule, pair: setup.pair, side: setup.side, minute: setup.minute, why: setup.why, opened, entry, block: block(opened),
    stop: entry * (1 - setup.side * setup.move), target: entry * (1 + setup.side * setup.move * plan.target),
    close_by: Math.min(opened + plan.holdMinutes, midnight + plan.closeNewYork * 60),
    move_bp: setup.move * 1e4, spread_bp: spread * 1e4, eligible: spread + (2 * plan.slipBp) / 1e4 <= plan.maxCostShare * setup.move,
  };
}

// Follows a signal through later bars and returns how it ended, or null while it is still open. If a bar touches both the
// stop and the target, the stop is assumed to have come first. A jump past the stop is filled at the worse price.
export function follow(sig, bars, plan = PLAN) {
  const long = sig.side > 0; let best = 0;
  for (const b of bars) {
    const [o, h, l] = long ? [b[1], b[2], b[3]] : [b[5], b[6], b[7]];
    let exit = null, reason;
    if (b[0] >= sig.close_by) { exit = o; reason = 'time'; }
    else if (long ? l <= sig.stop : h >= sig.stop) { exit = long ? Math.min(o, sig.stop) : Math.max(o, sig.stop); reason = 'stop'; }
    else if (long ? h >= sig.target : l <= sig.target) { exit = sig.target; reason = 'target'; }
    if (exit === null) { best = Math.max(best, ((long ? h - sig.entry : sig.entry - l) / sig.entry) * 1e4); continue; }
    const spread = ((b[5] - b[1]) / b[1]) * 1e4, cost = (sig.spread_bp + spread) / 2 + 2 * plan.slipBp;
    const result = ((sig.side * (exit - sig.entry)) / sig.entry) * 1e4 - 2 * plan.slipBp, gross = result + cost;
    const lesson = result > 0 ? 'worked' : gross > 0 ? 'right direction, but costs took it' : best >= 0.75 * sig.move_bp ? 'was well ahead, then gave it back'
      : best <= 0.25 * sig.move_bp ? 'wrong from the start' : reason === 'time' ? 'went nowhere' : 'moved a little, then reversed';
    return { closed: b[0], exit, reason, result_bp: result, cost_bp: cost, best_bp: best, lesson };
  }
  return null;
}

// Learning. For each rule, then each pair and time of day within it, keep the average result after costs, pulled towards
// "no difference" until there is enough evidence. stats: { rule: { n, sum, pairs: {p: [n, sum]}, blocks: {b: [n, sum]} } }
export const learn = (stats, s, result) => {
  const r = (stats[s.rule] ??= { n: 0, sum: 0, pairs: {}, blocks: {} }); r.n++; r.sum += result;
  for (const [m, k] of [[r.pairs, s.pair], [r.blocks, s.block]]) { const z = (m[k] ??= [0, 0]); z[0]++; z[1] += result; }
};
export function expect(stats, s, plan = PLAN) {
  const r = stats[s.rule], k = plan.learning.shrink;
  if (!r) return { n: 0, bp: 0 };
  const base = r.sum / (r.n + k), adjust = ([n, sum] = [0, 0]) => (sum - n * base) / (n + k);
  return { n: r.n, bp: base + adjust(r.pairs[s.pair]) + adjust(r.blocks[s.block]) };
}

// Would this account take the signal, and at what size? account = { equity, peak, dayPnl, open: [{ pair, notional }] }
export function decide(book, account, sig, stats, plan = PLAN) {
  const a = plan.account, no = (reason) => ({ book, taken: false, reason, notional: 0, expected_bp: e.bp, evidence: e.n }), e = expect(stats, sig, plan);
  if (!sig.eligible) return no(`The spread was too wide: ${sig.spread_bp.toFixed(1)} bp for an expected move of ${sig.move_bp.toFixed(1)} bp.`);
  if (account.equity <= account.peak * (1 - a.pauseDropShare)) return no('Paused: the pretend account has fallen 20% from its best.');
  if (account.dayPnl <= -a.dayLossShare * (account.equity - account.dayPnl)) return no('Daily loss limit reached.');
  if (account.open.length >= a.maxOpen) return no(`Already holding ${a.maxOpen} trades.`);
  if (account.open.some((o) => o.pair === sig.pair)) return no('Already holding this pair.');
  if (sig.pair.split('_').some((c) => account.open.filter((o) => o.pair.includes(c)).length >= a.maxPerCurrency)) return no('Too much riding on one currency.');
  if (book === 'learning' && e.n >= plan.learning.minExamples && e.bp <= 0) return no(`Past results of setups like this average ${e.bp.toFixed(1)} bp after costs.`);
  const held = account.open.reduce((x, o) => x + o.notional, 0), room = a.maxTotalTimes * account.equity - held;
  const notional = Math.floor(Math.min((a.riskShare * account.equity) / (sig.move_bp / 1e4), a.maxTradeTimes * account.equity, room));
  if (notional < 100) return no('No room left under the size limit.');
  return { book, taken: true, notional, expected_bp: e.bp, evidence: e.n,
    reason: book === 'learning' && e.n < plan.learning.minExamples ? `Taken while gathering evidence (${e.n} of ${plan.learning.minExamples} results so far).` : book === 'learning' ? `Setups like this have averaged +${e.bp.toFixed(1)} bp after costs.` : 'Taken: the comparison account takes every setup within its limits.' };
}

// Runs a list of finished signals through both pretend accounts in time order.
export function simulate(signals, plan = PLAN) {
  const list = [...signals].sort((a, b) => a.opened - b.opened || (a.pair + a.rule < b.pair + b.rule ? -1 : 1)), stats = {}, waiting = [];
  const books = Object.fromEntries(BOOKS.map((b) => [b, { equity: plan.account.start, peak: plan.account.start, low: 0, day: null, dayPnl: 0, open: [], trades: 0, wins: 0 }]));
  const roll = (a, m) => { const d = londonDay(m); if (a.day !== d) { a.day = d; a.dayPnl = 0; } };
  const settle = (until) => {
    waiting.sort((a, b) => a.closed - b.closed);
    while (waiting.length && waiting[0].closed <= until) {
      const s = waiting.shift();
      if (s.eligible) learn(stats, s, s.result_bp);
      for (const b of BOOKS) { const a = books[b], i = a.open.findIndex((o) => o.s === s); if (i < 0) continue;
        const pnl = (a.open[i].notional * s.result_bp) / 1e4; a.open.splice(i, 1); roll(a, s.closed);
        a.equity += pnl; a.dayPnl += pnl; a.trades++; if (pnl > 0) a.wins++; a.peak = Math.max(a.peak, a.equity); a.low = Math.max(a.low, 1 - a.equity / a.peak); }
    }
  };
  for (const s of list) {
    settle(s.opened);
    for (const b of BOOKS) { const a = books[b]; roll(a, s.opened); const d = decide(b, a, s, stats, plan); if (d.taken) a.open.push({ pair: s.pair, notional: d.notional, s }); }
    waiting.push(s);
  }
  settle(Infinity);
  return { books: Object.fromEntries(BOOKS.map((b) => [b, { equity: books[b].equity, worst_drop: books[b].low, trades: books[b].trades, wins: books[b].wins }])), stats };
}

// Every signal one day of past prices would have produced, each with its outcome. rows: { pair: rows }, day in UTC.
export function replay(rows, from, to, plan = PLAN) {
  const all = {}, out = [], last = {};
  for (const p of plan.pairs) if (rows[p]?.length) all[p] = series(rows[p]);
  for (let t = from; t < to; t++) {
    if (!inHours(t + 1, plan)) continue;
    for (const p of Object.keys(all)) for (const f of look(all, p, t, plan).found) {
      const key = f.rule + p, r = all[p].at.get(t + 1);
      if (!r || t + 1 - (last[key] ?? -Infinity) < plan.holdMinutes) continue;
      const s = price(f, { minute: t + 1, bid: r[1], ask: r[5] }, plan), end = follow(s, rows[p].filter((x) => x[0] > t), plan);
      last[key] = t + 1; if (end) out.push({ ...s, ...end });
    }
  }
  return out;
}
