# Auto Trader
- Practice money only. `src/broker.js` knows one address, Trading 212's practice one. Never add the live address or a setting that changes it; going live is a separate decision by the owner.
- This repository is public. Never ask for keys in chat, and never commit keys, account details, balances, results or anything in `private/`.
- An order is recorded before it is sent and sent once. Trading 212 does not protect against repeats, so never retry an order automatically.
- When anything is unclear, stop trading and ask a person. Never guess whether an order went through.
- No borrowing or short selling. Loosening `src/limits.js` needs the owner's agreement.
- No trading rule is included until one has passed a recorded test. Practice results are not profit.
- Records are in the `trader` schema of the fx-compass Supabase project. Do not change FX tables, functions or jobs from here. Only the owner's say-so allows `trader.resume()`.
- Run `npm test` and `npm run test:stack` after changes. British English, plain words in anything the owner reads.

## FX Compass (previous project)
- The owner replaced its files with this project on 26 December 2026. Its code is in this repository's history at commit `96b6ae5`.
- Its Supabase project, collector and live watcher still run and stay read-only at OANDA with pretend money. Its rules in `git show 96b6ae5:CLAUDE.md` still apply to them. Share no keys or code paths with it.
