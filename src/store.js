// The order record, in memory for tests. Permanent storage must keep the same promise: claim() succeeds once per key, ever.
export function memoryStore() {
  const orders = new Map(); let stopped = null;
  return {
    async stopReason() { return stopped; },
    async stop(reason) { stopped ??= reason; },
    async resume() { stopped = null; },
    // Atomic: refuses when stopped, when the key was used, or while another order is unsettled.
    async claim(order) {
      if (stopped || orders.has(order.key) || [...orders.values()].some((o) => ['sending', 'unknown', 'working'].includes(o.status))) return false;
      orders.set(order.key, { ...order }); return true;
    },
    async update(key, patch) { Object.assign(orders.get(key), patch); },
    async orders() { return [...orders.values()].map((o) => ({ ...o })); },
  };
}
