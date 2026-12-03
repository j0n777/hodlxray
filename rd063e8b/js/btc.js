// Bitcoin by address through an Esplora API (mempool.space or your own node).
export const BTC = { key: 'bitcoin:btc', chain: 'bitcoin', symbol: 'BTC', name: 'Bitcoin', decimals: 8, priceId: 'coingecko:bitcoin' };

export async function fetchRaw(net, base, addr, maxPages = 200) {
  const info = await net.json(`${base}/address/${addr}`, { tag: addr });
  const cs = info.chain_stats;
  const txs = [];
  let url = `${base}/address/${addr}/txs/chain`;
  for (let i = 0; i < maxPages && txs.length < cs.tx_count; i++) {
    const page = await net.json(url, { tag: addr });
    if (!page.length) break;
    txs.push(...page);
    url = `${base}/address/${addr}/txs/chain/${page[page.length - 1].txid}`;
  }
  return { addr, sat: BigInt(cs.funded_txo_sum) - BigInt(cs.spent_txo_sum), expected: cs.tx_count, txs };
}

// raws: results of fetchRaw for the addresses in view. Moves between them cancel out.
export function build(raws) {
  const own = new Set(raws.map((r) => r.addr));
  const txs = new Map();
  const res = { chain: 'bitcoin', legs: [], balances: [], warnings: [], truncated: false };
  for (const r of raws) {
    for (const t of r.txs) txs.set(t.txid, t);
    if (r.txs.length < r.expected) {
      res.truncated = true;
      res.warnings.push(`${r.addr}: history incomplete (${r.txs.length} of ${r.expected} transactions)`);
    }
    res.balances.push({ asset: BTC, raw: r.sat, addr: r.owner || r.addr });
  }
  for (const t of txs.values()) {
    if (!t.status || !t.status.confirmed) continue;
    const ts = t.status.block_time;
    let out = 0n;
    let inn = 0n;
    for (const v of t.vout) if (own.has(v.scriptpubkey_address)) out += BigInt(v.value);
    for (const v of t.vin) if (v.prevout && own.has(v.prevout.scriptpubkey_address)) inn += BigInt(v.prevout.value);
    let move = out - inn;
    if (inn > 0n) {
      const fee = BigInt(t.fee);
      res.legs.push({ chain: 'bitcoin', txid: t.txid, ts, asset: BTC, raw: -fee, fee: true });
      move += fee;
    }
    if (move !== 0n) res.legs.push({ chain: 'bitcoin', txid: t.txid, ts, asset: BTC, raw: move, fee: false });
  }
  return res;
}
