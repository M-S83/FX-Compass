// The live watcher. Reads prices and records pretend decisions. It has no way to place an order.
import { createOanda } from '../_shared/oanda.js';
import { createStore } from '../_shared/store.js';
import { watchMinute } from '../_shared/watcher.js';
import { PLAN, replay } from '../_shared/rules.js';
import { CHECK, verdict } from '../_shared/check.js';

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
    const { task, day } = await req.json();
    const oanda = () => createOanda({ token: (env('OANDA_TOKEN') ?? env('FX'))?.trim(), accountId: env('OANDA_ACCOUNT_ID'), env: env('OANDA_ENV') ?? 'live', baseUrl: env('FX_TEST_OANDA_URL') });

    if (task === 'watch') {
      const [saved] = await store.call(`watch_versions?id=eq.${PLAN.id}&select=plan`);
      if (!saved || !same(saved.plan, PLAN)) return reply(409, { error: 'The recorded rules do not match the code' });
      return reply(200, await watchMinute({ store, oanda: oanda() }));
    }
    // The same rules on past prices. The plan must be on record first, and the verdict is written once.
    if (task === 'check' || task === 'judge') {
      const [saved] = await store.call(`experiments?id=eq.${CHECK.id}&select=plan,verdict`);
      if (!saved || !same(saved.plan, CHECK)) return reply(409, { error: 'The recorded plan does not match the code' });
      if (saved.verdict) return reply(200, { verdict: 'already recorded' });
      if (task === 'check') {
        if (!CHECK.days.includes(day)) return reply(400, { error: 'Not in the plan' });
        const start = Date.parse(day + 'T00:00:00Z') / 60000, known = Object.fromEntries((await store.syncStates()).map((i) => [i.instrument, i.precision])), broker = oanda(), rows = {};
        await Promise.all(PLAN.pairs.map(async (p) => { rows[p] = (await broker.candles(p, known[p], start + 120, start + 22 * 60)).rows; }));
        const n = Object.values(rows).reduce((a, r) => a + r.length, 0);
        const signals = replay(rows, start, start + 1440).map(({ why, entry, exit, stop, target, close_by, ...s }) => s);
        await store.call('experiment_pairs', { method: 'POST', prefer: 'resolution=ignore-duplicates', body: { experiment: CHECK.id, instrument: day, hours: Math.round(n / 60), result: signals } });
        return reply(200, { day, minutes: n, signals: signals.length });
      }
      const days = await store.call(`experiment_pairs?experiment=eq.${CHECK.id}&select=instrument,result&order=instrument`);
      if (days.length !== CHECK.days.length) return reply(409, { error: `Only ${days.length} of ${CHECK.days.length} days are done` });
      const outcome = verdict(days.flatMap((d) => d.result.map((s) => ({ ...s, day: d.instrument }))));
      await store.call(`experiments?id=eq.${CHECK.id}&verdict=is.null`, { method: 'PATCH', body: { verdict: outcome, judged_at: new Date().toISOString() } });
      return reply(200, { passed: outcome.rules.filter((v) => v.passed).length, of: outcome.rules.length });
    }
    return reply(400, { error: 'Unknown task' });
  } catch (e) {
    console.error('watcher error:', e.name);
    return reply(500, { error: String(e.message).slice(0, 200) });
  }
});
