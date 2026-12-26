// Runs the recorded test of the daily fix pattern on past prices. Reads prices only; it has no way to place an order.
import { createOanda } from '../_shared/oanda.js';
import { createStore } from '../_shared/store.js';
import { PLAN, quotes, verdict } from '../_shared/fix.js';

const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sort = (x) => (Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
const same = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b));

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const store = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await store.verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { task, month } = await req.json();
    const [saved] = await store.call(`experiments?id=eq.${PLAN.id}&select=plan,verdict`);
    if (!saved || !same(saved.plan, PLAN)) return reply(409, { error: 'The recorded plan does not match the code' });
    if (saved.verdict) return reply(200, { verdict: 'already recorded' });
    if (task === 'month') {
      if (!PLAN.months.includes(month)) return reply(400, { error: 'Not in the plan' });
      const known = Object.fromEntries((await store.syncStates()).map((i) => [i.instrument, i.precision]));
      const oanda = createOanda({ token: (env('OANDA_TOKEN') ?? env('FX'))?.trim(), accountId: env('OANDA_ACCOUNT_ID'), env: env('OANDA_ENV') ?? 'live', baseUrl: env('FX_TEST_OANDA_URL') });
      const result = await quotes(oanda, known, month), found = Object.values(result).flatMap((d) => Object.values(d)).flat();
      await store.call('experiment_pairs', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { experiment: PLAN.id, instrument: month, hours: found.filter(Boolean).length, result } });
      return reply(200, { month, quotes: found.filter(Boolean).length, missing: found.filter((x) => !x).length });
    }
    if (task === 'judge') {
      const rows = await store.call(`experiment_pairs?experiment=eq.${PLAN.id}&select=instrument,result&order=instrument`);
      if (rows.length !== PLAN.months.length) return reply(409, { error: `Only ${rows.length} of ${PLAN.months.length} months are done` });
      const all = Object.fromEntries(PLAN.pairs.map((p) => [p, Object.assign({}, ...rows.map((r) => r.result[p]))])), outcome = verdict(all);
      await store.call(`experiments?id=eq.${PLAN.id}&verdict=is.null`, { method: 'PATCH', body: { verdict: outcome, judged_at: new Date().toISOString() } });
      return reply(200, { outcome: outcome.outcome });
    }
    return reply(400, { error: 'Unknown task' });
  } catch (e) {
    console.error('fixes error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});
