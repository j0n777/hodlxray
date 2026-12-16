// Etherscan-compatible APIs (Routescan without a key, Etherscan with one) and plain JSON-RPC balances.
// Both return the same shape as the Blockscout reader in evm.js, so the rest of the code does not care.
const iso = (s) => new Date(Number(s) * 1000).toISOString();
const ref = (hash, contract) => ({ hash, is_contract: !!contract });

async function list(net, base, params, tag, maxPages) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const q = new URLSearchParams({ ...params, page: String(page), offset: '1000', sort: 'asc' });
    const d = await net.json(`${base}${base.includes('?') ? '&' : '?'}${q}`, { tag });
    if (d.status !== '1') {
      if (/no transactions found|no records found/i.test(String(d.message) + String(d.result))) return { items: out, truncated: false };
      throw new Error(`${new URL(base).host}: ${String(d.result || d.message).slice(0, 120)}`);
    }
    out.push(...d.result);
    if (d.result.length < 1000) return { items: out, truncated: false };
  }
  return { items: out, truncated: true };
}

export async function fetchScan(net, base, addr, key, maxPages = 10) {
  const k = key ? { apikey: key } : {};
  const one = (action, extra = {}) => list(net, base, { module: 'account', action, address: addr, ...k, ...extra }, addr, maxPages);
  const bal = await net.json(`${base}${base.includes('?') ? '&' : '?'}${new URLSearchParams({ module: 'account', action: 'balance', address: addr, tag: 'latest', ...k })}`, { tag: addr });
  if (bal.status !== '1') throw new Error(`${new URL(base).host}: ${String(bal.result || bal.message).slice(0, 120)}`);
  const [tx, itx, tt] = await Promise.all([one('txlist'), one('txlistinternal'), one('tokentx')]);
  // A transaction that carried call data went to a contract; that address is marked as one.
  const contractsCalled = new Set(tx.items.filter((t) => t.input && t.input !== '0x').map((t) => (t.to || '').toLowerCase()));
  const method = new Map(tx.items.map((t) => [t.hash, (t.functionName || '').split('(')[0] || null]));
  const txs = tx.items.map((t) => ({
    hash: t.hash, timestamp: iso(t.timeStamp), from: ref(t.from), to: t.to ? ref(t.to, contractsCalled.has(t.to.toLowerCase())) : null,
    value: t.value, fee: { value: String(BigInt(t.gasUsed || 0) * BigInt(t.gasPrice || 0)) }, status: t.isError === '0' && t.txreceipt_status !== '0' ? 'ok' : 'error',
    method: method.get(t.hash),
  }));
  const itxs = itx.items.map((t, i) => ({ transaction_hash: t.hash, index: t.traceId || String(i), timestamp: iso(t.timeStamp), from: ref(t.from, true), to: ref(t.to, false), value: t.value, success: t.isError === '0' }));
  const held = new Map();
  const me = addr.toLowerCase();
  const tts = tt.items.map((t) => {
    const token = { type: 'ERC-20', address_hash: t.contractAddress, symbol: t.tokenSymbol, name: t.tokenName, decimals: t.tokenDecimal, reputation: 'ok' };
    const v = BigInt(t.value || 0);
    const d = (t.to.toLowerCase() === me ? v : 0n) - (t.from.toLowerCase() === me ? v : 0n);
    const h = held.get(t.contractAddress.toLowerCase()) ?? { token, value: 0n };
    h.value += d;
    held.set(t.contractAddress.toLowerCase(), h);
    return { transaction_hash: t.hash, log_index: t.logIndex, timestamp: iso(t.timeStamp), token, total: { value: t.value }, from: ref(t.from, contractsCalled.has(t.from.toLowerCase())), to: ref(t.to, contractsCalled.has(t.to.toLowerCase())), method: method.get(t.hash) ?? null };
  });
  // These APIs have no free "token balances" call, so balances are rebuilt from the transfers.
  const toks = [...held.values()].filter((h) => h.value > 0n).map((h) => ({ token: h.token, value: String(h.value) }));
  return { addr, info: { coin_balance: bal.result }, txs, itxs, wds: [], tts, toks, derivedTokens: true, truncated: tx.truncated || itx.truncated || tt.truncated };
}

// A public token list (Uniswap token-list format), read when needed rather than copied into this code.
export async function tokenList(net, url, chainId) {
  const d = await net.json(url);
  const seen = new Set();
  return (d.tokens || []).filter((t) => t.chainId === chainId && !seen.has(t.address.toLowerCase()) && seen.add(t.address.toLowerCase())).map((t) => [t.address.toLowerCase(), t.decimals, String(t.symbol).slice(0, 16)]);
}

// Balances only: the native coin plus every token of a list, asked in JSON-RPC batches of 100.
export async function fetchBalances(net, rpc, addr, tokens) {
  const pad = addr.toLowerCase().slice(2).padStart(64, '0');
  const coin = await net.json(rpc, { body: { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [addr, 'latest'] }, tag: addr });
  const toks = [];
  for (let i = 0; i < tokens.length; i += 100) {
    const part = tokens.slice(i, i + 100);
    const res = await net.json(rpc, { body: part.map(([a], j) => ({ jsonrpc: '2.0', id: j, method: 'eth_call', params: [{ to: a, data: '0x70a08231' + pad }, 'latest'] })), tag: addr });
    for (const r of Array.isArray(res) ? res : []) {
      if (!r.result || r.result.length < 66) continue;
      const v = BigInt(r.result.slice(0, 66));
      if (v > 0n) { const [a, dec, sym] = part[r.id]; toks.push({ token: { type: 'ERC-20', address_hash: a, symbol: sym, name: sym, decimals: String(dec), reputation: 'ok' }, value: String(v) }); }
    }
  }
  return { addr, info: { coin_balance: String(BigInt(coin.result || '0x0')) }, txs: [], itxs: [], wds: [], tts: [], toks, noHistory: true, truncated: false };
}
