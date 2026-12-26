import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { jwt } from './jwt.js';
import { createStore } from '../../supabase/functions/_shared/store.js';
import { createOanda } from '../../supabase/functions/_shared/oanda.js';
import { backfill, collectLatest, scanWeeks } from '../../supabase/functions/_shared/collector.js';
import { decode } from '../../supabase/functions/_shared/codec.js';
import { isMarketOpen } from '../../supabase/functions/_shared/time.js';

const sql = (q) => execFileSync('psql', [process.env.DB, '-Atc', q], { encoding: 'utf8' }).trim();
const REST = process.env.FX_REST_URL, OWNER = '11111111-1111-1111-1111-111111111111', OTHER = '22222222-2222-2222-2222-222222222222';
const PAIRS = ['EUR_USD', 'GBP_USD', 'USD_JPY', 'NZD_HKD'];
let fault = () => null, clock = Date.now();
const methods = new Set();

// Deterministic prices, so any minute can be recomputed and compared with what was stored.
const priceAt = (pair, m) => { const k = PAIRS.indexOf(pair) + 1; return 100000 * k + Math.round(300 * Math.sin(m / (17 + k)) + 120 * Math.sin(m / 5)); };
const quoted = (pair, m) => isMarketOpen(m) && !(pair === 'NZD_HKD' && m % 3 === 0);
const broker = createServer((req, res) => {
  methods.add(req.method);
  const url = new URL(req.url, 'http://x'), pair = url.pathname.split('/')[3];
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== 'Bearer test-token-not-real') return send(401, { errorMessage: 'Insufficient authorization' });
  const f = fault(url, pair); if (f) return send(f, { errorMessage: 'broken for 001-004-1234567-001 test-token-not-real' });
  if (url.pathname === '/v3/accounts') return send(200, { accounts: [{ id: '001-004-1234567-001' }] });
  if (url.pathname.endsWith('/instruments')) return send(200, { instruments: PAIRS.map((name) => ({ name, type: 'CURRENCY', displayPrecision: name.endsWith('JPY') ? 3 : 5 })) });
  const from = url.searchParams.get('from') / 60, to = url.searchParams.get('to') / 60, dp = pair.endsWith('JPY') ? 3 : 5;
  if (to - from > 5000) return send(400, { errorMessage: 'too many candles' });
  const candles = [], nowMin = Math.floor(clock / 60000);
  for (let m = from; m < to && m <= nowMin; m++) if (quoted(pair, m)) {
    const p = priceAt(pair, m), s = (x) => (x / 10 ** dp).toFixed(dp), side = (x) => ({ o: s(x), h: s(x + 2), l: s(x - 2), c: s(x) });
    candles.push({ time: `${m * 60}.000000000`, complete: m < nowMin, volume: 5, bid: side(p), ask: side(p + 3) });
  }
  send(200, { candles });
});
const store = createStore({ url: REST, key: process.env.SERVICE });
const oanda = () => createOanda({ token: 'test-token-not-real', baseUrl: 'http://127.0.0.1:55434', sleep: async () => {} });
const setClock = (s) => { clock = Date.parse(s); return clock; };
const latest = (s = store) => collectLatest({ store: s, oanda: oanda(), now: clock });
const fill = (days = 20, s = store) => backfill({ store: s, oanda: oanda(), now: clock, days });
const minutes = () => Number(sql('select coalesce(sum(n),0) from candle_days'));
async function verifyArchive() {
  for (const p of PAIRS) {
    const [a, b] = sql(`select synced_from, synced_to from instruments where name='${p}'`).split('|').map(Number);
    const rows = [];
    for (const d of await store.getDays(p, '2000-01-01', '2100-01-01')) rows.push(...await decode(d.data));
    const want = []; for (let m = a; m < b; m++) if (quoted(p, m)) want.push(m);
    assert.deepEqual(rows.map((r) => r[0]), want, `${p} minutes`);
    assert.ok(rows.every((r) => r[4] === priceAt(p, r[0]) && r[8] === r[4] + 3), `${p} prices`);
  }
}
before(() => { sql(`insert into auth.users values ('${OWNER}'),('${OTHER}'); insert into owners values ('${OWNER}')`); return new Promise((r) => broker.listen(55434, '127.0.0.1', r)); });
after(() => new Promise((r) => { broker.closeAllConnections(); broker.close(r); }));

test('first collection stores every pair, and repeating it adds nothing', async () => {
  setClock('2026-12-16T12:00:30Z');
  const a = await latest();
  assert.deepEqual([a.status, a.ok, a.failed], ['ok', 4, 0]); assert.ok(a.added > 4000);
  const before = minutes(), b = await latest();
  assert.equal(b.added, 0); assert.ok(b.duplicate > 0); assert.equal(minutes(), before);
  await verifyArchive();
});
test('one failing pair does not stop the others, and catches up later', async () => {
  setClock('2026-12-16T13:00:30Z');
  fault = (u, p) => (p === 'GBP_USD' ? 500 : null);
  const r = await latest();
  assert.deepEqual([r.status, r.ok, r.failed], ['partial', 3, 1]);
  assert.match(sql(`select last_error from instruments where name='GBP_USD'`), /500/);
  fault = () => null; setClock('2026-12-16T13:05:30Z');
  assert.equal((await latest()).status, 'ok');
  assert.equal(sql(`select failures, last_error is null from instruments where name='GBP_USD'`), '0|t');
  await verifyArchive();
});
test('a rejected token fails visibly without hammering the broker', async () => {
  let calls = 0; fault = () => { calls++; return 401; };
  const r = await latest(); fault = () => null;
  assert.equal(r.status, 'failed'); assert.equal(calls, 1);
  assert.doesNotMatch(sql('select fatal from runs order by id desc limit 1'), /test-token|1234567/);
});
test('a failed database write loses nothing', async () => {
  setClock('2026-12-16T15:00:30Z');
  let n = 0;
  const flaky = { ...store, saveDay: async (d) => { if (++n % 2) throw new Error('write failed'); return store.saveDay(d); } };
  const r = await latest(flaky); assert.ok(r.failed > 0);
  await verifyArchive();                 // the bookmark never ran ahead of the prices
  assert.equal((await latest()).status, 'ok'); await verifyArchive();
});
test('a crash after saving but before the bookmark is harmless', async () => {
  setClock('2026-12-16T16:00:30Z');
  await latest({ ...store, advance: async () => { throw new Error('crashed'); } });
  const saved = minutes(), r = await latest();
  assert.equal(r.added, 0); assert.equal(minutes(), saved); await verifyArchive();
});
test('two writers on the same day cannot overwrite each other', async () => {
  const [a, b] = await Promise.all([fill(1), latest()]);
  assert.ok(!a.failed && !b.failed); await verifyArchive();
  const day = await store.getDay('EUR_USD', '2026-12-16');
  assert.equal(await store.saveDay({ instrument: 'EUR_USD', day: '2026-12-16', expected: day.version - 1, n: 1, first: new Date(), last: new Date(), precision: 5, data: 'x' }), false);
});
test('a second run is refused while one is active; an interrupted one is recorded', async () => {
  const h = crypto.randomUUID(); await store.lease('latest', h, 60);
  assert.deepEqual(await latest(), { skipped: 'already running' });
  await store.release('latest', h);
  await store.startRun('latest'); await latest();
  assert.equal(sql(`select count(*) from runs where status='interrupted'`), '1');
});
test('a ten-day outage is repaired automatically', async () => {
  setClock('2026-12-26T12:00:30Z');
  for (let i = 0; i < 4; i++) await latest();
  assert.equal(sql(`select count(distinct synced_to) from instruments`), '1'); await verifyArchive();
});
test('backfill reaches its goal and then stops', async () => {
  let r, n = 0; do { r = await fill(); n++; } while (!r.skipped && n < 30);
  assert.equal(r.skipped, 'nothing to do'); await verifyArchive();
  assert.equal(sql(`select to_timestamp(max(synced_from)*60) at time zone 'utc' from instruments`), '2026-12-06 00:00:00');
});
test('scans save pair by pair, resume after interruption, never repeat', async () => {
  let n = 0;
  await scanWeeks({ store: { ...store, saveScanResult: async (...a) => { if (++n > 2) throw new Error('closed'); return store.saveScanResult(...a); } }, now: clock });
  assert.equal(sql('select count(*) from scan_pairs'), '2');
  const first = sql('select scan_id, instrument, saved_at from scan_pairs order by 1,2');
  let r; do r = await scanWeeks({ store, now: clock }); while (!r.skipped);
  assert.ok(sql('select scan_id, instrument, saved_at from scan_pairs order by saved_at limit 2').split('\n').sort().join('\n') === first);
  assert.equal(sql('select count(*) from scans'), '3');           // Dec 6-11, 13-18, 20-25
  assert.equal(sql('select count(*) from scan_pairs'), '12'); assert.equal(sql('select count(*) from scan_results'), '36');
  assert.ok(Number(sql('select sum(tests) from scan_results')) > 0);
  const [s] = sql('select id from scans limit 1').split('\n');
  assert.equal(await store.saveScanResult(Number(s), 'EUR_USD', { minutes: 1, results: [] }), false);
});
test('the deployed function: refuses strangers, runs with the key', async () => {
  const post = (task, key) => fetch('http://127.0.0.1:8000/', { method: 'POST', headers: key ? { 'x-collector-key': key } : {}, body: JSON.stringify({ task }) });
  assert.equal((await post('latest')).status, 401); assert.equal((await post('latest', 'wrong')).status, 401);
  sql(`update settings set function_url='http://fn'`); sql(`select invoke_collector('latest')`);
  const key = sql(`select headers->>'x-collector-key' from net.sent limit 1`); assert.equal(key.length, 64);
  clock = Date.now();
  const r = await post('latest', key); assert.equal(r.status, 200);
  const body = await r.json(); assert.ok(['ok', 'partial'].includes(body.status) || body.skipped, JSON.stringify(body));
  assert.equal((await post('order', key)).status, 400);
});
test('only the owner can read, and nobody signed in can write', async () => {
  const as = (path, sub, init = {}) => fetch(`${REST}/${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(sub ? { Authorization: `Bearer ${jwt('authenticated', sub)}` } : {}) } });
  const mine = await (await as('rpc/dashboard', OWNER)).json();
  assert.equal(mine.instruments.length, 4); assert.equal(mine.scans.length >= 3, true); assert.ok(mine.last_ok);
  const theirs = await (await as('rpc/dashboard', OTHER)).json();
  assert.deepEqual([theirs.instruments, theirs.scans, theirs.runs, theirs.archive.minutes], [[], [], [], 0]);
  assert.equal((await as('rpc/dashboard')).status, 401);
  for (const t of ['candle_days', 'runs', 'scans', 'notes', 'instruments']) {
    assert.equal((await as(t)).status, 401, `${t} anonymous`);
    assert.deepEqual(await (await as(t, OTHER)).json(), [], `${t} other user`);
  }
  for (const t of ['owners', 'settings', 'leases']) assert.equal((await as(t, OWNER)).status, 403, t);
  assert.equal((await as('notes', OWNER, { method: 'POST', body: '{"title":"x","body":"y"}' })).status, 403);
  for (const f of ['invoke_collector', 'verify_collector_key', 'save_candle_day', 'record_failure', 'take_lease']) {
    const args = { invoke_collector: { p_task: 'x' }, verify_collector_key: { p_key: 'x' }, record_failure: { p_instrument: 'EUR_USD', p_error: 'x' }, take_lease: { p_name: 'x', p_holder: OWNER, p_seconds: 1 }, save_candle_day: { p_instrument: 'EUR_USD', p_day: '2026-01-01', p_expected: 0, p_n: 1, p_first: '2026-01-01', p_last: '2026-01-01', p_precision: 5, p_data: 'x' } }[f];
    assert.equal((await as(`rpc/${f}`, OWNER, { method: 'POST', body: JSON.stringify(args) })).status, 403, f);
  }
});
test('the broker only ever received GET requests', () => assert.deepEqual([...methods], ['GET']));
