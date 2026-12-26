# FX Compass
- This repository may be public. Never commit research results, account details, balances or anything in `private/`.
- No order placement, ever, unless the owner explicitly starts that as a separate project. Do not widen `ALLOWED` in `oanda.js`.
- Never ask for the OANDA token in chat. It belongs in Supabase Edge Function secrets.
- Saved findings live in the database: run `select public.dashboard()`, `select * from notes`, `select public.scan_detail(id)`.
- Do not merge results from overlapping scans, invent missing values, or describe a backtest as profit.
- Changing a rule means a new `RULE` name in `scan.js`; old results stay.
- Run `npm test` and `npm run test:stack` after changes. British English, plain words in the interface.
- Live watcher: pretend money only. Changing its rules, limits or learning means a new `PLAN.id` in `rules.js` and a new `watch_versions` row.
