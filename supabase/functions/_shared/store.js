// Database access through Supabase's REST API with the server-side key.
export function createStore({ url, key, fetchImpl = fetch }) {
  async function call(path, { method = 'GET', body, prefer } = {}) {
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
    if (prefer) headers.Prefer = prefer;
    const res = await fetchImpl(`${url}/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`Database ${res.status}: ${text.slice(0, 160)}`);
    return text ? JSON.parse(text) : null;
  }
  const rpc = (name, body = {}) => call(`rpc/${name}`, { method: 'POST', body });
  const q = encodeURIComponent;
  return {
    rpc, call,
    verifyKey: (k) => rpc('verify_collector_key', { p_key: k }),
    settings: () => call('settings?select=backfill_days').then((r) => r[0]),
    lease: (name, holder, seconds) => rpc('take_lease', { p_name: name, p_holder: holder, p_seconds: seconds }),
    release: (name, holder) => rpc('release_lease', { p_name: name, p_holder: holder }),
    closeInterrupted: (kind) => call(`runs?kind=eq.${kind}&status=eq.running`, { method: 'PATCH', body: { status: 'interrupted', finished_at: new Date().toISOString() } }),
    startRun: (kind) => call('runs', { method: 'POST', body: { kind }, prefer: 'return=representation' }).then((r) => r[0].id),
    finishRun: (id, s) => call(`runs?id=eq.${id}`, {
      method: 'PATCH',
      body: { status: s.status, finished_at: new Date().toISOString(), ok: s.ok, failed: s.failed, deferred: s.deferred, added: s.added, duplicate: s.duplicate, revised: s.revised, errors: s.errors, fatal: s.fatal },
    }),
    saveInstruments: (list) => rpc('save_instruments', { p_list: list }),
    syncStates: () => rpc('sync_states'),
    advance: (name, s) => rpc('advance_sync', { p_instrument: name, p_from: s.synced_from, p_to: s.synced_to, p_last_candle: s.last_candle }),
    recordFailure: (name, error) => rpc('record_failure', { p_instrument: name, p_error: error }),
    getDay: (name, day) => call(`candle_days?instrument=eq.${q(name)}&day=eq.${day}&select=version,precision,data`).then((r) => r[0] ?? null),
    getDays: (name, a, b) => call(`candle_days?instrument=eq.${q(name)}&day=gte.${a}&day=lte.${b}&select=day,data&order=day`),
    saveDay: (d) => rpc('save_candle_day', { p_instrument: d.instrument, p_day: d.day, p_expected: d.expected, p_n: d.n, p_first: d.first, p_last: d.last, p_precision: d.precision, p_data: d.data }),
    ensureScan: (s) => rpc('ensure_scan', { p_rule: s.rule, p_params: s.params, p_from: s.from, p_to: s.to, p_expected: s.expected }),
    missingScanPairs: (rule) => rpc('missing_scan_pairs', { p_rule: rule }),
    saveScanResult: (id, name, r) => rpc('save_scan_result', { p_scan: id, p_instrument: name, p_result: r }),
  };
}
