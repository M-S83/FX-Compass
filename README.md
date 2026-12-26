# Auto Trader
Places and tracks orders in a Trading 212 **practice** account. It cannot reach real money.

| File | Job |
|---|---|
| `src/broker.js` | The only code that talks to Trading 212. Practice address, six permitted requests |
| `src/limits.js` | Checks every order against fixed limits |
| `src/trader.js` | Records, sends and follows up orders; stops itself when something does not add up |
| `src/store.js` | The order record: in memory for tests, or in the database |
| `supabase/migrations/` | The database records: orders, a full history of changes, and the stop switch |

Records live in the `trader` schema of the fx-compass Supabase project. Nothing in them can be deleted. Only the owner can restart trading after a stop: `select trader.resume('why')`.

`npm test` checks the logic. `npm run test:stack` repeats it on a real local Postgres and PostgREST (set `POSTGREST` to the binary).

Not built yet: scheduling, a price source, the phone stop button, the daily report and a trading rule.

This repository previously held FX Compass. That code is in the history at commit `96b6ae5`.
