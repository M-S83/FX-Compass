# Auto Trader
Places and tracks orders in a Trading 212 **practice** account. It cannot reach real money.

| File | Job |
|---|---|
| `src/broker.js` | The only code that talks to Trading 212. Practice address, six permitted requests |
| `src/limits.js` | Checks every order against fixed limits |
| `src/trader.js` | Records, sends and follows up orders; stops itself when something does not add up |
| `src/store.js` | The order record. In memory for now; permanent storage is still to be built |

Not built yet: permanent storage, scheduling, a price source, the phone stop button, the daily report and a trading rule.

This repository previously held FX Compass. That code is in the history at commit `96b6ae5`.
