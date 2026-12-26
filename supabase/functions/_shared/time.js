// Market calendar. All times are whole minutes since the Unix epoch (UTC).
export const DAY = 1440;
export const dayOf = (m) => Math.floor(m / DAY);
export const dayString = (d) => new Date(d * DAY * 60000).toISOString().slice(0, 10);
export const dayFromString = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / 86400000);
export const iso = (m) => new Date(m * 60000).toISOString();
export const minuteOf = (v) => Math.floor((v instanceof Date ? v.getTime() : typeof v === 'string' ? Date.parse(v) : v) / 60000);
const weekday = (d) => (((d + 4) % 7) + 7) % 7; // 0 = Sunday

function nthSunday(year, month, n) {
  const first = Date.UTC(year, month, 1) / 86400000;
  return first + ((7 - weekday(first)) % 7) + (n - 1) * 7;
}
function lastSunday(year, month) {
  const last = Date.UTC(year, month + 1, 0) / 86400000;
  return last - weekday(last);
}
const yearOf = (m) => new Date(m * 60000).getUTCFullYear();
const cache = new Map();
function dst(year) {
  let v = cache.get(year);
  if (!v) {
    v = {
      nyStart: nthSunday(year, 2, 2) * DAY + 7 * 60, nyEnd: nthSunday(year, 10, 1) * DAY + 6 * 60,
      ukStart: lastSunday(year, 2) * DAY + 60, ukEnd: lastSunday(year, 9) * DAY + 60,
    };
    cache.set(year, v);
  }
  return v;
}
export function newYorkOffset(m) { const d = dst(yearOf(m)); return m >= d.nyStart && m < d.nyEnd ? -240 : -300; }
export function londonOffset(m) { const d = dst(yearOf(m)); return m >= d.ukStart && m < d.ukEnd ? 60 : 0; }
export function londonHour(m) { const l = m + londonOffset(m); return Math.floor((((l % DAY) + DAY) % DAY) / 60); }

// Retail FX week: Sunday 17:05 to Friday 17:00 New York, with a short daily break at 17:00.
// Public holidays are NOT modelled: they show up honestly as days with few quotes.
export function isMarketOpen(m) {
  const l = m + newYorkOffset(m), d = weekday(dayOf(l)), t = l - dayOf(l) * DAY, close = 17 * 60;
  if (d === 6) return false;
  if (d === 5) return t < close;
  if (d === 0) return t >= close + 5;
  return t < close || t >= close + 5;
}
const openCache = new Map();
export function openMinutes(day) {
  let n = openCache.get(day);
  if (n === undefined) {
    n = 0;
    for (let m = day * DAY; m < (day + 1) * DAY; m++) if (isMarketOpen(m)) n++;
    openCache.set(day, n);
  }
  return n;
}

// Trading weeks [from, to): Sunday 17:00 to Friday 17:00 New York. They never overlap.
export function tradingWeeks(fromMinute, toMinute) {
  const out = [];
  for (let d = dayOf(fromMinute) - 7; d <= dayOf(toMinute); d++) {
    if (weekday(d) !== 0) continue;
    const at = (day) => { const g = day * DAY + 17 * 60; return g - newYorkOffset(g + 300); };
    const from = at(d), to = at(d + 5);
    if (from >= fromMinute && to <= toMinute) out.push({ from, to });
  }
  return out;
}

export const USABLE_SHARE = 0.8;
// Says what we actually hold for one pair on one UTC date.
export function classifyDay({ day, n, syncedFrom, syncedTo, now }) {
  const start = day * DAY, end = start + DAY, open = openMinutes(day);
  if (syncedFrom == null || syncedTo <= start || syncedFrom >= end) return n > 0 ? 'partial' : 'not_downloaded';
  if (open === 0) return 'closed';
  if (now < end) return 'in_progress';
  if (syncedFrom > start || syncedTo < end) return 'partial';
  if (n === 0) return 'no_quotes';
  return n >= open * USABLE_SHARE ? 'usable' : 'thin';
}

export const STALE_AFTER = 35; // collection runs every 15 minutes
export function freshness({ lastCandle, now }) {
  if (lastCandle == null) return 'no_data';
  if (!isMarketOpen(now)) return 'closed';
  let openGap = 0;
  for (let m = Math.max(lastCandle + 1, now - 10 * DAY); m < now && openGap <= STALE_AFTER; m++) if (isMarketOpen(m)) openGap++;
  return openGap > STALE_AFTER ? 'stale' : 'fresh';
}
