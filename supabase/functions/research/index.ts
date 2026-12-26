// Downloads price history for research. Separate from the collector so research cannot disturb collection.
// Round one's calculation lives in _shared/trend.js; its verdict is final and stored in the database.
import { createOanda } from '../_shared/oanda.js';
import { createStore } from '../_shared/store.js';
import { encode } from '../_shared/codec.js';

const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const minute = (d) => Date.parse(d + 'T00:00:00Z') / 60000;
const END = '2026-12-26';
const hours = [['2018-07-01', '2019-01-01']];
for (let y = 2019; y <= 2026; y++) hours.push([`${y}-01-01`, `${y}-07-01`], [`${y}-07-01`, y === 2026 ? END : `${y + 1}-01-01`]);
const TASKS = {
  history: { table: 'hour_history', step: 60, blocks: hours },
  daily: { table: 'day_history', step: 1440, blocks: [['2005-01-01', '2014-01-01'], ['2014-01-01', '2024-01-01'], ['2024-01-01', END]] },
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const { call, verifyKey } = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { task, instruments } = await req.json();
    const oanda = createOanda({ token: (env('OANDA_TOKEN') ?? env('FX'))?.trim(), accountId: env('OANDA_ACCOUNT_ID'), env: env('OANDA_ENV') ?? 'live', baseUrl: env('FX_TEST_OANDA_URL') });
    if (task === 'fees') return reply(200, Object.fromEntries((await oanda.instruments()).map((i) => [i.name, i.fee ?? null])));
    if (task === 'markets') return reply(200, await oanda.markets());
    const job = TASKS[task];
    if (!job || !Array.isArray(instruments)) return reply(400, { error: 'Unknown task' });
    const done = {};
    for (const name of instruments) {
      const [known] = await call(`instruments?name=eq.${encodeURIComponent(name)}&select=precision`);
      if (!known) return reply(400, { error: 'Unknown pair' });
      const have = new Set((await call(`${job.table}?instrument=eq.${name}&select=start`)).map((r) => r.start));
      done[name] = 0;
      for (const [from, to] of job.blocks.filter(([f]) => !have.has(f))) {
        const { rows } = await oanda.candles(name, known.precision, minute(from), minute(to), job.step);
        if (!rows.length) continue;
        await call(job.table, { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { instrument: name, start: from, n: rows.length, precision: known.precision, data: await encode(rows) } });
        done[name] += rows.length;
      }
    }
    return reply(200, done);
  } catch (e) {
    console.error('research error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});
