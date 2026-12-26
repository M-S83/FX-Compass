import { DAY, dayOf, dayString, iso, tradingWeeks } from './time.js';
import { decode, encode, merge } from './codec.js';
import { MAX_WINDOW } from './oanda.js';
import { PARAMS, RULE, scan } from './scan.js';

const OVERLAP = 10;           // minutes fetched again each time, in case the broker settles a candle late
const FIRST_WINDOW = DAY;     // a new pair starts with the last day; backfill does the rest
const LIMITS = { concurrency: 8, candlesPerRun: 40000, backfillWindows: 6, scanPairs: 8 };

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

// Prices are saved before the bookmark moves, so an interruption at any point only causes a harmless re-download.
async function saveRows(store, name, precision, rows) {
  const total = { added: 0, duplicate: 0, revised: 0 };
  const days = Map.groupBy ? Map.groupBy(rows, (r) => dayOf(r[0])) : rows.reduce((m, r) => { const d = dayOf(r[0]); return m.set(d, [...(m.get(d) ?? []), r]); }, new Map());
  for (const [day, incoming] of days) {
    for (let attempt = 0; ; attempt++) {
      const old = await store.getDay(name, dayString(day));
      if (old && old.precision !== precision) throw new Error(`Price precision changed for ${name}`);
      const m = merge(old ? await decode(old.data) : [], incoming);
      if (m.added || m.revised) {
        const saved = await store.saveDay({
          instrument: name, day: dayString(day), expected: old?.version ?? 0, n: m.rows.length,
          first: iso(m.rows[0][0]), last: iso(m.rows.at(-1)[0]), precision, data: await encode(m.rows),
        });
        if (!saved) { if (attempt >= 4) throw new Error('Storage was busy'); continue; } // someone else saved first: re-read
      }
      total.added += m.added; total.duplicate += m.duplicate; total.revised += m.revised;
      break;
    }
  }
  return total;
}

function tracker() {
  const t = { ok: 0, failed: 0, deferred: 0, added: 0, duplicate: 0, revised: 0, errors: {}, fatal: null };
  return {
    t,
    add(c) { t.ok++; t.added += c.added; t.duplicate += c.duplicate; t.revised += c.revised; },
    fail(name, e) { t.failed++; t.errors[name] = String(e.message).slice(0, 200); if (e.isAuth) t.fatal = t.errors[name]; },
  };
}
const statusOf = (t) => (t.fatal || (t.failed && !t.ok) ? 'failed' : t.failed ? 'partial' : 'ok');

async function withRun(store, kind, body) {
  const holder = crypto.randomUUID();
  if (!(await store.lease(kind, holder, 170))) return { skipped: 'already running' };
  try {
    await store.closeInterrupted(kind);
    const id = await store.startRun(kind);
    const track = tracker();
    try { await body(track); } catch (e) { track.t.fatal = String(e.message).slice(0, 200); }
    const summary = { status: statusOf(track.t), ...track.t };
    await store.finishRun(id, summary);
    return summary;
  } finally {
    await store.release(kind, holder);
  }
}

export function collectLatest({ store, oanda, now, limits = LIMITS }) {
  return withRun(store, 'latest', async (track) => {
    const target = Math.floor(now / 60000);
    const found = await oanda.instruments();
    if (!found.length) throw new Error('OANDA returned no currency pairs');
    await store.saveInstruments(found);
    const state = new Map((await store.syncStates()).map((s) => [s.instrument, s]));
    const due = found.map((i) => ({ ...i, s: state.get(i.name) })).sort((a, b) => (a.s?.synced_to ?? 0) - (b.s?.synced_to ?? 0));
    let budget = limits.candlesPerRun;
    await pool(due, limits.concurrency, async ({ name, precision, s }) => {
      if (track.t.fatal || budget <= 0) { track.t.deferred++; return; }
      const from = s?.synced_to != null ? s.synced_to - OVERLAP : target - FIRST_WINDOW;
      const to = Math.min(target, from + MAX_WINDOW);
      if (to <= from) { track.add({ added: 0, duplicate: 0, revised: 0 }); return; }
      budget -= to - from;
      try {
        const { rows, firstIncomplete } = await oanda.candles(name, precision, from, to);
        const saved = await saveRows(store, name, precision, rows);
        const reached = Math.max(Math.min(to, firstIncomplete ?? to), s?.synced_to ?? from);
        await store.advance(name, { synced_from: s?.synced_from ?? from, synced_to: reached, last_candle: rows.at(-1)?.[0] ?? null });
        track.add(saved);
      } catch (e) {
        track.fail(name, e);
        await store.recordFailure(name, track.t.errors[name]);
      }
    });
  });
}

export async function backfill({ store, oanda, now, days, limits = LIMITS }) {
  const goal = (dayOf(Math.floor(now / 60000)) - days) * DAY;
  const due = (await store.syncStates()).filter((s) => s.active && s.synced_from != null && s.synced_from > goal)
    .sort((a, b) => a.failures - b.failures || b.synced_from - a.synced_from).slice(0, limits.backfillWindows);
  if (!due.length) return { skipped: 'nothing to do' };
  return withRun(store, 'backfill', (track) => pool(due, limits.concurrency, async (s) => {
    if (track.t.fatal) { track.t.deferred++; return; }
    const from = Math.max(goal, s.synced_from - MAX_WINDOW);
    try {
      const { rows } = await oanda.candles(s.instrument, s.precision, from, s.synced_from);
      track.add(await saveRows(store, s.instrument, s.precision, rows));
      await store.advance(s.instrument, { synced_from: from, synced_to: s.synced_to, last_candle: rows.at(-1)?.[0] ?? null });
    } catch (e) {
      track.fail(s.instrument, e);
      await store.recordFailure(s.instrument, track.t.errors[s.instrument]);
    }
  }));
}

// One scan per trading week, saved pair by pair. A pair already saved is never repeated.
export async function scanWeeks({ store, now, limits = LIMITS }) {
  const states = (await store.syncStates()).filter((s) => s.active && s.synced_from != null);
  if (!states.length) return { skipped: 'no prices yet' };
  const earliest = Math.min(...states.map((s) => s.synced_from));
  for (const w of tradingWeeks(earliest, Math.floor(now / 60000) - 30)) {
    await store.ensureScan({ rule: RULE, params: PARAMS, from: iso(w.from), to: iso(w.to), expected: states.map((s) => s.instrument) });
  }
  const byName = new Map(states.map((s) => [s.instrument, s]));
  const due = (await store.missingScanPairs(RULE))
    .map((p) => ({ ...p, from: Date.parse(p.window_from) / 60000, to: Date.parse(p.window_to) / 60000 }))
    .filter((p) => { const s = byName.get(p.instrument); return s && s.synced_from <= p.from && s.synced_to >= p.to; })
    .slice(0, limits.scanPairs);
  if (!due.length) return { skipped: 'nothing to do' };
  return withRun(store, 'scan', async (track) => {
    for (const p of due) {
      try {
        const stored = await store.getDays(p.instrument, dayString(dayOf(p.from)), dayString(dayOf(p.to - 1)));
        const rows = [];
        for (const d of stored) for (const r of await decode(d.data)) if (r[0] >= p.from && r[0] < p.to) rows.push(r);
        await store.saveScanResult(p.scan_id, p.instrument, scan(rows));
        track.add({ added: 0, duplicate: 0, revised: 0 });
      } catch (e) { track.fail(p.instrument, e); }
    }
  });
}
