// One minute of live watching: about five looks, ten seconds apart. Prices come in; pretend decisions are recorded.
import { isMarketOpen } from './time.js';
import { BOOKS, PLAN, decide, follow, look, price, series } from './rules.js';

export async function watchMinute({ store, oanda, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), plan = PLAN, every = 10000 }) {
  const started = now(), minute = () => Math.floor(now() / 60000), ends = (minute() + 1) * 60000 - 5000; // each run keeps to its own minute
  if (!isMarketOpen(minute()) && !isMarketOpen(minute() - 2)) return { skipped: 'market closed' };
  const holder = crypto.randomUUID();
  if (!(await store.lease('watch', holder, 75))) return { skipped: 'already running' };
  const tally = { looks: 0, opened: 0, closed: 0, reasons: {}, error: null, checked: new Set() };
  const note = (pair, why) => { const r = (tally.reasons[why] ??= {}); r[pair] = (r[pair] ?? 0) + 1; };
  try {
    const known = Object.fromEntries((await store.syncStates()).map((i) => [i.instrument, i.precision])), pairs = plan.pairs.filter((p) => known[p] !== undefined);
    let state = await store.rpc('watch_load', { p_version: plan.id });
    const rows = {}, live = {}, looked = {};
    for (;;) {
      const at = now(), m0 = minute();
      const oldest = (p) => Math.min(m0 - plan.history - 12, ...state.signals.filter((s) => s.pair === p && !s.closed).map((s) => s.opened));
      const failed = [];
      await Promise.all(pairs.map(async (p) => {
        try {
          let from = rows[p]?.size ? Math.max(...rows[p].keys()) : oldest(p);
          rows[p] ??= new Map();
          for (let i = 0; i < 12; i++) { // more than one page only after a long outage
            const r = await oanda.recent(p, known[p], from);
            for (const x of r.rows) rows[p].set(x[0], x);
            live[p] = r.live;
            if (r.rows.length < 499) break;
            from = r.rows.at(-1)[0] + 1;
          }
        } catch (e) { live[p] = null; failed.push(e); }
      }));
      tally.looks++;
      if (failed.length) tally.error = `${failed.length} of ${pairs.length} pairs could not be read: ${failed[0].message}`.slice(0, 200);
      if (failed.length === pairs.length) break;

      // 1. Finish open signals first, so results and limits are up to date before anything new is considered.
      let changed = false;
      const sorted = Object.fromEntries(pairs.filter((p) => rows[p]?.size).map((p) => [p, [...rows[p].values()].sort((a, b) => a[0] - b[0])]));
      for (const s of state.signals.filter((x) => !x.closed)) {
        const bars = (sorted[s.pair] ?? []).filter((r) => r[0] > s.opened); // the entry minute's own high and low may predate the entry
        if (live[s.pair] && live[s.pair][0] > s.opened && live[s.pair][0] > (bars.at(-1)?.[0] ?? 0)) bars.push(live[s.pair]);
        const end = follow(s, bars, plan);
        if (end && await store.rpc('watch_close', { p_id: s.id, p: end })) { tally.closed++; changed = true; }
      }
      if (changed) state = await store.rpc('watch_load', { p_version: plan.id });

      // 2. Look at each pair once per finished minute, and only with a quote from the minute straight after it.
      const all = Object.fromEntries(Object.entries(sorted).map(([p, r]) => [p, series(r)]));
      for (const p of pairs) {
        const q = live[p], t = q ? q[0] - 1 : null;
        if (!q || q[0] !== minute() || looked[p] === t) continue;
        looked[p] = t; tally.checked.add(t);
        const { state: why, found } = look(all, p, t, plan);
        note(p, why);
        for (const f of found) {
          if (state.signals.some((s) => s.rule === f.rule && s.pair === p && q[0] - s.opened < plan.holdMinutes)) { note(p, 'same setup already recorded'); continue; }
          const s = price(f, { minute: q[0], bid: q[4], ask: q[8] }, plan);
          const decisions = BOOKS.map((b) => decide(b, state.books[b], s, state.stats, plan));
          if (await store.rpc('watch_open', { p_version: plan.id, p: { ...s, decisions } }) !== null) { tally.opened++; state = await store.rpc('watch_load', { p_version: plan.id }); }
        }
      }
      if (now() + every > ends) break;
      await sleep(Math.max(0, every - (now() - at)));
    }
  } catch (e) { tally.error = String(e.message).slice(0, 200); }
  const out = { looks: tally.looks, minutes: tally.checked.size, opened: tally.opened, closed: tally.closed, error: tally.error };
  try { await store.rpc('watch_beat', { p_version: plan.id, p: { ...out, reasons: tally.reasons, at: new Date(started).toISOString() } }); }
  finally { await store.release('watch', holder); }
  return out;
}
