// Solana DeFi read from current on-chain state (public RPC) and Kamino's public API.
//  - Orca Whirlpools and Raydium CLMM: a position is an NFT in the wallet; its account sits at a
//    program-derived address of ["position", nft mint]. Layouts from the programs' source code.
//  - Kamino Lend: obligations per market (API), with what was invested and the result (API /pnl).
//  - Kamino liquidity and Earn vault shares, Raydium pool LP tokens: priced from the share price.
import { uniAmounts } from './defi.js';

const ORCA = 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const RAYDIUM_CLMM = 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK';
const KLEND = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD';
const KAMINO = 'https://api.kamino.finance';
const RAYDIUM = 'https://api-v3.raydium.io';

// ---------- base58 ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58decode(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('bad base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
export function b58encode(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}

// ---------- program-derived addresses ----------
// An address is a PDA when sha256(seeds, bump, program, "ProgramDerivedAddress") is NOT a point of ed25519.
const P = 2n ** 255n - 19n;
const mod = (a) => ((a % P) + P) % P;
const pow = (b, e) => { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; } return r; };
const D = mod(-121665n * pow(121666n, P - 2n));
export function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  y = mod(y & ((1n << 255n) - 1n));
  const y2 = (y * y) % P;
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = (v * v % P) * v % P;
  const r = (u * v3 % P) * pow(u * (v3 * v3 % P) % P * v % P, (P - 5n) / 8n) % P;
  const check = (v * r % P) * r % P;
  return check === u || check === mod(-u);
}
const enc = new TextEncoder();
export async function pda(seeds, program) {
  const prog = b58decode(program);
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), prog, enc.encode('ProgramDerivedAddress')];
    const buf = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    if (!onCurve(h)) return b58encode(h);
  }
  throw new Error('no PDA');
}

// ---------- reading accounts ----------
const u8 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const le = (b, o, n) => { let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]); return v; };
const i32 = (b, o) => Number(BigInt.asIntN(32, le(b, o, 4)));
const key = (b, o) => b58encode(b.slice(o, o + 32));

// PublicNode allows 10 accounts per call; other RPCs allow 100.
const per = (rpc) => (rpc.includes('publicnode.com') ? 10 : 100);
async function accounts(net, rpc, keys, tag) {
  const out = new Map();
  for (let i = 0; i < keys.length; i += per(rpc)) {
    const part = keys.slice(i, i + per(rpc));
    const r = await net.json(rpc, { body: { jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [part, { encoding: 'base64' }] }, tag });
    (r.result.value || []).forEach((a, j) => { if (a) out.set(part[j], { owner: a.owner, data: u8(a.data[0]) }); });
  }
  return out;
}

async function mintDecimals(net, rpc, mints, tag) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += per(rpc)) {
    const part = mints.slice(i, i + per(rpc));
    const r = await net.json(rpc, { body: { jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [part, { encoding: 'jsonParsed' }] }, tag });
    (r.result.value || []).forEach((a, j) => { const d = a && a.data && a.data.parsed && a.data.parsed.info; if (d) out.set(part[j], d.decimals); });
  }
  return out;
}

// tokens: [{ mint, raw (BigInt), decimals }] held by the wallet.
export async function fetchRaw(net, rpc, addr, tokens) {
  const out = { addr, clmm: [], kamino: [], errors: [] };
  // 1. Orca and Raydium concentrated-liquidity positions (NFTs: amount 1, 0 decimals).
  const nfts = tokens.filter((t) => t.decimals === 0 && t.raw === 1n).map((t) => t.mint).slice(0, 150);
  if (nfts.length) {
    try {
      const cand = [];
      for (const m of nfts) {
        const seed = [enc.encode('position'), b58decode(m)];
        cand.push({ mint: m, prog: ORCA, at: await pda(seed, ORCA) }, { mint: m, prog: RAYDIUM_CLMM, at: await pda(seed, RAYDIUM_CLMM) });
      }
      const got = await accounts(net, rpc, cand.map((c) => c.at), addr);
      const pos = [];
      for (const c of cand) {
        const a = got.get(c.at);
        if (!a || a.owner !== c.prog) continue;
        const b = a.data;
        if (c.prog === ORCA) pos.push({ dex: 'Orca', mint: c.mint, pool: key(b, 8), liquidity: le(b, 72, 16), lower: i32(b, 88), upper: i32(b, 92), owedA: le(b, 112, 8), owedB: le(b, 136, 8) });
        else pos.push({ dex: 'Raydium', mint: c.mint, pool: key(b, 41), lower: i32(b, 73), upper: i32(b, 77), liquidity: le(b, 81, 16), owedA: le(b, 129, 8), owedB: le(b, 137, 8) });
      }
      const pools = await accounts(net, rpc, [...new Set(pos.map((p) => p.pool))], addr);
      const needDec = new Set();
      for (const p of pos) {
        const b = pools.get(p.pool)?.data;
        if (!b) continue;
        if (p.dex === 'Orca') Object.assign(p, { sqrt: le(b, 65, 16), tick: i32(b, 81), mintA: key(b, 101), mintB: key(b, 181) });
        else Object.assign(p, { mintA: key(b, 73), mintB: key(b, 105), decA: b[233], decB: b[234], sqrt: le(b, 253, 16), tick: i32(b, 269) });
        if (p.decA == null) { needDec.add(p.mintA); needDec.add(p.mintB); }
      }
      const dec = needDec.size ? await mintDecimals(net, rpc, [...needDec], addr) : new Map();
      for (const p of pos) {
        if (p.sqrt == null) continue;
        p.decA ??= dec.get(p.mintA);
        p.decB ??= dec.get(p.mintB);
        if (p.decA == null || p.decB == null) continue;
        // sqrt price is Q64.64 on both programs; the formula takes it in the Q96 form used by Uniswap.
        const amt = uniAmounts(p.liquidity, p.sqrt << 32n, p.lower, p.upper);
        out.clmm.push({ dex: p.dex, mint: p.mint, pool: p.pool, mintA: p.mintA, mintB: p.mintB, inRange: amt.inRange, amountA: amt.amount0 / 10 ** p.decA, amountB: amt.amount1 / 10 ** p.decB, feesA: Number(p.owedA) / 10 ** p.decA, feesB: Number(p.owedB) / 10 ** p.decB });
      }
    } catch (e) { out.errors.push(`Orca/Raydium positions: ${e.message}`); }
  }
  // 2. Kamino Lend: a plain obligation sits at a PDA per market, so one RPC call says which markets to ask.
  try {
    const markets = (await net.json(`${KAMINO}/v2/kamino-market`, { tag: addr })).filter((m) => m.isVisibleInUi !== false);
    const owner = b58decode(addr);
    const zero = new Uint8Array(32);
    const pdas = [];
    for (const m of markets) pdas.push(await pda([Uint8Array.of(0), Uint8Array.of(0), owner, b58decode(m.lendingMarket), zero, zero], KLEND));
    const exist = await accounts(net, rpc, pdas, addr);
    const ask = markets.filter((m, i) => exist.has(pdas[i]) || m.isPrimary);
    for (const m of ask) {
      const list = await net.json(`${KAMINO}/kamino-market/${m.lendingMarket}/users/${addr}/obligations`, { tag: addr });
      for (const o of list || []) {
        const s = o.refreshedStats || {};
        let pnl = null;
        try { pnl = await net.json(`${KAMINO}/v2/kamino-market/${m.lendingMarket}/obligations/${o.obligationAddress}/pnl`, { tag: addr }); } catch { /* no result for this one */ }
        out.kamino.push({ market: m.name, obligation: o.obligationAddress, tag: o.humanTag || String(o.obligationTag), deposit: Number(s.userTotalDeposit || 0), borrow: Number(s.userTotalBorrow || 0), net: Number(s.netAccountValue || 0), ltv: Number(s.loanToValue || 0), liqLtv: Number(s.liquidationLtv || 0), invested: pnl && pnl.invested ? Number(pnl.invested.usd) : null, pnl: pnl ? Number(pnl.usd) : null });
      }
    }
  } catch (e) { out.errors.push(`Kamino: ${e.message}`); }
  return out;
}

// Prices for share tokens that DefiLlama does not know: Kamino liquidity (kTokens) and Earn vault
// shares, and Raydium pool LP tokens. mints: unpriced Solana mints held. Returns Map mint -> { usd, label }.
export async function sharePrices(net, mints, tag) {
  const out = new Map();
  if (!mints.length) return out;
  const want = new Set(mints);
  try {
    const strategies = await net.json(`${KAMINO}/strategies?status=LIVE`, { tag });
    for (const s of strategies.filter((x) => want.has(x.shareMint)).slice(0, 20)) {
      const m = await net.json(`${KAMINO}/strategies/${s.address}/metrics`, { tag });
      if (m && m.sharePrice) out.set(s.shareMint, { usd: Number(m.sharePrice), label: `Kamino ${m.tokenA}-${m.tokenB} liquidity`, source: 'kamino' });
    }
  } catch { /* leave them unpriced */ }
  try {
    const vaults = await net.json(`${KAMINO}/kvaults/vaults`, { tag });
    for (const v of vaults.filter((x) => x.state && want.has(x.state.sharesMint)).slice(0, 20)) {
      const m = await net.json(`${KAMINO}/kvaults/${v.address}/metrics`, { tag });
      if (m && m.sharePrice) out.set(v.state.sharesMint, { usd: Number(m.sharePrice), label: `Kamino Earn vault`, source: 'kamino' });
    }
  } catch { /* leave them unpriced */ }
  const rest = mints.filter((m) => !out.has(m));
  for (let i = 0; i < rest.length; i += 20) {
    try {
      const r = await net.json(`${RAYDIUM}/pools/info/lps?lps=${rest.slice(i, i + 20).join(',')}`, { tag });
      for (const p of (r && r.data) || []) if (p && p.lpMint && p.lpPrice) out.set(p.lpMint.address, { usd: p.lpPrice, label: `Raydium ${p.mintA?.symbol}-${p.mintB?.symbol} LP`, source: 'raydium' });
    } catch { /* leave them unpriced */ }
  }
  return out;
}

export function value(raws, priceOf) {
  const clmm = [];
  const kamino = [];
  for (const r of raws) {
    for (const p of r.clmm) {
      const pa = priceOf(`solana:${p.mintA}`);
      const pb = priceOf(`solana:${p.mintB}`);
      const priced = pa != null && pb != null;
      clmm.push({ addr: r.addr, ...p, priced, value: priced ? p.amountA * pa + p.amountB * pb : null, feesValue: priced ? p.feesA * pa + p.feesB * pb : null });
    }
    for (const k of r.kamino) kamino.push({ addr: r.addr, ...k });
  }
  return { clmm, kamino, clmmValue: clmm.reduce((a, p) => a + (p.value ?? 0) + (p.feesValue ?? 0), 0), kaminoNet: kamino.reduce((a, k) => a + k.net, 0), errors: raws.flatMap((r) => r.errors) };
}

export const priceIds = (raws) => raws.flatMap((r) => r.clmm.flatMap((p) => [`solana:${p.mintA}`, `solana:${p.mintB}`]));
