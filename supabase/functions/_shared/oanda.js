// Read-only OANDA v20 client. An OANDA token can place trades, so this file is the only place that uses it and
// it can send nothing but GET requests to the three data paths listed below.
const HOSTS = { live: 'https://api-fxtrade.oanda.com', practice: 'https://api-fxpractice.oanda.com' };
const TOKEN_FORMAT = /^[0-9a-f]{32}-[0-9a-f]{32}$/i;
const ALLOWED = [
  /^\/v3\/accounts$/,
  /^\/v3\/accounts\/[0-9A-Za-z-]+\/instruments$/,
  /^\/v3\/instruments\/[A-Z]{3}_[A-Z]{3}\/candles$/,
];
export const MAX_WINDOW = 5000; // minutes per request, OANDA's candle limit

export class OandaError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'OandaError'; this.status = status; }
  get isAuth() { return this.status === 401 || this.status === 403; }
}

export function createOanda({ token, accountId, env = 'live', baseUrl, fetchImpl = fetch, retries = 2, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = 20000 }) {
  if (!token) throw new OandaError('OANDA_TOKEN is not set', 401);
  // Another service's key must never be sent to OANDA. Only the format is reported, never the value.
  if (!baseUrl && !TOKEN_FORMAT.test(token)) {
    throw new OandaError(`The saved secret ${token.startsWith('sk-') ? 'looks like an OpenAI key' : 'is not in OANDA token format'}, so it was not sent`, 401);
  }
  const base = baseUrl ?? HOSTS[env];
  if (!base) throw new OandaError(`OANDA_ENV must be "live" or "practice"`);
  let account = accountId;
  const clean = (s) => {
    let t = String(s).split(token).join('[token]');
    if (account) t = t.split(account).join('[account]');
    return t.replace(/\d{3}-\d{3}-\d{5,}-\d{3}/g, '[account]').slice(0, 200);
  };

  async function get(path, query = {}) {
    if (!ALLOWED.some((r) => r.test(path))) throw new OandaError('Blocked: this app only reads prices');
    const url = `${base}${path}?${new URLSearchParams(query)}`;
    for (let attempt = 0; ; attempt++) {
      let error;
      try {
        const res = await fetchImpl(url, {
          method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: `Bearer ${token}`, 'Accept-Datetime-Format': 'UNIX' },
        });
        if (res.ok) return await res.json();
        const text = await res.text();
        let detail = text;
        try { detail = JSON.parse(text).errorMessage ?? text; } catch { /* not JSON */ }
        error = new OandaError(`OANDA ${res.status}: ${clean(detail)}`, res.status);
      } catch (e) {
        error = new OandaError(`Could not reach OANDA: ${clean(e.message)}`);
      }
      const temporary = error.status === 0 || error.status === 429 || error.status >= 500;
      if (!temporary || attempt >= retries) throw error;
      await sleep(500 * 2 ** attempt);
    }
  }

  const scale = (text, precision) => {
    const [whole, frac = ''] = text.split('.');
    if (/[^0]/.test(frac.slice(precision))) throw new OandaError('Price has more decimals than expected');
    const n = Number(whole + frac.slice(0, precision).padEnd(precision, '0'));
    if (!Number.isSafeInteger(n) || n <= 0) throw new OandaError('Unreadable price');
    return n;
  };

  return {
    async instruments() {
      if (!account) {
        const { accounts = [] } = await get('/v3/accounts');
        if (!accounts.length) throw new OandaError('This token has no v20 account');
        account = accounts[0].id;
      }
      const { instruments = [] } = await get(`/v3/accounts/${account}/instruments`);
      return instruments.filter((i) => i.type === 'CURRENCY')
        .map((i) => ({ name: i.name, precision: i.displayPrecision }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    // Completed bid/ask candles in [from, to), one-minute or (step 60) hourly. firstIncomplete is where the settled data stops.
    async candles(name, precision, from, to, step = 1) {
      if (![1, 60].includes(step) || !(to > from) || to - from > MAX_WINDOW * step) throw new OandaError('Bad candle window');
      const body = await get(`/v3/instruments/${name}/candles`, { granularity: step === 60 ? 'H1' : 'M1', price: 'BA', from: from * 60, to: to * 60 });
      const rows = [];
      let firstIncomplete = null;
      for (const c of body.candles ?? []) {
        const m = Math.floor(Number(c.time) / 60);
        if (!Number.isSafeInteger(m)) throw new OandaError('Unreadable candle time');
        if (m < from || m >= to) continue;
        if (!c.complete) { firstIncomplete = Math.min(firstIncomplete ?? m, m); continue; }
        if (!c.bid || !c.ask) throw new OandaError('Candle is missing bid or ask');
        const p = (s) => [s.o, s.h, s.l, s.c].map((x) => scale(x, precision));
        rows.push([m, ...p(c.bid), ...p(c.ask), c.volume]);
      }
      return { rows, firstIncomplete };
    },
  };
}
