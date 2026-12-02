// DeFi positions read straight from the contracts with eth_call on a public Ethereum RPC. v0: Aave v3 account summary and Uniswap v3 liquidity positions, Ethereum mainnet.
const AAVE_POOL = '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2';
const UNI_NPM = '0xC36442b4a4522E871399CD717aBDD847Ab11FE88';
const UNI_FACTORY = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
const MAX128 = 'f'.repeat(32).padStart(64, '0');

const pad = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const uint = (n) => BigInt(n).toString(16).padStart(64, '0');
const words = (hex) => (hex.replace(/^0x/, '').match(/.{64}/g) || []);
const big = (w) => BigInt('0x' + (w || '0'));
const addrOf = (w) => '0x' + w.slice(24);

export function decodeString(hex) {
  const h = hex.replace(/^0x/, '');
  const bytes = (s) => { let out = ''; for (let i = 0; i + 1 < s.length; i += 2) { const c = parseInt(s.slice(i, i + 2), 16); if (c) out += String.fromCharCode(c); } return out; };
  if (h.length === 64) return bytes(h); // bytes32 symbol (old tokens)
  if (h.length < 128) return '';
  const len = Number(big(h.slice(64, 128)));
  return bytes(h.slice(128, 128 + len * 2));
}

// Token amounts held by a Uniswap v3 position, from its liquidity and price range.
export function uniAmounts(liquidity, sqrtPriceX96, tickLower, tickUpper) {
  const L = Number(liquidity);
  const sp = Number(sqrtPriceX96) / 2 ** 96;
  const sa = Math.pow(1.0001, tickLower / 2);
  const sb = Math.pow(1.0001, tickUpper / 2);
  if (sp <= sa) return { amount0: L * (1 / sa - 1 / sb), amount1: 0, inRange: false };
  if (sp >= sb) return { amount0: 0, amount1: L * (sb - sa), inRange: false };
  return { amount0: L * (1 / sp - 1 / sb), amount1: L * (sp - sa), inRange: true };
}

export async function fetchRaw(net, rpc, addr, maxPositions = 12) {
  const call = async (to, data, from) => (await net.json(rpc, { body: { jsonrpc: '2.0', id: 1, method: 'eth_call', params: [from ? { to, data, from } : { to, data }, 'latest'] }, tag: addr })).result;
  const out = { addr, aave: null, uni: [], more: 0 };

  const a = words(await call(AAVE_POOL, '0xbf92857c' + pad(addr)));
  if (a.length >= 6 && (big(a[0]) > 0n || big(a[1]) > 0n)) {
    out.aave = { collateral: Number(big(a[0])) / 1e8, debt: Number(big(a[1])) / 1e8, health: big(a[1]) === 0n ? null : Number(big(a[5])) / 1e18 };
  }

  const count = Number(big(words(await call(UNI_NPM, '0x70a08231' + pad(addr)))[0]));
  out.more = Math.max(0, count - maxPositions);
  const meta = new Map();
  const token = async (t) => {
    if (!meta.has(t)) {
      const dec = Number(big(words(await call(t, '0x313ce567'))[0]));
      const sym = decodeString(await call(t, '0x95d89b41').catch(() => '0x')) || t.slice(0, 8);
      meta.set(t, { address: t, decimals: dec, symbol: sym });
    }
    return meta.get(t);
  };
  // newest positions first
  for (let i = count - 1; i >= Math.max(0, count - maxPositions); i--) {
    const id = big(words(await call(UNI_NPM, '0x2f745c59' + pad(addr) + uint(i)))[0]);
    const p = words(await call(UNI_NPM, '0x99fbab88' + uint(id)));
    const liquidity = big(p[7]);
    const owed0 = big(p[10]);
    const owed1 = big(p[11]);
    if (liquidity === 0n && owed0 === 0n && owed1 === 0n) continue; // closed
    const t0 = await token(addrOf(p[2]));
    const t1 = await token(addrOf(p[3]));
    const fee = Number(big(p[4]));
    const tickLower = Number(BigInt.asIntN(24, big(p[5])));
    const tickUpper = Number(BigInt.asIntN(24, big(p[6])));
    const pool = addrOf(words(await call(UNI_FACTORY, '0x1698ee82' + pad(t0.address) + pad(t1.address) + uint(fee)))[0]);
    const sqrtP = big(words(await call(pool, '0x3850c7bd'))[0]);
    const amt = uniAmounts(liquidity, sqrtP, tickLower, tickUpper);
    // Uncollected fees: simulate collect() as the owner; fall back to the amounts already checkpointed.
    let f0 = owed0;
    let f1 = owed1;
    try {
      const c = words(await call(UNI_NPM, '0xfc6f7865' + uint(id) + pad(addr) + MAX128 + MAX128, addr));
      if (c.length >= 2) { f0 = big(c[0]); f1 = big(c[1]); }
    } catch { /* keep checkpointed amounts */ }
    out.uni.push({
      id: id.toString(), fee, inRange: amt.inRange, t0, t1, pool,
      amount0: amt.amount0 / 10 ** t0.decimals, amount1: amt.amount1 / 10 ** t1.decimals,
      fees0: Number(f0) / 10 ** t0.decimals, fees1: Number(f1) / 10 ** t1.decimals,
    });
  }
  return out;
}

// Adds dollar values. priceOf('ethereum:0x…') -> USD or null.
export function value(raws, priceOf) {
  const aave = [];
  const uni = [];
  for (const r of raws) {
    if (r.aave) aave.push({ addr: r.addr, ...r.aave });
    for (const p of r.uni) {
      const p0 = priceOf(`ethereum:${p.t0.address}`);
      const p1 = priceOf(`ethereum:${p.t1.address}`);
      const priced = p0 != null && p1 != null;
      uni.push({ addr: r.addr, ...p, priced, value: priced ? p.amount0 * p0 + p.amount1 * p1 : null, feesValue: priced ? p.fees0 * p0 + p.fees1 * p1 : null });
    }
  }
  return {
    aave, uni, more: raws.reduce((a, r) => a + r.more, 0),
    uniValue: uni.reduce((a, p) => a + (p.value ?? 0) + (p.feesValue ?? 0), 0),
    aaveDebt: aave.reduce((a, p) => a + p.debt, 0), aaveCollateral: aave.reduce((a, p) => a + p.collateral, 0),
  };
}

export const priceIds = (raws) => raws.flatMap((r) => r.uni.flatMap((p) => [`ethereum:${p.t0.address}`, `ethereum:${p.t1.address}`]));
