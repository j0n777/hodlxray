// Ledger in US dollars: average cost per asset, swaps, realized result, and a check of the
// rebuilt balance against the balance the chain reports. Nothing is guessed silently:
// every assumption is counted in `issues`.
//
// Assumption for v0 (no manual labels yet): an inflow is a buy at that moment's market price,
// an outflow is a sale at that moment's market price. Moves between addresses in view cancel out.

const num = (raw, dec) => Number(raw) / 10 ** dec;

function apportion(ins, outs) {
  // In a swap, the side without a price takes the value of the side that has one.
  for (const [side, other] of [[ins, outs], [outs, ins]]) {
    const missing = side.filter((l) => l.usd == null);
    if (!missing.length || !other.length || other.some((l) => l.usd == null)) continue;
    const left = other.reduce((a, l) => a + l.usd, 0) - side.reduce((a, l) => a + (l.usd ?? 0), 0);
    if (left > 0) for (const l of missing) l.usd = left / missing.length;
  }
}

// Bridges: the same coin leaving one network and arriving on another shortly after, in about the same
// amount. Such a pair is a move between your own holdings, not a sale and a purchase.
// items: { chain, ts, qty, usd, priceId, symbol, fee }. Sets `bridge` (a shared id) on both sides.
const BRIDGE_WINDOW = 6 * 3600;
const matchKey = (x) => (x.priceId && x.priceId.startsWith('coingecko:') ? x.priceId : x.usd != null ? 'sym:' + String(x.symbol).toUpperCase() : null);
export function pairBridges(items) {
  const outs = items.filter((x) => !x.fee && x.qty < 0 && matchKey(x)).sort((a, b) => a.ts - b.ts);
  const ins = items.filter((x) => !x.fee && x.qty > 0 && matchKey(x)).sort((a, b) => a.ts - b.ts);
  const used = new Set();
  let n = 0;
  for (const o of outs) {
    const k = matchKey(o);
    const q = -o.qty;
    const hit = ins.find((i) => !used.has(i) && i.chain !== o.chain && matchKey(i) === k && i.ts >= o.ts && i.ts - o.ts <= BRIDGE_WINDOW && i.qty <= q * 1.0001 && i.qty >= q * 0.95);
    if (!hit) continue;
    used.add(hit);
    o.bridge = hit.bridge = ++n;
  }
  return n;
}

// labels: Map `${chain}|${txid}|${assetKey}` -> 'own' (moved to or from an account of yours that is
// not listed: no sale, no purchase) or 'ignore' (left out of the ledger).
export const labelKey = (l) => `${l.chain}|${l.txid}|${l.asset ? l.asset.key : l.key}`;
export function build(results, prices, current, labels = new Map()) {
  const legs = [];
  const meta = new Map();
  for (const r of results) {
    for (const l of r.legs) {
      const label = l.fee ? null : labels.get(labelKey(l));
      if (label === 'ignore') continue;
      const qty = num(l.raw, l.asset.decimals);
      const p = l.asset.priceId ? prices.at(l.asset.priceId, l.ts) : null;
      legs.push({ ...l, qty, usd: p == null ? null : Math.abs(qty) * p, priceId: l.asset.priceId, symbol: l.asset.symbol, label });
      meta.set(l.asset.key, l.asset);
    }
    for (const b of r.balances) meta.set(b.asset.key, b.asset);
  }

  pairBridges(legs.filter((l) => !l.label));
  const moved = new Map(); // bridge id -> cost carried from one network to the other

  const groups = new Map();
  for (const l of legs) {
    const k = `${l.chain}|${l.txid}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(l);
  }
  const events = [];
  for (const ls of groups.values()) {
    const main = ls.filter((l) => !l.fee);
    const ins = main.filter((l) => l.raw > 0n);
    const outs = main.filter((l) => l.raw < 0n);
    apportion(ins, outs);
    const kind = ins.length && outs.length ? 'swap' : ins.length ? 'in' : outs.length ? 'out' : 'fee';
    events.push({ ts: Math.min(...ls.map((l) => l.ts)), txid: ls[0].txid, kind, legs: ls });
  }
  events.sort((a, b) => a.ts - b.ts || (a.txid < b.txid ? -1 : 1));

  const pos = new Map();
  // Cost that left with an 'own' move. Without it, the coins coming back are booked as a new purchase at that day's price.
  const parked = new Map();
  const issues = { inNoPrice: 0, outNoPrice: 0, overspent: 0 };
  const lines = [];
  for (const e of events) {
    // outflows first, then inflows, network fee last
    const order = [...e.legs].sort((a, b) => Number(a.fee) - Number(b.fee) || a.qty - b.qty);
    for (const l of order) {
      if (!pos.has(l.asset.key)) pos.set(l.asset.key, { qty: 0, cost: 0 });
      const p = pos.get(l.asset.key);
      const line = { ts: l.ts, chain: l.chain, txid: l.txid, key: l.asset.key, symbol: l.asset.symbol, kind: l.fee ? 'fee' : l.bridge ? 'bridge' : l.label === 'own' ? 'moved' : e.kind, qty: l.qty, usd: l.usd, cost: null, gain: null, alert: null, bridge: l.bridge, failed: !!l.failed };
      if (l.label === 'own' && l.qty < 0) { // left for an account of yours: the cost goes with it, nothing is realized
        const covered = Math.min(-l.qty, p.qty);
        const cost = p.qty > 0 ? (p.cost / p.qty) * covered : 0;
        p.qty -= covered;
        p.cost -= cost;
        line.cost = cost;
        const park = parked.get(l.asset.key) ?? { qty: 0, cost: 0 };
        park.qty += covered;
        park.cost += cost;
        parked.set(l.asset.key, park);
      } else if (l.label === 'own' && l.qty > 0) { // back from that account: the cost that left returns with the coins
        const park = parked.get(l.asset.key) ?? { qty: 0, cost: 0 };
        const fromPark = Math.min(l.qty, park.qty);
        const carried = park.qty > 0 ? (park.cost / park.qty) * fromPark : 0;
        park.qty -= fromPark;
        park.cost -= carried;
        const rest = l.qty - fromPark;
        const restCost = rest > 0 ? (l.usd ?? 0) * (rest / l.qty) : 0;
        p.qty += l.qty;
        p.cost += carried + restCost;
        line.cost = carried + restCost;
        if (rest > 0 && l.usd == null) { line.alert = 'no price: cost counted as zero'; issues.inNoPrice++; }
      } else if (l.bridge && l.qty < 0) {
        const covered = Math.min(-l.qty, p.qty);
        const cost = p.qty > 0 ? (p.cost / p.qty) * covered : 0;
        p.qty -= covered;
        p.cost -= cost;
        line.cost = cost;
        moved.set(l.bridge, cost);
      } else if (l.bridge && l.qty > 0 && moved.has(l.bridge)) {
        p.qty += l.qty;
        p.cost += moved.get(l.bridge);
        line.cost = moved.get(l.bridge);
      } else if (l.qty > 0) {
        p.qty += l.qty;
        p.cost += l.usd ?? 0;
        line.cost = l.usd;
        if (l.usd == null) { line.alert = 'no price: cost counted as zero'; issues.inNoPrice++; }
      } else {
        const q = -l.qty;
        const avg = p.qty > 0 ? p.cost / p.qty : 0;
        const covered = p.qty > 0 ? Math.min(q, p.qty) : 0;
        const cost = avg * covered;
        if (q > p.qty * (1 + 1e-9) + 1e-12) { line.alert = 'more left than the history shows: part has no cost'; issues.overspent++; }
        p.qty -= covered;
        p.cost -= cost;
        line.cost = cost;
        if (l.usd != null) line.gain = l.usd - cost;
        else { line.alert = 'no price: result not calculated'; issues.outNoPrice++; }
      }
      line.posQty = p.qty; // the position right after this move, for the chart
      line.posCost = p.cost;
      lines.push(line);
    }
  }

  // Check: balance rebuilt from history vs. balance the chain reports now (exact, in base units).
  const calc = new Map();
  const real = new Map();
  for (const r of results) for (const l of r.legs) calc.set(l.asset.key, (calc.get(l.asset.key) ?? 0n) + l.raw);
  for (const r of results) for (const b of r.balances) real.set(b.asset.key, (real.get(b.asset.key) ?? 0n) + b.raw);
  const truncated = new Set(results.filter((r) => r.truncated).map((r) => r.chain));
  const recon = new Map();
  for (const key of new Set([...calc.keys(), ...real.keys()])) {
    const c = calc.get(key) ?? 0n;
    const rb = real.get(key) ?? 0n;
    if (c === 0n && rb === 0n) continue;
    const diff = rb - c;
    const ok = diff <= 2n && diff >= -2n;
    const m = meta.get(key);
    if (m.noHistory) { recon.set(key, { ok: true, status: 'nohistory', diff }); continue; }
    recon.set(key, { ok, status: ok ? (m.derived ? 'derived' : 'ok') : truncated.has(m.chain) ? 'incomplete' : 'mismatch', diff });
  }

  const assets = [];
  const unpriced = [];
  for (const [key, asset] of meta) {
    const ls = lines.filter((l) => l.key === key);
    const qty = num(real.get(key) ?? 0n, asset.decimals);
    const price = asset.priceId ? current.get(asset.priceId) ?? null : null;
    const everPriced = ls.some((l) => l.usd != null);
    if (price == null && !everPriced) { if (qty > 0 || ls.length) unpriced.push(asset); continue; }
    if (qty === 0 && !ls.length) continue;
    const p = pos.get(key) ?? { qty: 0, cost: 0 };
    const value = price == null ? null : qty * price;
    const main = ls.filter((l) => l.kind !== 'fee');
    if (asset.noHistory) { // balance only: what it cost is unknown, so no result either
      assets.push({ key, asset, qty, price, value, cost: 0, avg: null, unrealized: null, ret: null, realized: 0, fees: 0, nBuys: 0, nSells: 0, marks: [], recon: recon.get(key) ?? { ok: true, status: 'nohistory', diff: 0n }, noHistory: true });
      continue;
    }
    const buys = main.filter((l) => l.qty > 0);
    const sells = main.filter((l) => l.qty < 0);
    assets.push({
      key, asset, qty, price, value,
      cost: p.cost, avg: p.qty > 0 && p.cost > 0 ? p.cost / p.qty : null,
      unrealized: value == null ? null : value - p.cost,
      ret: value != null && p.cost >= 0.01 ? (value - p.cost) / p.cost : null, // a cost of fractions of a cent makes the % meaningless
      realized: ls.reduce((a, l) => a + (l.gain ?? 0), 0),
      fees: ls.filter((l) => l.kind === 'fee').reduce((a, l) => a + (l.usd ?? 0), 0),
      nBuys: buys.length, nSells: sells.length,
      marks: main.filter((l) => l.usd != null && l.qty !== 0 && !l.bridge && l.kind !== 'moved').map((l) => ({ ts: l.ts, side: l.qty > 0 ? 'buy' : 'sell', qty: Math.abs(l.qty), price: l.usd / Math.abs(l.qty), gain: l.gain, txid: l.txid, chain: l.chain })),
      recon: recon.get(key) ?? { ok: true, status: 'ok', diff: 0n },
    });
  }
  assets.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));

  const months = new Map();
  for (const l of lines) {
    if (l.gain == null) continue;
    const m = new Date(l.ts * 1000).toISOString().slice(0, 7);
    months.set(m, (months.get(m) ?? 0) + l.gain);
  }

  return {
    assets, unpriced, lines, issues, months,
    recon: { total: assets.length, ok: assets.filter((a) => a.recon.ok).length },
    warnings: results.flatMap((r) => r.warnings),
    spam: results.reduce((a, r) => a + (r.spam ?? 0), 0),
  };
}

// Net worth, cost basis and the average cost of one asset over time.
const at = (series, t) => {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (series[mid][0] <= t) lo = mid + 1; else hi = mid; }
  return lo ? series[lo - 1][1] : null;
};

// Net worth and cost basis over time, from the ledger's own position after each move (so the chart
// agrees with the cost and result shown elsewhere). At a moment when an asset has no known price, that
// asset is left out of BOTH lines, instead of counting its cost with zero value (which drew false drops).
export function series(book, charts, now, keys = null) {
  const priced = new Set(book.assets.filter((a) => a.price != null).map((a) => a.key));
  const lines = book.lines.filter((l) => priced.has(l.key) && (!keys || keys.has(l.key)) && l.posQty != null);
  if (!lines.length) return [];
  const pid = new Map(book.assets.map((a) => [a.key, a.asset.priceId]));
  const priceNow = new Map(book.assets.map((a) => [a.key, a.price]));
  const ev = new Map(); // key -> [ts, qty, cost]
  for (const l of lines) {
    if (!ev.has(l.key)) ev.set(l.key, []);
    ev.get(l.key).push([l.ts, l.posQty, l.posCost]);
  }
  // Price over time per asset: the market chart plus the price of each of the user's own moves.
  const px = new Map();
  for (const [key] of ev) px.set(key, [...(charts.get(pid.get(key)) ?? [])]);
  for (const l of lines) if (l.usd != null && l.qty) px.get(l.key).push([l.ts, l.usd / Math.abs(l.qty)]);
  for (const list of px.values()) list.sort((a, b) => a[0] - b[0]);
  const priceAt = (list, t) => {
    const p = at(list, t);
    if (p != null) return p;
    const next = list.find(([ts]) => ts >= t); // before the first known price: take it if it is within 30 days
    return next && next[0] - t <= 30 * 86400 ? next[1] : null;
  };
  const last = (list, t) => { let r = null; for (const e of list) { if (e[0] > t) break; r = e; } return r; };
  const start = lines[0].ts - 86400;
  const stamps = new Set([start, now]);
  for (const l of lines) stamps.add(l.ts); // every move is a point, so steps land on the right day
  for (const [key] of ev) for (const [t] of charts.get(pid.get(key)) ?? []) if (t >= start && t < now) stamps.add(t);
  const out = [];
  for (const t of [...stamps].sort((a, b) => a - b)) {
    let value = 0;
    let cost = 0;
    let missing = 0;
    for (const [key, list] of ev) {
      const e = last(list, t);
      if (!e || !(e[1] > 0)) continue;
      const p = t === now ? priceNow.get(key) : priceAt(px.get(key), t);
      if (p == null) { missing++; continue; }
      value += e[1] * p;
      cost += Math.max(0, e[2]);
    }
    out.push({ ts: t, value, cost, missing });
  }
  return out;
}

export function avgSeries(book, key) {
  const out = [];
  let qty = 0;
  let cost = 0;
  for (const l of book.lines) {
    if (l.key !== key) continue;
    if (l.qty > 0) { qty += l.qty; cost += l.cost ?? 0; } else { const q = Math.min(-l.qty, qty); cost -= l.cost ?? 0; qty -= q; }
    out.push([l.ts, qty > 1e-12 && cost > 0 ? cost / qty : null]);
  }
  return out;
}
