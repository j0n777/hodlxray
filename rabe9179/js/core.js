// Glue between the sources and the ledger. Used by the page and by the integration check.
import * as btc from './btc.js';
import * as xpub from './xpub.js';
import * as evm from './evm.js';
import * as sol from './sol.js';
import { build, series } from './ledger.js';
import { buildActivity } from './activity.js';
import * as defi from './defi.js';
import * as soldefi from './soldefi.js';
import { CHAINS } from './chains.js';
import { fetchScan, fetchBalances, tokenList } from './scan.js';

export const CONFIG = {
  esplora: 'https://mempool.space/api',
  // Tried in order when the default source fails (never when the visitor set a node of their own).
  backup: { esplora: ['https://blockstream.info/api'], ethRpc: ['https://1rpc.io/eth'] },
  evm: CHAINS,
  keys: { etherscan: null }, // set by the page when the visitor pastes a key; never stored outside the tab
  // rpc: a Solana RPC that answers browsers, given by the visitor (history and NFT positions).
  // Without it: holdings from Jupiter, account reads from PublicNode (which refuses token-account lists).
  solana: { rpc: null, holdings: 'https://lite-api.jup.ag/ultra/v1/holdings/', state: 'https://solana-rpc.publicnode.com' },
  // Blockscout's own JSON-RPC allows about 10 calls per hour without a key, so contract reads go elsewhere.
  ethRpc: 'https://ethereum-rpc.publicnode.com',
  // requests per second. Blockscout allows 300 per minute per IP; Solana's public RPC 40 per 10 s per method.
  limits: { default: 3, 'tokens.pancakeswap.finance': 2, 'lite-api.jup.ag': 2, 'solana-rpc.publicnode.com': 4, 'api.kamino.finance': 4, 'api-v3.raydium.io': 3, 'mempool.space': 4, 'blockstream.info': 4, '1rpc.io': 3, 'eth.blockscout.com': 4, 'base.blockscout.com': 4, 'arbitrum.blockscout.com': 4, 'explorer.optimism.io': 4, 'polygon.blockscout.com': 4, 'zksync.blockscout.com': 4, 'unichain.blockscout.com': 4, 'api.routescan.io': 2, 'api.etherscan.io': 3, 'bsc-rpc.publicnode.com': 4, 'coins.llama.fi': 4,  'ethereum-rpc.publicnode.com': 5, 'api.opensea.io': 2 },
  // These explorers' bot filter refuses requests with no Referer. They get this site's bare origin
  // (https://hodlxray.com/), which the browser already sends them as the Origin header.
  sendOrigin: ['base.blockscout.com', 'arbitrum.blockscout.com', 'polygon.blockscout.com'],
  maxWallets: 20,
  chartAssets: 15,
};

export function classify(text) {
  const a = text.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return { kind: 'evm', addr: a, tag: 'EVM' };
  if (xpub.isXpub(a)) return { kind: 'bitcoin', addr: a, tag: a.slice(0, 4).toUpperCase(), xpub: true };
  if (/^(bc1[ac-hj-np-z02-9]{11,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(a)) return { kind: 'bitcoin', addr: a, tag: 'BTC' };
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return { kind: 'solana', addr: a, tag: 'SOL' };
  return null;
}

const DEFAULT_SRC = { esplora: CONFIG.esplora, ethRpc: CONFIG.ethRpc };

// Runs fn with the configured source; if that is the default one and it fails, with each backup in turn.
async function withBackup(name, fn) {
  const list = CONFIG[name] === DEFAULT_SRC[name] ? [CONFIG[name], ...CONFIG.backup[name]] : [CONFIG[name]];
  let err;
  for (const src of list) {
    try { return await fn(src); } catch (e) { err = e; }
  }
  throw err;
}

export async function fetchWallet(net, w) {
  if (w.kind === 'bitcoin') return withBackup('esplora', (src) => fetchBitcoin(net, w, src));
  if (w.kind === 'solana') {
    try {
      const raw = await sol.fetchRaw(net, CONFIG.solana, w.addr);
      try { raw.defi = await soldefi.fetchRaw(net, CONFIG.solana.rpc || CONFIG.solana.state, w.addr, raw.tokens); } catch (e) { raw.defiError = e.message; }
      return raw;
    } catch (e) {
      if (e.status === 401 || e.status === 403) e.message = `The Solana RPC refused the request (HTTP ${e.status}). Check the RPC address or key on the checks tab.`;
      throw e;
    }
  }
  return fetchEvm(net, w.addr);
}

async function fetchBitcoin(net, w, src) {
  if (!w.xpub) return btc.fetchRaw(net, src, w.addr);
  // Addresses are derived here; only the derived addresses are looked up, never the extended key.
  const used = async (a) => { const i = await net.json(`${src}/address/${a}`, { tag: w.addr }); return i.chain_stats.tx_count + i.mempool_stats.tx_count > 0; };
  const { addresses, kind } = await xpub.scan(w.addr, used);
  const parts = [];
  for (const a of addresses) parts.push({ ...(await btc.fetchRaw(net, src, a)), owner: w.addr });
  return { addr: w.addr, xpub: true, kind, parts, derived: addresses.length };
}

const used = (r) => r.txs.length || r.tts.length || r.itxs.length || r.toks.length || BigInt(r.info.coin_balance || 0) > 0n;

// One 0x address is the same account on every EVM network, so each network is asked in parallel
// (different hosts, so they do not slow each other down). Networks where it was never used are dropped.
async function fetchEvm(net, addr) {
  const chains = {};
  const errors = {};
  await Promise.all(Object.entries(CONFIG.evm).map(async ([id, c]) => {
    try {
      let r;
      if (c.src === 'blockscout') {
        // Blockscout's /counters can say 0 for an active address while it recounts, so the lists themselves decide.
        r = await evm.fetchRaw(net, c.host, addr);
      } else if (c.src === 'scan') {
        r = await fetchScan(net, c.host, addr, null);
      } else if (CONFIG.keys.etherscan && c.keyed) {
        r = await fetchScan(net, c.keyed, addr, CONFIG.keys.etherscan);
      } else {
        r = await fetchBalances(net, c.rpc, addr, await tokenList(net, c.tokens, c.id));
      }
      if (used(r)) chains[id] = r;
    } catch (e) { errors[id] = e.message; }
  }));
  const raw = { addr, chains, errors };
  if (chains.ethereum) {
    try { raw.defi = await withBackup('ethRpc', (src) => defi.fetchRaw(net, src, addr)); } catch (e) { raw.defiError = e.message; }
  }
  if (!Object.keys(chains).length && Object.keys(errors).length) throw new Error(Object.entries(errors).map(([k, v]) => `${k}: ${v}`).join('; ').slice(0, 300));
  return raw;
}

const evmChains = (ws) => [...new Set(ws.flatMap((w) => Object.keys(w.raw.chains)))];
const evmBuild = (ws, id) => evm.build(id, CONFIG.evm[id], ws.filter((w) => w.raw.chains[id]).map((w) => w.raw.chains[id]));

function buildOne(w) {
  if (w.kind === 'bitcoin') return btc.build(w.raw.parts || [w.raw]);
  if (w.kind === 'solana') return sol.build([w.raw]);
  const parts = evmChains([w]).map((id) => evmBuild([w], id));
  return { legs: parts.flatMap((p) => p.legs), balances: parts.flatMap((p) => p.balances) };
}

// wallets: [{ kind, addr, raw }] already fetched. Returns the ledger for exactly that set.
export async function analyze(prices, wallets, now, labels = new Map()) {
  const results = [];
  const b = wallets.filter((w) => w.kind === 'bitcoin');
  const e = wallets.filter((w) => w.kind === 'evm');
  if (b.length) results.push(btc.build(b.flatMap((w) => w.raw.parts || [w.raw])));
  for (const id of evmChains(e)) results.push(evmBuild(e, id));
  const so = wallets.filter((w) => w.kind === 'solana');
  if (so.length) results.push(sol.build(so.map((w) => w.raw)));
  // Each wallet on its own, to list movements per wallet and spot transfers between them.
  const per = wallets.map((w) => ({ addr: w.addr, res: wallets.length === 1 ? { legs: results.flatMap((r) => r.legs), balances: results.flatMap((r) => r.balances) } : buildOne(w) }));
  const points = [];
  const ids = new Set();
  for (const p of per) for (const l of p.res.legs) if (l.asset.priceId) points.push([l.asset.priceId, l.ts]);
  for (const r of results) {
    for (const l of r.legs) if (l.asset.priceId) points.push([l.asset.priceId, l.ts]);
    for (const x of r.balances) if (x.asset.priceId && x.raw > 0n) ids.add(x.asset.priceId);
  }
  const defiRaws = e.filter((w) => w.raw.defi).map((w) => w.raw.defi);
  for (const id of defi.priceIds(defiRaws)) ids.add(id);
  const solDefiRaws = so.filter((w) => w.raw.defi).map((w) => w.raw.defi);
  for (const id of soldefi.priceIds(solDefiRaws)) ids.add(id);
  const raws = (id) => e.filter((w) => w.raw.chains[id]).map((w) => w.raw.chains[id]);
  const contractsUsed = evmChains(e).flatMap((id) => evm.contracts(id, CONFIG.evm[id], raws(id)));
  for (const c of contractsUsed) {
    for (const f of c.flows) ids.add(f.asset.priceId);
    for (const ev of c.events) if (ev.asset.priceId) points.push([ev.asset.priceId, ev.ts]);
  }
  const pairs = evmChains(e).flatMap((id) => evm.receipts(id, CONFIG.evm[id], raws(id)));
  for (const p of pairs) ids.add(p.given.priceId);
  await prices.historical(points);
  const current = await prices.current(ids);
  // Solana share tokens DefiLlama does not price (Kamino liquidity and vault shares, Raydium LP tokens).
  const unpricedSol = [...new Set(results.flatMap((r) => r.balances).filter((x) => x.asset.chain === 'solana' && x.raw > 0n && x.asset.priceId && !current.has(x.asset.priceId)).map((x) => x.asset.priceId.slice(7)))];
  const shares = so.length && unpricedSol.length ? await soldefi.sharePrices(prices.net, unpricedSol.slice(0, 60), so[0].addr) : new Map();
  for (const [mint, s] of shares) {
    current.set(`solana:${mint}`, s.usd);
    for (const r of results) for (const x of [...r.legs, ...r.balances]) if (x.asset.priceId === `solana:${mint}` && x.asset.autoName) { x.asset.symbol = s.label.split(' ').slice(1, 2).join(' ') || 'SHARE'; x.asset.name = s.label; x.asset.autoName = false; }
  }
  for (const r of [...results, ...per.map((p) => p.res)]) { // Solana tokens come without a ticker; DefiLlama knows it for the priced ones
    for (const x of [...r.legs, ...r.balances]) {
      if (x.asset.autoName && prices.symbols.has(x.asset.priceId)) { x.asset.symbol = x.asset.name = prices.symbols.get(x.asset.priceId); x.asset.autoName = false; }
    }
  }
  const book = build(results, prices, current, labels);
  book.balances = results.flatMap((r) => r.balances);
  book.defi = defi.value(defiRaws, (id) => current.get(id) ?? null);
  book.solDefi = soldefi.value(solDefiRaws, (id) => current.get(id) ?? null);
  for (const w of so) if (w.raw.defiError) book.warnings.push(`${w.addr}: Solana DeFi could not be read (${w.raw.defiError})`);
  for (const msg of book.solDefi.errors) book.warnings.push(msg);
  const bridged = new Set(book.lines.filter((l) => l.bridge).map((l) => `${l.chain}|${l.txid}`));
  book.contracts = evm.rateContracts(contractsUsed, (id) => current.get(id) ?? null, (id, t) => prices.at(id, t), bridged);
  // A Uniswap v3 pool with an open position of yours: what is inside is read from the position itself
  // (tokens plus uncollected fees), not estimated as "what you put in comes back one for one".
  for (const c of book.contracts) {
    if (c.chain !== 'ethereum') continue;
    const ps = book.defi.uni.filter((p) => p.pool && p.pool.toLowerCase() === c.address.toLowerCase() && p.priced);
    if (!ps.length) continue;
    c.inside = ps.reduce((a, p) => a + p.value + p.feesValue, 0);
    c.uncollected = ps.reduce((a, p) => a + p.feesValue, 0);
    c.insideFrom = 'position';
    c.positions = ps.length;
    c.open = true;
    c.result = c.took.then + c.inside - c.deposited.then;
    c.vsHold = c.took.now + c.inside - c.deposited.now;
  }
  book.receipts = evm.rateReceipts(pairs, book.balances, (id) => current.get(id) ?? null);
  book.receiptsValue = book.receipts.reduce((a, r) => a + (r.value ?? 0), 0);
  for (const w of e) {
    if (w.raw.defiError) book.warnings.push(`${w.addr}: DeFi positions could not be read (${w.raw.defiError})`);
    for (const [id, msg] of Object.entries(w.raw.errors || {})) book.warnings.push(`${w.addr} on ${CONFIG.evm[id].name}: not read (${msg})`);
  }
  book.chains = evmChains(e);
  const shown = new Set(book.assets.map((a) => a.key));
  book.activity = buildActivity(per.map((p) => ({ addr: p.addr, legs: p.res.legs })), (id, t) => prices.at(id, t), (key) => shown.has(key), labels);
  book.current = current;
  book.symbols = prices.symbols;
  const doubtful = book.assets.length ? [...prices.doubtful].filter((id) => results.some((r) => r.balances.some((x) => x.asset.priceId === id && x.raw > 0n))) : [];
  if (doubtful.length) book.warnings.push(`${doubtful.length} token${doubtful.length > 1 ? 's' : ''} had only a low-confidence price (a thin pool, often a copycat of a famous token) and count${doubtful.length > 1 ? '' : 's'} as having no price.`);
  book.warnings.push(...prices.warnings);
  const top = book.assets.filter((a) => a.asset.priceId).sort((x, y) => Math.max(y.value ?? 0, y.cost) - Math.max(x.value ?? 0, x.cost)).slice(0, CONFIG.chartAssets);
  const start = book.lines.length ? book.lines[0].ts - 86400 : now - 86400;
  const charts = top.length ? await prices.charts(top.map((a) => a.asset.priceId), start, now) : new Map();
  // An asset without a chart (beyond the top ones, or the source failed) falls back to the prices of its own moves.
  for (const a of book.assets) {
    if (a.asset.priceId && !(charts.get(a.asset.priceId) || []).length && a.marks.length) charts.set(a.asset.priceId, a.marks.map((m) => [m.ts, m.price]).sort((x, y) => x[0] - y[0]));
  }
  return { book, charts, series: series(book, charts, now) };
}
