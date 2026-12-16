// Solana. What is held now comes from Jupiter's public holdings API (no key). The history needs a
// Solana RPC that answers browsers: the official public RPC refuses any request that carries an
// Origin header, so the visitor brings one (Helius, QuickNode, their own node). With it, the page
// reads balances before and after each transaction, without interpreting programs.
export const SOL = { key: 'solana:native', chain: 'solana', symbol: 'SOL', name: 'Solana', decimals: 9, priceId: 'coingecko:solana' };
const PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];

const call = async (net, rpc, method, params, tag) => (await net.json(rpc, { body: { jsonrpc: '2.0', id: 1, method, params }, tag })).result;

export async function fetchRaw(net, cfg, addr, maxTx = 600) {
  const rpc = cfg.rpc;
  if (!rpc) {
    const h = await net.json(cfg.holdings + addr, { tag: addr });
    const tokens = [];
    for (const [mint, accs] of Object.entries(h.tokens || {})) for (const a of accs) tokens.push({ account: a.account, mint, raw: BigInt(a.amount), decimals: a.decimals });
    return { addr, lamports: BigInt(h.amount || 0), tokens, txs: [], truncated: false, missing: 0, noHistory: true };
  }
  const lamports = BigInt((await call(net, rpc, 'getBalance', [addr], addr)).value);
  const tokens = [];
  for (const programId of PROGRAMS) {
    const res = await call(net, rpc, 'getTokenAccountsByOwner', [addr, { programId }, { encoding: 'jsonParsed' }], addr);
    for (const acc of res.value) {
      const info = acc.account.data.parsed.info;
      tokens.push({ account: acc.pubkey, mint: info.mint, raw: BigInt(info.tokenAmount.amount), decimals: info.tokenAmount.decimals });
    }
  }
  // Incoming token transfers only mention the token account, not the owner, so those are listed too.
  const targets = [addr, ...tokens.filter((t) => t.decimals > 0).slice(0, 20).map((t) => t.account)];
  const sigs = new Map();
  let truncated = false;
  for (const target of targets) {
    let before;
    for (;;) {
      const page = await call(net, rpc, 'getSignaturesForAddress', [target, before ? { limit: 1000, before } : { limit: 1000 }], addr);
      for (const s of page) sigs.set(s.signature, s.blockTime ?? 0);
      if (page.length < 1000) break;
      if (sigs.size >= maxTx) { truncated = true; break; }
      before = page[page.length - 1].signature;
    }
  }
  let list = [...sigs.keys()].sort((a, b) => sigs.get(b) - sigs.get(a));
  if (list.length > maxTx) { truncated = true; list = list.slice(0, maxTx); }
  const txs = [];
  let missing = 0;
  const one = async (sig) => {
    const t = await call(net, rpc, 'getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }], addr).catch(() => null);
    if (!t || !t.meta) { missing++; return; }
    const tok = (side) => (t.meta[side] || []).map((b) => ({ owner: b.owner, mint: b.mint, raw: b.uiTokenAmount.amount, decimals: b.uiTokenAmount.decimals }));
    txs.push({
      sig, ts: t.blockTime, fee: t.meta.fee,
      keys: t.transaction.message.accountKeys.map((k) => (typeof k === 'string' ? k : k.pubkey)),
      pre: t.meta.preBalances, post: t.meta.postBalances, preTok: tok('preTokenBalances'), postTok: tok('postTokenBalances'),
    });
  };
  for (let i = 0; i < list.length; i += 4) await Promise.all(list.slice(i, i + 4).map(one));
  return { addr, lamports, tokens, txs, truncated, missing };
}

export function build(raws) {
  const own = new Set(raws.map((r) => r.addr));
  const res = { chain: 'solana', legs: [], balances: [], warnings: [], truncated: false, spam: 0 };
  const noHistory = raws.some((r) => r.noHistory);
  const sol = noHistory ? { ...SOL, noHistory } : SOL;
  const assets = new Map();
  const mintAsset = (mint, decimals) => {
    const key = `solana:${mint}`;
    if (!assets.has(key)) assets.set(key, { key, chain: 'solana', symbol: mint.slice(0, 4) + '…', name: mint, decimals, priceId: key, autoName: true, noHistory });
    return assets.get(key);
  };
  const seen = new Set();
  for (const r of raws) {
    if (r.truncated) { res.truncated = true; res.warnings.push(`${r.addr}: history is too long for v0 and was cut; results for this wallet are incomplete`); }
    if (r.missing) { res.truncated = true; res.warnings.push(`${r.addr}: ${r.missing} transactions did not come back from the Solana RPC; results are incomplete`); }
    res.balances.push({ asset: sol, raw: r.lamports, addr: r.addr });
    for (const t of r.tokens) if (t.decimals > 0 && t.raw > 0n) res.balances.push({ asset: mintAsset(t.mint, t.decimals), raw: t.raw, addr: r.addr });
    for (const t of r.txs) {
      if (seen.has(t.sig) || !t.ts) continue;
      seen.add(t.sig);
      let delta = 0n;
      t.keys.forEach((k, i) => { if (own.has(k)) delta += BigInt(t.post[i]) - BigInt(t.pre[i]); });
      if (own.has(t.keys[0])) { // fee payer
        const fee = BigInt(t.fee);
        if (fee) res.legs.push({ chain: 'solana', txid: t.sig, ts: t.ts, asset: SOL, raw: -fee, fee: true });
        delta += fee;
      }
      if (delta) res.legs.push({ chain: 'solana', txid: t.sig, ts: t.ts, asset: SOL, raw: delta, fee: false });
      const tok = new Map();
      for (const [side, sign] of [[t.preTok, -1n], [t.postTok, 1n]]) {
        for (const b of side) {
          if (!own.has(b.owner) || !(b.decimals > 0)) continue; // decimals 0 = NFT, out of v0
          const cur = tok.get(b.mint) ?? { raw: 0n, decimals: b.decimals };
          cur.raw += sign * BigInt(b.raw);
          tok.set(b.mint, cur);
        }
      }
      for (const [mint, v] of tok) if (v.raw) res.legs.push({ chain: 'solana', txid: t.sig, ts: t.ts, asset: mintAsset(mint, v.decimals), raw: v.raw, fee: false });
    }
  }
  return res;
}
