# FX Compass

A private forex research dashboard. It collects one-minute bid and ask candles from OANDA around the clock, keeps them
permanently, tests a simple rule on them each week, and shows exactly what is and is not covered. **It cannot place orders.**

| Part | Where | What it does |
| --- | --- | --- |
| Collector | `supabase/functions/` | Reads prices (every 15 min), fills history, runs the weekly test |
| Database | `supabase/migrations/` | Prices, run log, results, notes. Only the owner can read; only the server can write |
| Dashboard | `web/` | Static, read-only page for phone and PC |

## Safeguards
- OANDA tokens can trade. The only code that uses one (`_shared/oanda.js`) sends GET requests to three allowed data paths.
- The token lives in Supabase's Edge Function secrets as `OANDA_TOKEN`. Never put it in chat, git or the database.
- Prices are saved before the bookmark moves, and saves are version-checked, so crashes and duplicates are harmless.
- Weekly tests cover separate trading weeks, are saved pair by pair, and are never repeated or overwritten.

## Checks
    npm ci && npm test
    POSTGREST=/path/to/postgrest DENO=/path/to/deno npm run test:stack   # real Postgres, fake OANDA

## Deploy
1. Apply `supabase/migrations/` to a new project, then deploy the `collector` function (`verify_jwt` off; it checks its own key).
2. Turn off public sign-ups, add your user, then `insert into owners select id from auth.users where email = '...'`.
3. Set the secret `OANDA_TOKEN` (`FX` also works; optional: `OANDA_ACCOUNT_ID`; `OANDA_ENV` is `live` or `practice`).
4. Start: `update settings set function_url = 'https://<ref>.supabase.co/functions/v1/collector'`. Set it to null to stop.
5. `SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... npm run build` and host `dist/`.
