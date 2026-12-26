// Compact, lossless storage for one pair-day of one-minute bid/ask candles.
// Row: [minute, bidO, bidH, bidL, bidC, askO, askH, askL, askC, volume]; prices are integers scaled by 10^precision.
const VERSION = 1;
const COLS = 10;

async function pipe(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
const toBase64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };
const fromBase64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

function delta(rows) {
  const cols = Array.from({ length: COLS }, () => []);
  let pm = 0, pb = 0, ps = 0;
  for (const [m, bo, bh, bl, bc, ao, ah, al, ac, v] of rows) {
    cols[0].push(m - pm); cols[1].push(bo - pb); cols[2].push(bh - bo); cols[3].push(bo - bl); cols[4].push(bc - bo);
    cols[5].push(ao - bo - ps); cols[6].push(ah - ao); cols[7].push(ao - al); cols[8].push(ac - bc - (ao - bo)); cols[9].push(v);
    pm = m; pb = bc; ps = ac - bc;
  }
  return cols;
}

export async function encode(rows) {
  const out = [VERSION];
  const put = (x) => {
    let z = x >= 0 ? x * 2 : -x * 2 - 1;
    while (z >= 128) { out.push((z % 128) | 128); z = Math.floor(z / 128); }
    out.push(z);
  };
  put(rows.length);
  for (const col of delta(rows)) for (const x of col) put(x);
  return toBase64(await pipe(Uint8Array.from(out), new CompressionStream('deflate-raw')));
}

export async function decode(text) {
  const b = await pipe(fromBase64(text), new DecompressionStream('deflate-raw'));
  if (b[0] !== VERSION) throw new Error(`Unknown candle format ${b[0]}`);
  let p = 1;
  const get = () => {
    let z = 0, k = 1, c;
    do { if (p >= b.length) throw new Error('Truncated candle data'); c = b[p++]; z += (c & 127) * k; k *= 128; } while (c & 128);
    return z % 2 ? -(z + 1) / 2 : z / 2;
  };
  const n = get();
  const c = Array.from({ length: COLS }, () => Array.from({ length: n }, get));
  const rows = [];
  let pm = 0, pb = 0, ps = 0;
  for (let i = 0; i < n; i++) {
    const m = pm + c[0][i], bo = pb + c[1][i], bc = bo + c[4][i], ao = bo + ps + c[5][i], ac = bc + (ao - bo) + c[8][i];
    rows.push([m, bo, bo + c[2][i], bo - c[3][i], bc, ao, ao + c[6][i], ao - c[7][i], ac, c[9][i]]);
    pm = m; pb = bc; ps = ac - bc;
  }
  return rows;
}

// Merge by minute. Downloading the same minutes twice changes nothing.
export function merge(existing, incoming) {
  const map = new Map(existing.map((r) => [r[0], r]));
  let added = 0, duplicate = 0, revised = 0;
  for (const r of incoming) {
    const old = map.get(r[0]);
    if (!old) added++;
    else if (old.every((x, i) => x === r[i])) { duplicate++; continue; } else revised++;
    map.set(r[0], r);
  }
  return { rows: [...map.values()].sort((a, b) => a[0] - b[0]), added, duplicate, revised };
}
