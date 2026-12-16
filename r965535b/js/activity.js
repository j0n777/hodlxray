// Movement list per wallet, transfers between the listed wallets, and a few plain rules that
// point at moves worth a second look. The rules are heuristics, not verdicts.
import { pairBridges, labelKey } from './ledger.js';

const DAY = 86400;
const num = (raw, dec) => Number(raw) / 10 ** dec;

// perWallet: [{ addr, legs }] where legs were built with only that wallet as "own".
// priceAt(priceId, ts) -> USD or null. keep(assetKey) -> false for hidden (unpriced/spam) assets.
export function buildActivity(perWallet, priceAt, keep = () => true, labels = new Map()) {
  const rows = [];
  for (const { addr, legs } of perWallet) {
    for (const l of legs) {
      const qty = num(l.raw, l.asset.decimals);
      const p = l.asset.priceId ? priceAt(l.asset.priceId, l.ts) : null;
      rows.push({ ts: l.ts, addr, chain: l.chain, txid: l.txid, key: l.asset.key, symbol: l.asset.symbol, priceId: l.asset.priceId, qty, usd: p == null ? null : Math.abs(qty) * p, fee: !!l.fee, internal: false, swap: false, large: false, dust: false, hidden: !keep(l.asset.key), label: l.fee ? null : labels.get(labelKey(l)) ?? null });
    }
  }
  // Same transaction and asset: only the amount that left one listed wallet and arrived at another
  // is your own transfer. The remainder still crossed the edge (paid out, or received from outside).
  const byTx = new Map();
  for (const r of rows) {
    if (r.fee) continue;
    const k = `${r.chain}|${r.txid}|${r.key}`;
    if (!byTx.has(k)) byTx.set(k, []);
    byTx.get(k).push(r);
  }
  for (const list of byTx.values()) {
    const ins = list.filter((r) => r.qty > 0).map((r) => ({ r, left: r.qty }));
    const outs = list.filter((r) => r.qty < 0).map((r) => ({ r, left: -r.qty }));
    for (const o of outs) {
      for (const i of ins) {
        if (!(o.left > 0)) break;
        if (!(i.left > 0) || i.r.addr === o.r.addr) continue;
        const m = Math.min(o.left, i.left);
        o.left -= m;
        i.left -= m;
      }
    }
    const replace = new Map();
    for (const side of [...outs, ...ins]) {
      const full = Math.abs(side.r.qty);
      const moved = full - side.left;
      if (!(moved > full * 1e-9)) continue;
      if (!(side.left > full * 1e-9)) { side.r.internal = true; continue; }
      const sign = side.r.qty < 0 ? -1 : 1;
      const cut = (qty, internal) => ({ ...side.r, qty, usd: side.r.usd == null ? null : side.r.usd * (Math.abs(qty) / full), internal });
      replace.set(side.r, [cut(sign * moved, true), cut(sign * side.left, false)]);
    }
    if (!replace.size) continue;
    for (let i = rows.length - 1; i >= 0; i--) {
      const parts = replace.get(rows[i]);
      if (parts) rows.splice(i, 1, ...parts);
    }
  }
  // The same coin leaving one network and arriving on another: a bridge between your own holdings.
  pairBridges(rows.filter((r) => !r.internal && !r.hidden));
  for (const r of rows) if (r.bridge) r.internal = true;
  // A wallet that both sends and receives different assets in one transaction made a swap.
  const byWalletTx = new Map();
  for (const r of rows) {
    if (r.fee || r.internal) continue;
    const k = `${r.addr}|${r.chain}|${r.txid}`;
    if (!byWalletTx.has(k)) byWalletTx.set(k, []);
    byWalletTx.get(k).push(r);
  }
  for (const list of byWalletTx.values()) if (list.some((r) => r.qty > 0) && list.some((r) => r.qty < 0)) for (const r of list) r.swap = true;

  // Hidden assets took part in the swap detection above (ETH received for an unpriced token is a
  // swap, not new money) and leave the list here.
  for (const r of rows) if (r.label === 'own') r.internal = true;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].hidden) rows.splice(i, 1);
  rows.sort((a, b) => a.ts - b.ts);
  const moves = rows.filter((r) => !r.fee);
  const biggest = moves.reduce((m, r) => Math.max(m, r.internal ? 0 : r.usd ?? 0), 0);
  const largeFrom = Math.max(100, biggest * 0.25);
  for (const r of moves) {
    if (!r.internal && (r.usd ?? 0) >= largeFrom) r.large = true;
    if (!r.internal && !r.swap && r.qty > 0 && r.usd != null && r.usd < 1) r.dust = true;
  }

  // Emptied: in one UTC day a wallet sent out 90% or more of what it held of an asset.
  const flags = [];
  const bal = new Map();
  let i = 0;
  while (i < rows.length) {
    const d = Math.floor(rows[i].ts / DAY);
    const start = new Map(bal);
    const out = new Map();
    let j = i;
    for (; j < rows.length && Math.floor(rows[j].ts / DAY) === d; j++) {
      const r = rows[j];
      const k = `${r.addr}|${r.key}`;
      bal.set(k, (bal.get(k) ?? 0) + r.qty);
      if (r.fee || r.qty >= 0) continue;
      const o = out.get(k) ?? { qty: 0, usd: 0, own: 0, r };
      o.qty -= r.qty;
      o.usd += r.usd ?? 0;
      if (r.internal) o.own -= r.qty;
      out.set(k, o);
    }
    for (const [k, o] of out) {
      const had = start.get(k) ?? 0;
      if (had <= 0 || o.usd < 50) continue;
      const share = Math.min(1, o.qty / had);
      if (share < 0.9) continue;
      const own = o.own / o.qty >= 0.99;
      flags.push({ ts: o.r.ts, addr: o.r.addr, key: o.r.key, symbol: o.r.symbol, share, usd: o.usd, own, kind: 'emptied' });
    }
    i = j;
  }
  for (const r of moves) if (r.large) flags.push({ ts: r.ts, addr: r.addr, key: r.key, symbol: r.symbol, usd: r.usd, qty: r.qty, txid: r.txid, chain: r.chain, kind: 'large' });
  flags.sort((a, b) => b.ts - a.ts);
  return { rows, flags, largeFrom };
}

// Money put in and taken out. Counts moves that crossed the edge of the listed wallets and were
// not part of a swap. "then" is the dollar value on the day of each move; "now" is the same
// coins at today's price. priceNow(assetKey) -> USD or null.
export function flows(rows, priceNow) {
  const f = { inThen: 0, inNow: 0, outThen: 0, outNow: 0, swapped: 0, own: 0, n: 0, noPrice: 0 };
  for (const r of rows) {
    if (r.fee || r.label === 'ignore') continue;
    f.n++;
    if (r.internal) { if (r.qty > 0) f.own += r.usd ?? 0; continue; }
    if (r.swap) { if (r.qty < 0) f.swapped += r.usd ?? 0; continue; }
    const p = priceNow(r.key);
    if (r.usd == null) { f.noPrice++; continue; }
    const now = p == null ? 0 : Math.abs(r.qty) * p;
    if (r.qty > 0) { f.inThen += r.usd; f.inNow += now; } else { f.outThen += r.usd; f.outNow += now; }
  }
  return f;
}
