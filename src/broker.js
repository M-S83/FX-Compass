// Trading 212 practice account client. The address is fixed and is not a setting, so this code cannot reach real money.
const BASE = 'https://demo.trading212.com';
const ALLOWED = [
  ['GET', /^\/api\/v0\/equity\/account\/summary$/],
  ['GET', /^\/api\/v0\/equity\/positions$/],
  ['GET', /^\/api\/v0\/equity\/orders$/],
  ['GET', /^\/api\/v0\/equity\/history\/orders$/],
  ['POST', /^\/api\/v0\/equity\/orders\/limit$/],
  ['DELETE', /^\/api\/v0\/equity\/orders\/\d+$/],
];
const REFUSED = new Set([400, 401, 403, 404, 429]);

export class BrokerError extends Error {
  // refused: the broker definitely did not act. Otherwise the outcome is unknown.
  constructor(message, { status = 0, refused = false } = {}) { super(message); this.name = 'BrokerError'; this.status = status; this.refused = refused; }
}

export function createBroker({ key, secret, fetchImpl = fetch, timeoutMs = 20000 }) {
  if (!key || !secret) throw new BrokerError('The practice key and secret are not set', { refused: true });
  const auth = `Basic ${btoa(`${key}:${secret}`)}`;

  // One attempt only. Retrying an order could buy twice.
  async function call(method, path, { query, body } = {}) {
    if (!ALLOWED.some(([m, r]) => m === method && r.test(path))) throw new BrokerError('Blocked: not a permitted request', { refused: true });
    let res;
    try {
      res = await fetchImpl(`${BASE}${path}${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new BrokerError('No answer from Trading 212'); }
    // The reply text is left out on purpose: it could contain account details.
    if (!res.ok) throw new BrokerError(`Trading 212 answered ${res.status}`, { status: res.status, refused: REFUSED.has(res.status) });
    if (method === 'DELETE') return null;
    try { return await res.json(); } catch { throw new BrokerError('Unreadable answer from Trading 212'); }
  }
  const list = (x) => { if (!Array.isArray(x)) throw new BrokerError('Unexpected answer from Trading 212'); return x; };

  return {
    async account() {
      const a = await call('GET', '/api/v0/equity/account/summary');
      if (!Number.isFinite(a?.cash?.availableToTrade) || !a.currency) throw new BrokerError('Unexpected answer from Trading 212');
      return { currency: a.currency, cash: a.cash.availableToTrade };
    },
    async positions() {
      return list(await call('GET', '/api/v0/equity/positions')).map((p) => ({ ticker: p.instrument?.ticker, quantity: p.quantity }));
    },
    pending: async () => list(await call('GET', '/api/v0/equity/orders')),
    // Most recent 50 finished orders for one market: [{ order, fill }]
    history: async (ticker) => list((await call('GET', '/api/v0/equity/history/orders', { query: { ticker, limit: 50 } }))?.items),
    async limitOrder({ ticker, quantity, limitPrice }) {
      const o = await call('POST', '/api/v0/equity/orders/limit', { body: { ticker, quantity, limitPrice, timeValidity: 'DAY' } });
      if (!Number.isSafeInteger(o?.id)) throw new BrokerError('Order answer had no order number');
      return o.id;
    },
    cancel: (id) => call('DELETE', `/api/v0/equity/orders/${id}`),
  };
}
