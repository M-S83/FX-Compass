import { check, pounds, LIMITS } from './limits.js';

const SETTLE_MS = 10 * 60000; // how long an order may be untraceable before trading stops
const same = (a, b) => Math.abs(a - b) < 1e-8;
const UNSETTLED = ['sending', 'unknown', 'working'];

export function createTrader({ broker, store, limits = LIMITS, now = Date.now }) {
  // The pretend pot, worked out only from this app's own completed trades.
  async function book(quotes = {}) {
    let cash = limits.pot; const held = {}, currency = {};
    for (const o of await store.orders()) for (const f of o.fills ?? []) {
      cash += f.cash; held[o.ticker] = (held[o.ticker] ?? 0) + f.quantity; currency[o.ticker] = o.currency;
    }
    let value = cash;
    for (const [t, q] of Object.entries(held)) {
      if (same(q, 0)) { delete held[t]; continue; }
      const fresh = quotes[t]?.price > 0 && now() - quotes[t].at <= limits.quoteAgeMs;
      value += fresh ? q * pounds(quotes[t].price, currency[t]) : NaN;
    }
    return { cash, held, value };
  }

  function readFills(items, order) {
    const seen = new Map();
    for (const { order: o, fill: f } of items) {
      if (o?.id !== order.id || !f) continue;
      const q = Math.abs(f.quantity) * Math.sign(order.quantity), net = Math.abs(f.walletImpact?.netValue);
      if (!Number.isSafeInteger(f.id) || !(Math.abs(q) > 0) || !(net > 0) || f.walletImpact.currency !== 'GBP') throw new Error('Unreadable trade record');
      seen.set(f.id, { id: f.id, quantity: q, cash: -Math.sign(q) * net });
    }
    return [...seen.values()];
  }
  const matches = (o, r) => o && o.ticker === r.ticker && o.initiatedFrom === 'API' && same(Math.abs(o.quantity), Math.abs(r.quantity))
    && o.side === (r.quantity > 0 ? 'BUY' : 'SELL') && same(o.limitPrice, r.limitPrice) && Date.parse(o.createdAt) >= r.sentAt - 60000;

  // Compare our record with the broker's. Anything that cannot be explained stops trading.
  async function reconcile() {
    const all = await store.orders(), known = new Set(all.map((o) => o.id).filter(Boolean));
    try {
      const pending = await broker.pending();
      for (const r of all.filter((o) => UNSETTLED.includes(o.status))) {
        const history = await broker.history(r.ticker), late = now() - r.sentAt > SETTLE_MS;
        if (!r.id) {
          const found = new Set([...pending, ...history.map((h) => h.order)].filter((o) => matches(o, r) && !known.has(o.id)).map((o) => o.id));
          if (found.size > 1) { await store.stop('An order may have been placed twice'); continue; }
          if (!found.size) { if (late) await store.stop('An order went missing after it was sent'); continue; }
          r.id = [...found][0]; known.add(r.id);
          await store.update(r.key, { id: r.id, status: 'working' });
        }
        if (pending.some((o) => o.id === r.id)) continue;
        const ended = history.filter((h) => h.order?.id === r.id), status = ended[0]?.order.status;
        if (!['FILLED', 'CANCELLED', 'REJECTED'].includes(status)) { if (late) await store.stop('A finished order has no clear result'); continue; }
        const fills = readFills(ended, r), done = fills.reduce((a, f) => a + Math.abs(f.quantity), 0);
        if (status === 'FILLED' ? !same(done, Math.abs(r.quantity)) : done > Math.abs(r.quantity) + 1e-8) { if (late) await store.stop('Completed trades do not add up to the order'); continue; }
        await store.update(r.key, { status: status.toLowerCase(), fills });
      }
      if ((await store.orders()).some((o) => UNSETTLED.includes(o.status))) return { settled: false };
      if (pending.length) await store.stop('The practice account has an order this app did not place');
      const { held } = await book(), theirs = Object.fromEntries((await broker.positions()).map((p) => [p.ticker, p.quantity]));
      for (const t of new Set([...Object.keys(held), ...Object.keys(theirs)])) if (!same(held[t] ?? 0, theirs[t] ?? 0)) await store.stop('Holdings do not match the practice account');
      return { settled: !(await store.stopReason()) };
    } catch (e) {
      if (e.name !== 'BrokerError') await store.stop('The broker\'s records could not be read');
      return { settled: false, error: e.message };
    }
  }

  // order: { key, ticker, currency, quantity (negative to sell), limitPrice, reason }. quotes: { ticker: { price, at } }
  async function place(order, quotes) {
    const no = (...reasons) => ({ sent: false, reasons });
    const { settled, error } = await reconcile();
    const stopped = await store.stopReason();
    if (stopped) return no(`Trading is stopped: ${stopped}`);
    if (!settled) return no(error ?? 'An earlier order is not settled yet');
    let account;
    try { account = await broker.account(); } catch (e) { return no(e.message); }
    const day = new Date(now()).toISOString().slice(0, 10);
    const all = await store.orders(), sentToday = all.filter((o) => new Date(o.sentAt).toISOString().slice(0, 10) === day).length;
    const why = check(order, { account, book: await book(quotes), quote: quotes?.[order.ticker], sentToday, now: now() }, limits);
    if (why.length) return no(...why);
    // Written down first, so a crash after this line leaves a trace to follow up, never a silent repeat.
    if (!(await store.claim({ ...order, sentAt: now(), quote: quotes[order.ticker] }, all.length))) return no('This order was already handled, or something has just changed');
    let id;
    try { id = await broker.limitOrder(order); } catch (e) {
      await store.update(order.key, { status: e.refused ? 'refused' : 'unknown', error: e.message });
      return e.refused ? no(e.message) : { sent: 'unknown', reasons: ['No clear answer. It will be looked up, not sent again'] };
    }
    // If this save fails the order stays marked as sending, and is looked up next time.
    await store.update(order.key, { id, status: 'working' });
    return { sent: true, id };
  }

  // The stop button: block new orders first, then cancel this app's own waiting orders. Holdings are kept.
  async function stop(reason = 'Stopped by the owner') {
    await store.stop(reason);
    const failed = [];
    for (const o of await store.orders()) if (o.id && o.status === 'working') try { await broker.cancel(o.id); } catch { failed.push(o.key); }
    return { stopped: true, notCancelled: failed };
  }
  return { place, reconcile, stop, book };
}
