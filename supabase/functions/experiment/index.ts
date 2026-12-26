// Runs recorded experiments on stored hourly prices. Has no broker access. Only the exploration years are ever loaded.
import { createStore } from '../_shared/store.js';
import { decode } from '../_shared/codec.js';
import { judge } from '../_shared/judge.js';
import { PLAN as STRETCH, stretchTest } from '../_shared/stretch.js';
import { PLAN as STRENGTH, strengthJudge, strengthTest, weekly } from '../_shared/strength.js';

const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const minute = (d) => Date.parse(d + 'T00:00:00Z') / 60000;
const sort = (x) => (Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x);
const same = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b));
// warmup: days before the first year that may be read; blocks: how many saved history blocks must be present
const EXPERIMENTS = {
  [STRETCH.id]: { plan: STRETCH, table: 'hour_history', since: '2018-07-01', blocks: 11, warmup: 21, run: stretchTest, judge: (pairs) => judge(pairs, STRETCH) },
  [STRENGTH.id]: { plan: STRENGTH, table: 'day_history', since: '2005-01-01', blocks: 2, warmup: 365, run: weekly, judge: async (pairs, call) => {
    const rates = {}; // one currency at a time: the database returns at most 1,000 rows per request
    for (const c of STRENGTH.currencies) {
      const list = await call(`interest_rates?currency=eq.${c}&month=lt.${STRENGTH.explore[1]}&select=month,rate&order=month`);
      if (list.length < 225 || list.at(-1).month !== '2023-12-01') throw new Error(`Interest rates for ${c} are incomplete`);
      rates[c] = list.map((r) => [minute(r.month), Number(r.rate)]);
    }
    return strengthJudge(strengthTest(pairs, rates));
  } },
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const { call, verifyKey } = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { experiment, task, instrument } = await req.json();
    const found = EXPERIMENTS[experiment];
    if (!found) return reply(400, { error: 'Unknown experiment' });
    const { plan, run, table, since, blocks, warmup } = found;
    const [saved] = await call(`experiments?id=eq.${plan.id}&select=plan,verdict`);
    if (!saved || !same(saved.plan, plan)) return reply(409, { error: 'The recorded plan does not match the code' });
    if (saved.verdict) return reply(200, { verdict: 'already recorded' });

    if (task === 'explore') {
      if (!plan.pairs.includes(instrument)) return reply(400, { error: 'Not in the plan' });
      const a = minute(plan.explore[0]) - warmup * 1440, b = minute(plan.explore[1]), rows = [];
      const stored = await call(`${table}?instrument=eq.${instrument}&start=gte.${since}&start=lt.${plan.explore[1]}&select=data&order=start`);
      if (stored.length !== blocks) return reply(409, { error: 'History is incomplete' });
      for (const h of stored) for (const r of await decode(h.data)) if (r[0] >= a && r[0] < b) rows.push(r);
      await call('experiment_pairs', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { experiment: plan.id, instrument, hours: rows.length, result: run(rows) } });
      return reply(200, { instrument, hours: rows.length });
    }
    if (task === 'judge') {
      const rows = await call(`experiment_pairs?experiment=eq.${plan.id}&select=instrument,result&order=instrument`);
      if (rows.length !== plan.pairs.length) return reply(409, { error: `Only ${rows.length} of ${plan.pairs.length} pairs are done` });
      const verdict = await found.judge(Object.fromEntries(rows.map((r) => [r.instrument, r.result])), call);
      await call(`experiments?id=eq.${plan.id}&verdict=is.null`, { method: 'PATCH', body: { verdict, judged_at: new Date().toISOString() } });
      return reply(200, { passed: verdict.filter((v) => v.passed).length, of: verdict.length });
    }
    return reply(400, { error: 'Unknown task' });
  } catch (e) {
    console.error('experiment error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});
