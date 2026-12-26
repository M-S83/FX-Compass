// The order record. Both versions keep the same promises: claim() succeeds once per key, and never while stopped,
// while another order is unsettled, or when the caller's view (`seen` orders) is out of date.
const UNSETTLED = ['sending', 'unknown', 'working'];

export function memoryStore() {
  const orders = new Map(); let stopped = null;
  return {
    async stopReason() { return stopped; },
    async stop(reason) { stopped ??= reason; },
    async claim(order, seen) {
      if (stopped || orders.has(order.key) || orders.size !== seen || [...orders.values()].some((o) => UNSETTLED.includes(o.status))) return false;
      orders.set(order.key, { ...order, status: 'sending', fills: [] }); return true;
    },
    async update(key, patch) {
      const o = orders.get(key);
      if ((patch.id ?? o.id) === o.id && (o.status === patch.status || (o.id && (patch.status === 'unknown' || (patch.status === 'working' && patch.id))))) return;
      Object.assign(o, patch);
    },
    async orders() { return [...orders.values()].map((o) => ({ ...o })); },
  };
}

// Permanent records in Supabase, through the trader_* functions only.
export function databaseStore({ url, key, fetchImpl = fetch }) {
  async function rpc(name, body = {}) {
    const res = await fetchImpl(`${url}/rpc/trader_${name}`, {
      method: 'POST', signal: AbortSignal.timeout(20000), body: JSON.stringify(body),
      headers: { apikey: key, 'Content-Type': 'application/json', ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}) },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Database ${res.status} during ${name}`);
    return text ? JSON.parse(text) : null;
  }
  return {
    stopReason: () => rpc('stop_reason'),
    stop: (reason) => rpc('stop', { p_reason: reason }),
    claim: (order, seen) => rpc('claim', { p_order: order, p_seen: seen }),
    update: (k, patch) => rpc('update', { p_key: k, p_patch: patch }),
    orders: () => rpc('orders'),
  };
}
