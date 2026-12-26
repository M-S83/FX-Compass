// Runs recorded experiments on stored hourly prices. Has no broker access. Only the exploration years are ever loaded.
import { createStore } from '../_shared/store.js';
import { decode } from '../_shared/codec.js';
import { judge } from '../_shared/judge.js';
import { PLAN, stretchTest } from '../_shared/stretch.js';

const EXPERIMENTS = { [PLAN.id]: { plan: PLAN, run: stretchTest } };
const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const minute = (d) => Date.parse(d + 'T00:00:00Z') / 60000;
const sort = (x) => (Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
const same = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b));

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const { call, verifyKey } = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { experiment, task, instrument } = await req.json();
    const found = EXPERIMENTS[experiment];
    if (!found) return reply(400, { error: 'Unknown experiment' });
    const { plan, run } = found;
    const [saved] = await call(`experiments?id=eq.${plan.id}&select=plan,verdict`);
    if (!saved || !same(saved.plan, plan)) return reply(409, { error: 'The recorded plan does not match the code' });
    if (saved.verdict) return reply(200, { verdict: 'already recorded' });

    if (task === 'explore') {
      if (!plan.pairs.includes(instrument)) return reply(400, { error: 'Not in the plan' });
      const a = minute(plan.explore[0]) - 21 * 1440, b = minute(plan.explore[1]), rows = []; // three weeks of warm-up
      const stored = await call(`hour_history?instrument=eq.${instrument}&start=gte.2018-07-01&start=lt.${plan.explore[1]}&select=data&order=start`);
      if (stored.length !== 11) return reply(409, { error: 'History is incomplete' });
      for (const h of stored) for (const r of await decode(h.data)) if (r[0] >= a && r[0] < b) rows.push(r);
      await call('experiment_pairs', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { experiment: plan.id, instrument, hours: rows.length, result: run(rows) } });
      return reply(200, { instrument, hours: rows.length });
    }
    if (task === 'judge') {
      const rows = await call(`experiment_pairs?experiment=eq.${plan.id}&select=instrument,result&order=instrument`);
      if (rows.length !== plan.pairs.length) return reply(409, { error: `Only ${rows.length} of ${plan.pairs.length} pairs are done` });
      const verdict = judge(Object.fromEntries(rows.map((r) => [r.instrument, r.result])), plan);
      await call(`experiments?id=eq.${plan.id}&verdict=is.null`, { method: 'PATCH', body: { verdict, judged_at: new Date().toISOString() } });
      return reply(200, { passed: verdict.filter((v) => v.passed).length, of: verdict.length });
    }
    return reply(400, { error: 'Unknown task' });
  } catch (e) {
    console.error('experiment error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});
