// Runs written-down experiments on hourly history. Separate from the collector so research cannot disturb collection.
import { createOanda } from '../_shared/oanda.js';
import { createStore } from '../_shared/store.js';
import { decode, encode } from '../_shared/codec.js';
import { PLAN, judge, trendTest } from '../_shared/trend.js';

const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const minute = (d) => Date.parse(d + 'T00:00:00Z') / 60000;
const halves = [];
for (let y = 2018; y <= 2026; y++) halves.push([`${y}-01-01`, `${y}-07-01`], [`${y}-07-01`, y === 2026 ? PLAN.locked[1] : `${y + 1}-01-01`]);

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const { call, verifyKey } = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { task, instrument } = await req.json();
    if (task !== 'judge' && !PLAN.pairs.includes(instrument)) return reply(400, { error: 'Not in the plan' });
    const quiet = 'resolution=ignore-duplicates';

    if (task === 'history') {
      const oanda = createOanda({ token: (env('OANDA_TOKEN') ?? env('FX'))?.trim(), accountId: env('OANDA_ACCOUNT_ID'), env: env('OANDA_ENV') ?? 'live', baseUrl: env('FX_TEST_OANDA_URL') });
      const [{ precision }] = await call(`instruments?name=eq.${instrument}&select=precision`);
      const have = new Set((await call(`hour_history?instrument=eq.${instrument}&select=start`)).map((r) => r.start));
      let added = 0;
      for (const [from, to] of halves.slice(1).filter(([f]) => !have.has(f))) {
        const { rows } = await oanda.candles(instrument, precision, minute(from), minute(to), 60);
        if (!rows.length) continue;
        await call('hour_history', { method: 'POST', prefer: quiet, body: { instrument, start: from, n: rows.length, precision, data: await encode(rows) } });
        added += rows.length;
      }
      return reply(200, { instrument, added });
    }

    // The plan must already be on record, and only the exploration years are ever loaded here.
    const [saved] = await call(`experiments?id=eq.${PLAN.id}&select=plan,verdict`);
    if (!saved || JSON.stringify(sort(saved.plan)) !== JSON.stringify(sort(PLAN))) return reply(409, { error: 'The recorded plan does not match the code' });
    if (task === 'explore') {
      const stored = await call(`hour_history?instrument=eq.${instrument}&start=lt.${PLAN.explore[1]}&select=start,data&order=start`);
      if (stored.length !== halves.filter(([f]) => f > '2018-01-01' && f < PLAN.explore[1]).length) return reply(409, { error: 'History is incomplete' });
      const a = minute(PLAN.explore[0]) - 14 * 1440, b = minute(PLAN.explore[1]), rows = []; // two weeks of warm-up
      for (const h of stored) for (const r of await decode(h.data)) if (r[0] >= a && r[0] < b) rows.push(r);
      await call('experiment_pairs', { method: 'POST', prefer: quiet, body: { experiment: PLAN.id, instrument, hours: rows.length, result: trendTest(rows) } });
      return reply(200, { instrument, hours: rows.length });
    }
    if (task === 'judge') {
      if (saved.verdict) return reply(200, { verdict: 'already recorded' });
      const rows = await call(`experiment_pairs?experiment=eq.${PLAN.id}&select=instrument,result&order=instrument`);
      if (rows.length !== PLAN.pairs.length) return reply(409, { error: `Only ${rows.length} of ${PLAN.pairs.length} pairs are done` });
      const verdict = judge(Object.fromEntries(rows.map((r) => [r.instrument, r.result])));
      await call(`experiments?id=eq.${PLAN.id}&verdict=is.null`, { method: 'PATCH', body: { verdict, judged_at: new Date().toISOString() } });
      return reply(200, { passed: verdict.filter((v) => v.passed).length, of: verdict.length });
    }
    return reply(400, { error: 'Unknown task' });
  } catch (e) {
    console.error('research error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});

function sort(x) {
  if (Array.isArray(x)) return x.map(sort);
  return x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
}
