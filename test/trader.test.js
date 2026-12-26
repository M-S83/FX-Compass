import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createBroker } from '../src/broker.js';
import { createTrader } from '../src/trader.js';
import { memoryStore, databaseStore } from '../src/store.js';
import { LIMITS, check } from '../src/limits.js';

// The same tests run against memory (npm test) and a real database (npm run test:stack).
const newStore = process.env.TRADER_REST ? (await import('./stack/reset.js')).freshStore(databaseStore) : async () => memoryStore();
const T0 = Date.parse('2026-12-28T10:00:00Z'), T = 'TEST_EQ';
// A stand-in for Trading 212, answering in the documented format.
async function world() {
  const w = { t: T0, seen: [], pending: [], history: [], positions: [], cash: 50000, next: 100, mode: 'ok' };
  const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
  const fetchImpl = async (url, init) => {
    const u = new URL(url); w.seen.push(`${init.method} ${u.origin}${u.pathname}`); w.init = init;
    if (init.method === 'POST') {
      const b = JSON.parse(init.body);
      if (w.mode === 'refuse') return json({}, 400);
      if (w.mode === 'lost') throw new Error('gone');
      const o = { id: w.next++, ...b, side: b.quantity > 0 ? 'BUY' : 'SELL', initiatedFrom: 'API', createdAt: new Date(w.t).toISOString(), status: 'NEW' };
      w.pending.push(o);
      if (w.mode === 'twice') w.pending.push({ ...o, id: w.next++ });
      if (w.mode === 'timeout' || w.mode === 'twice') return json({ account: 'SECRET-DETAIL' }, 408);
      return json(o);
    }
    if (init.method === 'DELETE') { const id = Number(u.pathname.split('/').pop()), o = w.pending.find((x) => x.id === id); w.pending = w.pending.filter((x) => x.id !== id); w.history.push({ order: { ...o, status: 'CANCELLED' } }); return new Response('', { status: 200 }); }
    if (u.pathname.endsWith('/summary')) return json({ id: 1, currency: 'GBP', cash: { availableToTrade: w.cash } });
    if (u.pathname.endsWith('/positions')) return json(w.positions);
    if (u.pathname.endsWith('/history/orders')) return json({ items: w.history, nextPagePath: null });
    return json(w.pending);
  };
  w.fill = (parts = 1) => {
    const o = w.pending.shift();
    for (let i = 0; i < parts; i++) w.history.push({ order: { ...o, status: 'FILLED' }, fill: { id: w.next++, quantity: o.quantity / parts, price: o.limitPrice, walletImpact: { currency: 'GBP', netValue: Math.abs(o.quantity) * o.limitPrice / 100 / parts } } });
    const p = w.positions.find((x) => x.instrument.ticker === o.ticker);
    if (p) p.quantity += o.quantity; else w.positions.push({ instrument: { ticker: o.ticker }, quantity: o.quantity });
    w.positions = w.positions.filter((x) => x.quantity);
  };
  w.store = await newStore(); w.broker = createBroker({ key: 'k', secret: 's', fetchImpl });
  w.make = () => createTrader({ broker: w.broker, store: w.store, now: () => w.t });
  w.trader = w.make(); w.posts = () => w.seen.filter((s) => s.startsWith('POST')).length;
  w.quotes = (price = 1000) => ({ [T]: { price, at: w.t } });
  return w;
}
const buy = (key, x = {}) => ({ key, ticker: T, currency: 'GBX', quantity: 10, limitPrice: 1000, reason: 'test', ...x });

test('only the practice address is ever contacted, and nothing outside the permitted list', async () => {
  const w = await world();
  await w.trader.place(buy('a'), w.quotes()); await w.trader.stop();
  assert.ok(w.seen.length > 4 && w.seen.every((s) => s.includes(' https://demo.trading212.com/api/v0/equity/')));
  assert.equal(w.init.redirect, 'error');
  await assert.rejects(w.broker.cancel('1/../../pies/2'), /Blocked/);
  assert.deepEqual(Object.keys(w.broker).sort(), ['account', 'cancel', 'history', 'limitOrder', 'pending', 'positions']);
  for (const f of readdirSync('src')) assert.doesNotMatch(readFileSync(`src/${f}`, 'utf8'), /live\.trading212/);
});
test('buy then sell: the pot follows completed trades, including one filled in two parts', async () => {
  const w = await world();
  assert.equal((await w.trader.place(buy('a'), w.quotes())).sent, true);
  w.fill(2); assert.deepEqual(await w.trader.reconcile(), { settled: true });
  assert.deepEqual(await w.trader.book(w.quotes(1100)), { cash: 400, held: { [T]: 10 }, value: 510 });
  w.t += 1000; assert.equal((await w.trader.place(buy('b', { quantity: -10, limitPrice: 1100 }), w.quotes(1100))).sent, true);
  w.fill(); await w.trader.reconcile();
  assert.deepEqual(await w.trader.book(), { cash: 510, held: {}, value: 510 });
});
test('the same order is never sent twice, even at the same moment or after a restart', async () => {
  const w = await world();
  const r = await Promise.all([1, 2, 3].map(() => w.make().place(buy('a'), w.quotes())));
  assert.equal(r.filter((x) => x.sent === true).length, 1); assert.equal(w.posts(), 1);
  w.fill(); assert.equal((await w.make().place(buy('a'), w.quotes())).sent, false); assert.equal(w.posts(), 1);
});
test('an order with no clear answer is looked up, never resent', async () => {
  const w = await world(); w.mode = 'timeout';
  const r = await w.trader.place(buy('a'), w.quotes());
  assert.equal(r.sent, 'unknown'); assert.doesNotMatch(JSON.stringify([r, await w.store.orders()]), /SECRET/);
  w.mode = 'ok'; assert.equal((await w.trader.place(buy('b'), w.quotes())).sent, false);
  assert.equal(w.posts(), 1); assert.equal((await w.store.orders())[0].id, 100);
  w.fill(); assert.equal((await w.trader.reconcile()).settled, true);
});
test('a lost order or a possible double order stops trading', async () => {
  let w = await world(); w.mode = 'lost'; await w.trader.place(buy('a'), w.quotes());
  await w.trader.reconcile(); assert.equal(await w.store.stopReason(), null);
  w.t += 11 * 60000; await w.trader.reconcile(); assert.match(await w.store.stopReason(), /missing/); assert.equal(w.posts(), 1);
  w = await world(); w.mode = 'twice'; await w.trader.place(buy('a'), w.quotes()); await w.trader.reconcile();
  assert.match(await w.store.stopReason(), /twice/);
});
test('a refused order is recorded and does not block the next one', async () => {
  const w = await world(); w.mode = 'refuse';
  assert.equal((await w.trader.place(buy('a'), w.quotes())).sent, false); w.mode = 'ok';
  assert.equal((await w.trader.place(buy('b'), w.quotes())).sent, true);
});
test('unexpected holdings or orders stop trading', async () => {
  let w = await world(); w.positions = [{ instrument: { ticker: 'OTHER' }, quantity: 1 }];
  assert.match((await w.trader.place(buy('a'), w.quotes())).reasons[0], /do not match/); assert.equal(w.posts(), 0);
  w = await world(); w.pending = [{ id: 5, ticker: 'OTHER' }];
  assert.match((await w.trader.place(buy('a'), w.quotes())).reasons[0], /did not place/); assert.equal(w.posts(), 0);
});
test('the stop button blocks new orders and cancels waiting ones', async () => {
  const w = await world(); await w.trader.place(buy('a'), w.quotes());
  assert.deepEqual(await w.trader.stop(), { stopped: true, notCancelled: [] }); assert.equal(w.pending.length, 0);
  assert.match((await w.trader.place(buy('b'), w.quotes())).reasons[0], /Stopped by the owner/); assert.equal(w.posts(), 1);
  assert.equal((await w.store.orders())[0].status, 'cancelled');
});
test('every limit refuses on its own', () => {
  const base = { account: { currency: 'GBP', cash: 1000 }, book: { cash: 500, held: {}, value: 500 }, quote: { price: 1000, at: T0 }, sentToday: 0, now: T0 };
  const why = (o = {}, s = {}) => check(buy('a', o), { ...base, ...s }).join();
  assert.equal(why(), ''); assert.equal(why({ quantity: 12.5 }), '');
  assert.match(why({ quantity: 12.6 }), /one order/);
  assert.match(why({}, { book: { cash: 300, held: { [T]: 20 }, value: 500 } }), /one market/);
  assert.match(why({}, { book: { cash: 99, held: {}, value: 500 } }), /left in the pot/);
  assert.match(why({}, { account: { currency: 'GBP', cash: 99 } }), /practice account/);
  assert.match(why({}, { account: { currency: 'USD', cash: 1000 } }), /pounds/);
  assert.match(why({}, { book: { cash: 400, held: {}, value: 400 } }), /Loss limit/);
  assert.match(why({}, { book: { cash: 400, held: {}, value: NaN } }), /cannot be valued/);
  assert.match(why({}, { sentToday: LIMITS.ordersPerDay }), /Daily/);
  assert.match(why({ quantity: -1 }), /more than is held/);
  assert.match(why({ limitPrice: 1011 }), /too far/);
  assert.match(why({ currency: 'USD' }), /pounds or pence/);
  assert.match(why({ quantity: NaN }), /quantity/); assert.match(why({ reason: '' }), /reason/);
  assert.match(why({}, { quote: undefined }), /fresh/); assert.match(why({}, { quote: { price: 1000, at: T0 - LIMITS.quoteAgeMs - 1 } }), /fresh/);
  assert.match(why({}, { quote: { price: 1000, at: T0 + 1 } }), /fresh/);
  assert.equal(why({ quantity: -5 }, { book: { cash: 300, held: { [T]: 5 }, value: 390 } }), '', 'selling stays possible after the loss limit');
});

test('late news about an order is ignored, and a decision based on old records is refused', async () => {
  const s = await newStore(), o = (key) => ({ ...buy(key), sentAt: T0, quote: { price: 1000, at: T0 } });
  assert.equal(await s.claim(o('a'), 1), false); assert.equal(await s.claim(o('a'), 0), true); assert.equal(await s.claim(o('b'), 1), false);
  await s.update('a', { id: 7, status: 'working' }); await s.update('a', { status: 'unknown', error: 'late' });
  await s.update('a', { status: 'filled', fills: [{ id: 1, quantity: 10, cash: -100 }] }); await s.update('a', { id: 7, status: 'working' });
  const [r] = await s.orders(); assert.deepEqual([r.status, r.id, r.sentAt, r.fills[0].cash], ['filled', 7, T0, -100]);
  assert.equal(await s.claim(o('b'), 0), false); assert.equal(await s.claim(o('b'), 1), true);
});
