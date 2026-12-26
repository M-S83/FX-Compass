import { createOanda } from '../_shared/oanda.js';
import { createStore } from '../_shared/store.js';
import { backfill, collectLatest, scanWeeks } from '../_shared/collector.js';

const env = (k) => Deno.env.get(k);
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  try {
    const store = createStore({ url: env('FX_REST_URL') ?? `${env('SUPABASE_URL')}/rest/v1`, key: env('SUPABASE_SERVICE_ROLE_KEY') });
    const key = req.headers.get('x-collector-key');
    if (!key || (await store.verifyKey(key)) !== true) return reply(401, { error: 'Not allowed' });
    const { task } = await req.json();
    const now = Date.now();
    if (task === 'scan') return reply(200, await scanWeeks({ store, now }));
    if (task !== 'latest' && task !== 'backfill') return reply(400, { error: 'Unknown task' });
    // A missing token is reported as a failed run on the dashboard rather than vanishing in a log.
    let oanda;
    try {
      oanda = createOanda({ token: (env('OANDA_TOKEN') ?? env('FX'))?.trim(), accountId: env('OANDA_ACCOUNT_ID'), env: env('OANDA_ENV') ?? 'live', baseUrl: env('FX_TEST_OANDA_URL') });
    } catch (e) {
      const fail = () => Promise.reject(e);
      oanda = { instruments: fail, candles: fail };
    }
    if (task === 'latest') return reply(200, await collectLatest({ store, oanda, now }));
    return reply(200, await backfill({ store, oanda, now, days: (await store.settings()).backfill_days }));
  } catch (e) {
    console.error('collector error:', e.name);
    return reply(500, { error: 'Collector failed' });
  }
});
