import config from './config.js';
import { classifyDay, dayFromString, dayOf, dayString, freshness, isMarketOpen, minuteOf } from './time.js';

const $ = (id) => document.getElementById(id);
const db = window.supabase.createClient(config.url, config.key);
let data = null, live = null, notes = [], details = new Map(), chosen = { scan: null, horizon: 5 };

// Builds elements with textContent only, so stored text can never become markup.
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v); }
  n.append(...kids.flat(Infinity).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : String(k))));
  return n;
}
const pairName = (p) => p.replace('_', '/');
const num = (n) => Number(n ?? 0).toLocaleString('en-GB');
const when = (t) => (t ? new Date(t).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never');
const date = (t) => new Date(t).toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric' });
const bp = (x) => (x == null ? '—' : (x > 0 ? '+' : x < 0 ? '−' : '') + Math.abs(x).toFixed(2));
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;
const table = (head, rows, cls) => el('div', { class: 'scroll', tabindex: 0 }, el('table', { class: cls }, el('thead', {}, el('tr', {}, head)), el('tbody', {}, rows)));
const th = (t, cls) => el('th', { scope: 'col', class: cls }, t);
const fact = (label, value, small) => el('div', {}, el('dt', {}, label), el('dd', {}, value, small && el('small', {}, small)));

function coverage() {
  const now = minuteOf(Date.now()), today = dayOf(now), pairs = data.instruments.filter((i) => i.active);
  const from = Math.max(today - 59, Math.min(today, ...pairs.filter((p) => p.synced_from != null).map((p) => dayOf(p.synced_from))));
  const days = Array.from({ length: today - from + 1 }, (_, i) => from + i);
  const rows = pairs.map((p) => {
    const have = data.days[p.name] ?? {};
    const cells = days.map((day) => { const n = have[dayString(day)] ?? 0; return { day, n, state: classifyDay({ day, n, syncedFrom: p.synced_from, syncedTo: p.synced_to, now }) }; });
    return { p, cells, usable: cells.filter((c) => c.state === 'usable').length, fresh: freshness({ lastCandle: p.last_candle, now }) };
  });
  const usableDates = days.filter((_, i) => rows.some((r) => r.cells[i].state === 'usable')).length;
  return { now, days, rows, usablePairs: rows.filter((r) => r.usable).length, usableDates };
}

const RULES = { breakout: 'Breakout from a quiet hour', open: 'Market open', laggard: 'Lagging pair' };
const BLOCKS = { morning: 'before noon', afternoon: 'noon to 4pm', late: 'after 4pm' };
const money = (x) => `${x < 0 ? '−' : ''}£${Math.abs(x).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const gain = (x) => (Math.abs(x) < 0.005 ? '£0.00' : `${x > 0 ? '+' : ''}${money(x)}`);
const tone = (x) => (x > 0 ? 'good' : x < 0 ? 'bad' : '');
const at = (m) => when(m * 60000);
const ENDED = { stop: 'hit its stop', target: 'reached its target', time: 'ran out of time' };
function signalItem(s) {
  const d = s.decisions.learning, c = s.decisions.steady, p = (x) => (x / 10 ** s.precision).toFixed(s.precision);
  return el('li', {},
    el('p', { class: 'top' }, el('span', {}, `${s.side > 0 ? 'Buy' : 'Sell'} ${pairName(s.pair)}`), !s.closed ? el('span', {}, d.taken || c.taken ? 'Open' : 'Following') : el('span', { class: tone(s.result_bp) }, d.taken ? gain(d.pnl) : `${bp(s.result_bp)} bp`)),
    el('p', {}, s.why),
    el('p', { class: 'dim' }, `${at(s.opened)}. ${RULES[s.rule] ?? s.rule}. Entry ${p(s.entry)}, stop ${p(s.stop)}, target ${p(s.target)}.`),
    el('p', {}, d.taken ? `Learning account: ${money(d.notional)} position. ${d.reason}` : `Learning account stayed out. ${d.reason}`),
    c.taken !== d.taken && el('p', { class: 'dim' }, c.taken ? 'The comparison account took it.' : `The comparison account stayed out. ${c.reason}`),
    s.closed && el('p', { class: 'dim' }, `It ${ENDED[s.reason]} at ${at(s.closed)}: ${bp(s.result_bp)} bp after costs (${s.lesson}).`));
}

const views = {
  live() {
    if (!live) return [el('p', { class: 'lead' }, 'The live watcher has not been set up yet.')];
    const open = isMarketOpen(minuteOf(Date.now())), quiet = live.last_at ? (Date.now() - Date.parse(live.last_at)) / 60000 : Infinity;
    const [lead, t] = !open ? ['The market is closed. Watching starts again when it opens.', ''] : quiet > 4 ? [`Watching has stopped. Last look: ${when(live.last_at)}.`, 'bad']
      : live.today.failed_runs ? ['Watching, with some problems in the last day.', 'warn'] : ['Watching all 28 pairs.', 'good'];
    const now = live.signals.filter((s) => !s.closed && (s.decisions.learning.taken || s.decisions.steady.taken)), rest = live.signals.filter((s) => !now.includes(s)), b = live.books;
    const start = 500, box = (name, x) => fact(name, money(x.equity), `${gain(x.equity - start)} overall, ${plural(x.trades, 'finished trade')}, ${x.wins} won`);
    return [
      el('p', { class: `lead ${t}` }, lead),
      live.today.failed_runs > 0 && el('p', { class: 'dim' }, live.today.last_error),
      el('p', {}, 'Pretend money, real prices. No real orders are placed.'),
      el('dl', {}, box('Learning account', b.learning), box('Comparison account', b.steady), fact('Today', gain(b.learning.dayPnl), 'learning account'), fact('Minutes checked', num(live.today.minutes), 'last 24 hours')),
      el('p', { class: 'dim' }, 'Both start with £500 and see the same setups. The learning account avoids setups that have been losing. The comparison account does not, so the gap shows whether learning helps.'),
      el('h2', {}, 'Open now'), now.length ? el('ul', { class: 'trades' }, now.map(signalItem)) : el('p', {}, 'No open trades. New trades are only considered from 7am London to 3pm New York.'),
      el('h2', {}, 'What it has learned'),
      Object.keys(live.stats).length ? table([th('Setup'), th('Results'), th('After costs'), th('Now', 'text')], Object.entries(live.stats).flatMap(([rule, r]) => {
        const row = (name, n, sum, base) => { const k = live.learning.shrink, e = base === undefined ? sum / (n + k) : base + (sum - n * base) / (n + k); return el('tr', {}, el('td', {}, name), el('td', {}, num(n)), el('td', { class: tone(sum) }, `${bp(sum / n)} bp`), el('td', { class: 'text' }, r.n < live.learning.minExamples ? 'Gathering evidence' : e > 0 ? 'Trading' : 'Mostly avoiding')); };
        const base = r.sum / (r.n + live.learning.shrink);
        return [row(RULES[rule] ?? rule, r.n, r.sum), ...Object.entries(r.blocks).map(([k, [n, sum]]) => row(`– ${BLOCKS[k] ?? k}`, n, sum, base))];
      })) : el('p', {}, 'Nothing yet. It learns from every finished setup, including ones it did not trade.'),
      el('h2', {}, 'Latest setups'), rest.length ? el('ul', { class: 'trades' }, rest.slice(0, 40).map(signalItem)) : el('p', {}, 'None recorded yet.'),
      el('p', { class: 'dim' }, `Rules ${live.version}, running since ${date(live.started_at)}. One basis point (bp) is 0.01% of the position.`),
    ];
  },
  reports: () => (live?.reports.length ? live.reports.flatMap((r) => [el('h2', {}, date(r.day + 'T12:00:00Z')), el('div', { class: 'note' }, r.body)]) : [el('p', { class: 'lead' }, 'No daily reports yet.'), el('p', {}, 'One is written each weekday evening, after the New York close.')]),
  status() {
    const c = coverage(), open = isMarketOpen(c.now), fresh = c.rows.filter((r) => r.fresh === 'fresh').length;
    const age = data.last_ok ? (Date.now() - Date.parse(data.last_ok)) / 60000 : Infinity;
    const failing = c.rows.filter((r) => r.p.failures > 0);
    const [lead, tone] = !data.last_attempt ? ['Collection has not started yet.', 'warn']
      : age > 40 ? [`Collection has stopped. The last success was ${when(data.last_ok)}.`, 'bad']
      : failing.length ? [`Collecting, but ${plural(failing.length, 'pair')} failed last time.`, 'warn']
      : ['Collecting normally.', 'good'];
    const latest = data.runs.find((r) => r.kind === 'latest');
    return [
      el('p', { class: `lead ${tone}` }, lead),
      latest?.fatal && el('p', { class: 'bad' }, latest.fatal),
      el('p', { class: 'dim' }, open ? `The market is open. ${fresh} of ${c.rows.length} pairs have fresh prices.` : 'The market is closed for the weekend or daily break, so no new prices are expected.'),
      el('dl', {},
        fact('Usable pairs', `${c.usablePairs} of ${c.rows.length}`, 'at least one full date'),
        fact('Usable dates', c.usableDates, 'for at least one pair, last 60 days'),
        fact('Minutes stored', num(data.archive.minutes), data.archive.first ? `since ${date(data.archive.first)}` : null),
        fact('Last collection', when(data.last_ok), 'London time')),
      failing.length > 0 && [el('h2', {}, 'Pairs needing attention'), table([th('Pair'), th('Failures'), th('Reason', 'text')], failing.map((r) => el('tr', {}, el('td', {}, pairName(r.p.name)), el('td', {}, r.p.failures), el('td', { class: 'text' }, r.p.last_error))))],
      el('h2', {}, 'What this does not tell you'),
      el('p', {}, 'Nothing here shows a profitable strategy. Results are historical tests or pretend trades, and your real balance is not involved.'),
    ];
  },
  coverage() {
    const c = coverage();
    if (!c.rows.length) return [el('p', { class: 'lead' }, 'No pairs discovered yet.')];
    const key = [['usable', 'Usable (80% or more of open minutes)'], ['partial', 'Partial or few quotes'], ['no_quotes', 'Requested, no quotes'], ['not_downloaded', 'Not downloaded'], ['', 'Market closed']];
    const label = { usable: 'usable', thin: 'few quotes', partial: 'partly downloaded', no_quotes: 'no quotes', not_downloaded: 'not downloaded', closed: 'market closed', in_progress: 'in progress' };
    const fresh = { fresh: 'Fresh', stale: 'Stale', closed: 'Market closed', no_data: 'No data' };
    return [
      el('p', { class: 'lead' }, c.usableDates ? `${c.rows.filter((r) => r.usable === c.usableDates).length} of ${c.rows.length} pairs are usable on all ${plural(c.usableDates, 'date')} held. ${c.usablePairs} are usable on at least one.` : 'No full dates are usable yet.'),
      el('ul', { class: 'key' }, key.map(([k, t]) => el('li', {}, el('span', { class: `cell ${k}` }), t))),
      table([th('Pair'), th('Usable dates'), th('Latest price'), th('Last quote'), c.days.map((d, i) => th((d + 4) % 7 === 1 ? dayString(d).slice(8) + '/' + dayString(d).slice(5, 7) : '', 'd'))],
        c.rows.map((r) => el('tr', {}, el('td', {}, pairName(r.p.name)), el('td', {}, r.usable), el('td', { class: r.fresh === 'stale' ? 'warn' : '' }, fresh[r.fresh]), el('td', {}, r.p.last_candle ? when(r.p.last_candle * 60000) : '—'),
          r.cells.map((x) => { const t = `${dayString(x.day)}: ${label[x.state]}, ${num(x.n)} minutes`; return el('td', { class: 'd' }, el('span', { class: `cell ${x.state}`, title: t, role: 'img', 'aria-label': t })); }))), 'grid'),
      el('p', { class: 'dim' }, 'Dates are UTC. Public holidays are not marked specially: they appear as dates with few or no quotes.'),
    ];
  },
  results() {
    if (!data.scans.length) return [el('p', { class: 'lead' }, 'No saved results yet.'), el('p', {}, 'Each completed trading week is tested once and saved pair by pair.')];
    const s = data.scans.find((x) => x.id === chosen.scan) ?? data.scans[0]; chosen.scan = s.id;
    const name = (x) => (x.source === 'screenshots' ? 'Recovered from screenshots' : `Week ${date(x.window_from)} to ${date(x.window_to)}`);
    const rows = details.get(s.id);
    if (!rows) loadDetail(s.id);
    const horizons = [...new Set((s.totals ?? []).map((t) => t.horizon))]; if (horizons.length && !horizons.includes(chosen.horizon)) chosen.horizon = horizons[0];
    const t = (s.totals ?? []).find((x) => x.horizon === chosen.horizon);
    const missing = s.expected - s.saved;
    const pick = (set) => (e) => { set(Number(e.target.value)); render(); };
    return [
      el('h2', {}, 'Saved results'),
      el('p', {}, el('label', {}, 'Result', el('select', { onchange: pick((v) => { chosen.scan = v; }) }, data.scans.map((x) => el('option', { value: x.id, selected: x.id === s.id }, name(x)))))),
      horizons.length > 1 && el('p', {}, el('label', {}, 'Held for', el('select', { onchange: pick((v) => { chosen.horizon = v; }) }, horizons.map((h) => el('option', { value: h, selected: h === chosen.horizon }, plural(h, 'minute')))))),
      el('p', { class: missing ? 'warn' : 'good' }, missing ? `Incomplete: ${s.saved} of ${s.expected} pairs saved, ${missing} missing.` : `Complete: all ${s.expected} pairs saved.`),
      s.note && el('p', { class: 'dim' }, s.note),
      t && el('dl', {}, fact('Examples', num(t.tests)), fact('Following the move', `${bp(t.follow_bp)} bp`, 'average after spread'), fact('Reversing it', `${bp(t.reverse_bp)} bp`, 'average after spread')),
      el('p', { class: 'dim' }, 'One basis point (bp) is 0.01% of exposure. Pairs share currencies, so these are not independent bets. Do not add results from different scans together.'),
      !rows ? el('p', {}, 'Loading pairs…') : table([th('Pair'), th('Examples'), th('Follow'), th('Reverse'), th('Follow, double cost'), th('Reverse, double cost'), th('Average spread')],
        rows.map((r) => { const x = (r.results ?? []).find((y) => y.horizon === chosen.horizon) ?? {}; return el('tr', {}, el('td', {}, pairName(r.instrument)), el('td', {}, num(x.tests)), el('td', {}, bp(x.follow_bp)), el('td', {}, bp(x.reverse_bp)), el('td', {}, bp(x.follow_2x_bp)), el('td', {}, bp(x.reverse_2x_bp)), el('td', {}, r.avg_spread_bp == null ? '—' : r.avg_spread_bp.toFixed(2))); })),
    ];
  },
  activity() {
    const kind = { latest: 'New prices', backfill: 'Older prices', scan: 'Weekly test' };
    const row = (r) => el('tr', {}, el('td', {}, when(r.started_at)), el('td', { class: 'text' }, kind[r.kind]), el('td', { class: { ok: 'good', partial: 'warn', failed: 'bad', interrupted: 'warn' }[r.status] }, r.status), el('td', {}, r.ok), el('td', {}, r.failed), el('td', {}, num(r.added)), el('td', {}, num(r.duplicate)), el('td', { class: 'text' }, r.fatal ?? Object.entries(r.errors ?? {}).slice(0, 3).map(([p, e]) => `${pairName(p)}: ${e}`).join('; ')));
    const head = () => [th('Started'), th('Task', 'text'), th('Outcome'), th('Pairs done'), th('Failed'), th('New minutes'), th('Already had'), th('Detail', 'text')];
    return [
      el('h2', {}, 'Problems'), data.problems.length ? table(head(), data.problems.map(row)) : el('p', {}, 'None recorded.'),
      el('h2', {}, 'Recent activity'), data.runs.length ? table(head(), data.runs.map(row)) : el('p', {}, 'Nothing has run yet.'),
    ];
  },
  notes: () => (notes.length ? notes.flatMap((n) => [el('h2', {}, n.title), el('div', { class: 'note' }, n.body)]) : [el('p', { class: 'lead' }, 'No saved notes.')]),
};

async function loadDetail(id) {
  const { data: rows, error } = await db.rpc('scan_detail', { p_scan: id });
  if (error) return fail(error);
  details.set(id, rows); if (location.hash === '#results') render();
}
function fail(e) { $('banner').textContent = `Could not load the latest data (${e.message}). ${data ? 'What you see may be out of date.' : 'Try again shortly.'}`; $('banner').hidden = false; }
function render() {
  if (!data) return;
  const v = views[location.hash.slice(1)] ? location.hash.slice(1) : 'live';
  for (const a of $('tabs').children) a.hash === `#${v}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  $('main').replaceChildren(...views[v]().flat(3).filter(Boolean));
}
async function refresh() {
  try {
    const [a, b, c] = await Promise.all([db.rpc('dashboard'), db.from('notes').select('title,body').order('id'), db.rpc('live')]);
    if (a.error || b.error || c.error) throw a.error ?? b.error ?? c.error;
    data = a.data; live = c.data; notes = b.data; $('banner').hidden = true; render();
  } catch (e) { fail(e); }
}
function show(signedIn) {
  $('login').hidden = signedIn; $('tabs').hidden = !signedIn; $('out').hidden = !signedIn;
  if (!signedIn) { data = null; live = null; details = new Map(); $('main').replaceChildren(); $('banner').hidden = true; }
}
let user = null;
db.auth.onAuthStateChange((_event, session) => {
  const next = session?.user.id ?? null;
  if (next === user && next) return;
  user = next; show(!!next); if (next) setTimeout(refresh);
});
$('login').addEventListener('submit', async (e) => {
  e.preventDefault(); $('loginError').textContent = '';
  const f = new FormData(e.target), { error } = await db.auth.signInWithPassword({ email: f.get('email'), password: f.get('password') });
  if (error) $('loginError').textContent = error.message; else e.target.reset();
});
$('out').addEventListener('click', () => db.auth.signOut({ scope: 'local' }));
addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden && user) refresh(); });
setInterval(() => { if (!document.hidden && user) refresh(); }, 60000);
