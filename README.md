# FX Compass

A private forex research dashboard. It collects one-minute bid and ask candles from OANDA around the clock, keeps them
permanently, tests a simple rule on them each week, and shows exactly what is and is not covered. A live watcher makes pretend trades
with £500 of pretend money and learns from every result. **It cannot place real orders.**

| Part | Where | What it does |
| --- | --- | --- |
| Collector | `supabase/functions/` | Reads prices (every 15 min), fills history, runs the weekly test |
| Live watcher | `supabase/functions/watcher/` | Looks at 28 pairs about every 10 seconds, records every setup, decision and result, writes a daily report |
| Database | `supabase/migrations/` | Prices, run log, results, notes. Only the owner can read; only the server can write |
| Dashboard | `web/` | Static, read-only page for phone and PC |

## Safeguards
- OANDA tokens can trade. The only code that uses one (`_shared/oanda.js`) sends GET requests to three allowed data paths.
- The token lives in Supabase's Edge Function secrets as `OANDA_TOKEN`. Never put it in chat, git or the database.
- Prices are saved before the bookmark moves, and saves are version-checked, so crashes and duplicates are harmless.
- Weekly tests cover separate trading weeks, are saved pair by pair, and are never repeated or overwritten.

## Live watcher
- Rules, risk limits and learning are in `_shared/rules.js` and used unchanged for past prices and live. Changing them needs a new `PLAN.id` and a new row in `watch_versions`; the old record stays and cannot be edited.
- Two pretend accounts see the same setups: one learns, one does not. Setups neither account takes are still followed to the end.
- Balances are always added up from the individual trades. After an outage it replays the minutes it missed.
- From a chat: `select public.live()`, `select body from daily_reports order by day desc limit 1`.

## Checks
    npm ci && npm test
    POSTGREST=/path/to/postgrest DENO=/path/to/deno npm run test:stack   # real Postgres, fake OANDA

## Deploy
1. Apply `supabase/migrations/` to a new project, then deploy the `collector` and `watcher` functions (`verify_jwt` off; they check their own key).
2. Turn off public sign-ups, add your user, then `insert into owners select id from auth.users where email = '...'`.
3. Set the secret `OANDA_TOKEN` (`FX` also works; optional: `OANDA_ACCOUNT_ID`; `OANDA_ENV` is `live` or `practice`).
4. Start: `update settings set function_url = 'https://<ref>.supabase.co/functions/v1/collector'`. Set it to null to stop.
5. `SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... npm run build` and host `dist/`.
