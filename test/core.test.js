import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDay, dayFromString, freshness, isMarketOpen, londonHour, minuteOf, openMinutes, tradingWeeks, iso, DAY } from '../supabase/functions/_shared/time.js';
import { decode, encode, merge } from '../supabase/functions/_shared/codec.js';
import { createOanda } from '../supabase/functions/_shared/oanda.js';
import { scan } from '../supabase/functions/_shared/scan.js';

const M = (s) => minuteOf(s);
const row = (m, bid, spread = 2) => [m, bid, bid, bid, bid, bid + spread, bid + spread, bid + spread, bid + spread, 1];

test('market hours follow New York through daylight saving', () => {
  assert.equal(isMarketOpen(M('2026-01-09T21:59:00Z')), true);
  assert.equal(isMarketOpen(M('2026-01-09T22:00:00Z')), false);
  assert.equal(isMarketOpen(M('2026-07-10T20:59:00Z')), true);
  assert.equal(isMarketOpen(M('2026-07-10T21:00:00Z')), false);
  assert.equal(isMarketOpen(M('2026-07-11T12:00:00Z')), false);
  assert.equal(isMarketOpen(M('2026-01-11T22:04:00Z')), false);
  assert.equal(isMarketOpen(M('2026-01-11T22:05:00Z')), true);
  assert.equal(openMinutes(dayFromString('2026-07-11')), 0);
});
test('London hour shifts in summer', () => {
  assert.equal(londonHour(M('2026-01-05T12:00:00Z')), 12);
  assert.equal(londonHour(M('2026-07-06T12:00:00Z')), 13);
});
test('trading weeks do not overlap and handle clock changes', () => {
  const w = tradingWeeks(M('2026-03-01T00:00:00Z'), M('2026-03-28T00:00:00Z'));
  assert.deepEqual(w.map((x) => [iso(x.from), iso(x.to)]), [
    ['2026-03-01T22:00:00.000Z', '2026-03-06T22:00:00.000Z'],
    ['2026-03-08T21:00:00.000Z', '2026-03-13T21:00:00.000Z'],
    ['2026-03-15T21:00:00.000Z', '2026-03-20T21:00:00.000Z'],
    ['2026-03-22T21:00:00.000Z', '2026-03-27T21:00:00.000Z']]);
});
test('days are described honestly', () => {
  const day = dayFromString('2026-12-16'), s = day * DAY, base = { day, syncedFrom: s, syncedTo: s + DAY, now: s + 5 * DAY };
  assert.equal(classifyDay({ ...base, n: 1400 }), 'usable');
  assert.equal(classifyDay({ ...base, n: 300 }), 'thin');
  assert.equal(classifyDay({ ...base, n: 0 }), 'no_quotes');
  assert.equal(classifyDay({ ...base, n: 1400, syncedTo: s + 1000 }), 'partial');
  assert.equal(classifyDay({ ...base, n: 0, syncedFrom: s + 2 * DAY, syncedTo: s + 3 * DAY }), 'not_downloaded');
  assert.equal(classifyDay({ ...base, n: 0, day: day + 3, syncedTo: s + 9 * DAY, now: s + 9 * DAY }), 'closed');
});
test('stale prices are noticed, weekends are not called stale', () => {
  const wed = M('2026-12-16T12:00:00Z');
  assert.equal(freshness({ lastCandle: wed - 2, now: wed }), 'fresh');
  assert.equal(freshness({ lastCandle: wed - 60, now: wed }), 'stale');
  assert.equal(freshness({ lastCandle: M('2026-12-18T21:59:00Z'), now: M('2026-12-19T12:00:00Z') }), 'closed');
  assert.equal(freshness({ lastCandle: M('2026-12-18T21:59:00Z'), now: M('2026-12-20T22:10:00Z') }), 'fresh');
  assert.equal(freshness({ lastCandle: null, now: wed }), 'no_data');
});

test('candle storage is lossless and compact', async () => {
  let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const rows = []; let b = 108123;
  for (let i = 0; i < 1440; i++) {
    if (rnd(20) === 0) continue;
    const o = b, c = o + rnd(21) - 10, s1 = 12 + rnd(5), s2 = 12 + rnd(5);
    rows.push([29000000 + i, o, Math.max(o, c) + rnd(6), Math.min(o, c) - rnd(6), c, o + s1, Math.max(o, c) + 20 + rnd(6), Math.min(o, c) + 5, c + s2, rnd(200)]);
    b = c;
  }
  const text = await encode(rows);
  assert.deepEqual(await decode(text), rows);
  console.log(`# ${rows.length} candles -> ${text.length} bytes`);
  assert.ok(text.length < rows.length * 14);
  assert.deepEqual(await decode(await encode([])), []);
});
test('merging the same download twice changes nothing', () => {
  const a = [row(1, 100), row(2, 101)];
  assert.deepEqual(merge(a, a), { rows: a, added: 0, duplicate: 2, revised: 0 });
  const m = merge(a, [row(2, 105), row(0, 99)]);
  assert.deepEqual([m.added, m.revised, m.rows.map((r) => r[0])], [1, 1, [0, 1, 2]]);
});

const TOKEN = `${'0a'.repeat(16)}-${'1b'.repeat(16)}`, ACC = '001-004-1234567-001';
const client = (handler, extra = {}) => createOanda({ token: TOKEN, sleep: async () => {}, fetchImpl: handler, ...extra });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
test('the broker client can only read prices', async () => {
  const seen = [];
  const o = client(async (url, init) => { seen.push([init.method, new URL(url).pathname]); return json({ accounts: [{ id: ACC }], instruments: [{ name: 'EUR_USD', type: 'CURRENCY', displayPrecision: 5 }, { name: 'XAU_USD', type: 'METAL', displayPrecision: 3 }], candles: [] }); });
  assert.deepEqual(await o.instruments(), [{ name: 'EUR_USD', precision: 5 }]);
  await o.candles('EUR_USD', 5, 10, 20);
  await o.recent('EUR_USD', 5, 10);
  assert.deepEqual((await o.markets()).map((x) => x.name), ['XAU_USD']);
  await assert.rejects(o.candles('EUR_USD/../../accounts/x/orders', 5, 10, 20), /Blocked/);
  await assert.rejects(o.recent('EUR_USD/../../accounts/x/orders', 5, 10), /Blocked/);
  assert.ok(seen.every(([, path]) => /^\/v3\/(accounts(\/[^/]+\/instruments)?|instruments\/EUR_USD\/candles)$/.test(path)));
  assert.ok(seen.every(([m]) => m === 'GET'));
  assert.deepEqual(Object.keys(o).sort(), ['candles', 'instruments', 'markets', 'recent']);
});
test('a key for another service is never sent to the broker', () => {
  const never = () => { throw new Error('sent'); };
  assert.throws(() => client(never, { token: 'sk-proj-abc' }), (e) => /OpenAI/.test(e.message) && !/abc/.test(e.message));
  assert.throws(() => client(never, { token: 'something-else' }), (e) => /not in OANDA/.test(e.message) && !/something/.test(e.message));
});
test('errors never contain the token or account number', async () => {
  const o = client(async () => json({ errorMessage: `bad ${TOKEN} for ${ACC}` }, 400), { accountId: ACC });
  await assert.rejects(o.instruments(), (e) => !e.message.includes(TOKEN) && !e.message.includes(ACC) && /400/.test(e.message));
});
test('temporary failures retry, a rejected token does not', async () => {
  let n = 0;
  await client(async () => (++n < 3 ? json({}, 503) : json({ candles: [] }))).candles('EUR_USD', 5, 0, 5);
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(client(async () => { n++; return json({ errorMessage: 'no' }, 401); }).candles('EUR_USD', 5, 0, 5), (e) => e.isAuth);
  assert.equal(n, 1);
});
test('unfinished minutes are not stored and prices convert exactly', async () => {
  const side = (p) => ({ o: p, h: p, l: p, c: p });
  const o = client(async () => json({ candles: [
    { time: '600.000000000', complete: true, volume: 3, bid: side('1.08'), ask: side('1.08012') },
    { time: '660.000000000', complete: false, volume: 1, bid: side('1.09'), ask: side('1.09') }] }));
  assert.deepEqual(await o.candles('EUR_USD', 5, 10, 12), { rows: [[10, 108000, 108000, 108000, 108000, 108012, 108012, 108012, 108012, 3]], firstIncomplete: 11 });
  await assert.rejects(client(async () => json({ candles: [{ time: '600', complete: true, volume: 1, bid: side('1.123456'), ask: side('1.2') }] })).candles('EUR_USD', 5, 10, 12), /decimals/);
});

// Bids rise 20 points a minute for five minutes, then the path given by `after`. Spread is 2 points.
const rising = (after, start = 1000) => [0, 20, 40, 60, 80, 100, ...after].map((d, i) => row(start + i, 100000 + d));
test('scan arithmetic matches a hand calculation', () => {
  const r = scan(rising([100, 130])).results[0]; // signal at minute 5, enter minute 6, leave minute 7
  const bp = 1e4 / 100101;
  assert.equal(r.tests, 1);
  assert.ok(Math.abs(r.follow_bp - 28 * bp) < 1e-9);     // buy 100102, sell 100130
  assert.ok(Math.abs(r.reverse_bp - -32 * bp) < 1e-9);   // sell 100100, buy back 100132
  assert.ok(Math.abs(r.gross_bp - 30 * bp) < 1e-9);
  assert.ok(Math.abs(r.follow_2x_bp - 26 * bp) < 1e-9);
  assert.ok(Math.abs(r.reverse_2x_bp - -34 * bp) < 1e-9);
});
test('falling moves are mirrored', () => {
  const r = scan(rising([100, 130]).map((x) => [x[0], ...x.slice(1, 9).map((p) => 200000 - p), 1]).map((x) => [x[0], ...x.slice(5, 9), ...x.slice(1, 5), 1])).results[0];
  assert.equal(r.tests, 1); assert.ok(r.follow_bp > 0 && r.reverse_bp < 0);
});
test('gaps, small moves and wide spreads are rejected', () => {
  assert.equal(scan(rising([100, 130])).results[1].tests, 0); // not enough minutes for a 5-minute exit
  const gap = rising([100, 130]); gap[7][0]++;
  assert.equal(scan(gap).results[0].tests, 0);
  const wide = rising([100, 130]).map((r) => row(r[0], r[1], 40));
  assert.equal(scan(wide).results[0].tests, 0);
  const small = rising([100, 130]).map((r) => row(r[0], r[1] + 900000));
  assert.equal(scan(small).results[0].tests, 0);
});
test('examples never overlap', () => {
  const rows = Array.from({ length: 60 }, (_, i) => row(1000 + i, 100000 + i * 20));
  assert.equal(scan(rows).results[1].tests, 9); // each uses six minutes: 5, 11, ... 53
});
test('session totals count every minute exactly once', () => {
  const start = M('2026-12-16T06:00:00Z');
  const rows = Array.from({ length: 180 }, (_, i) => row(start + i, 100000, i < 60 ? 10 : 20));
  const s = scan(rows).sessions;
  assert.equal(s.reduce((a, b) => a + b.minutes, 0), 180);
  assert.deepEqual(s.slice(0, 2).map((b) => b.minutes), [60, 120]);
  assert.ok(Math.abs(s[0].avg_spread_bp - 1) < 0.01 && Math.abs(s[1].avg_spread_bp - 2) < 0.01);
});

test('other markets are listed with overnight rates, using only the allowed read-only paths and no account number', async () => {
  const seen = [], list = [{ name: 'EUR_USD', type: 'CURRENCY', displayPrecision: 5 }, { name: 'XAU_USD', displayName: 'Gold', type: 'METAL', marginRate: '0.05', minimumTradeSize: '1', tags: [{ type: 'ASSET_CLASS', name: 'METAL' }],
    financing: { longRate: '-0.06', shortRate: '0.01', financingDaysOfWeek: [{ dayOfWeek: 'MONDAY', daysCharged: 1 }, { dayOfWeek: 'WEDNESDAY', daysCharged: 3 }] } }];
  const o = createOanda({ token: 't', baseUrl: 'http://x', fetchImpl: async (u, i) => { seen.push(i.method + ' ' + new URL(u).pathname); return new Response(JSON.stringify(u.includes('/instruments') ? { instruments: list } : { accounts: [{ id: '001-004-7654321-001' }] })); } });
  const got = await o.markets();
  assert.deepEqual(got, [{ name: 'XAU_USD', title: 'Gold', type: 'METAL', group: 'METAL', long: -0.06, short: 0.01, days: 4, margin: 0.05, smallest: 1 }]);
  assert.deepEqual(seen, ['GET /v3/accounts', 'GET /v3/accounts/001-004-7654321-001/instruments']); assert.doesNotMatch(JSON.stringify(got), /7654321/);
});
