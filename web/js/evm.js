// EVM chains through the Blockscout API v2 (free, no key): the native coin and ERC-20 tokens.
// scan.js returns the same shape from Etherscan-compatible APIs and from plain RPC.
const ts = (s) => Math.floor(Date.parse(s) / 1000);
const lower = (x) => ((x && x.hash) || '').toLowerCase();
const spam = (tok) => (tok.reputation != null && tok.reputation !== 'ok') || tok.is_scam === true;
// Blockscout sets is_contract on an EIP-7702 delegated EOA because the account carries code.
// The address is still a person's wallet: a transfer there is a payment, not a protocol deposit.
const protocol = (a) => !!(a && a.is_contract && a.proxy_type !== 'eip7702');

class Truncated extends Error {}

// A page that still fails after the retries ends that list where it is: what was read is kept and
// the list is marked cut, so one slow page of a busy wallet does not lose the whole network.
async function pages(net, url, maxPages, tag) {
  const items = [];
  let params = null;
  for (let i = 0; i < maxPages; i++) {
    const u = params ? url + (url.includes('?') ? '&' : '?') + new URLSearchParams(params) : url;
    let d;
    try { d = await net.json(u, { tag }); } catch (e) { return { items, truncated: true, failed: e.message }; }
    items.push(...(d.items || []));
    params = d.next_page_params;
    if (!params) return { items, truncated: false };
  }
  return { items, truncated: true };
}

// Reads up to `maxPages` pages (50 items each) per list. The five lists run side by side;
// the per-host pacing in Net keeps the total under the source's limit.
export async function fetchRaw(net, host, addr, maxPages = 20) {
  const a = `${host.replace(/\/$/, '')}/api/v2/addresses/${addr}`;
  const info = await net.json(a, { tag: addr });
  const none = { items: [], truncated: false };
  const [txs, itxs, wds, tts, toks] = await Promise.all([
    pages(net, `${a}/transactions`, maxPages, addr),
    pages(net, `${a}/internal-transactions`, maxPages, addr),
    info.has_beacon_chain_withdrawals ? pages(net, `${a}/withdrawals`, maxPages, addr) : none,
    pages(net, `${a}/token-transfers?type=ERC-20`, maxPages, addr),
    pages(net, `${a}/tokens?type=ERC-20`, maxPages, addr),
  ]);
  // Without the token list the balances are unknown, so that one failing still fails the network.
  if (toks.failed && !toks.items.length) throw new Error(toks.failed);
  return {
    addr, info, txs: txs.items, itxs: itxs.items, wds: wds.items, tts: tts.items, toks: toks.items,
    truncated: txs.truncated || itxs.truncated || wds.truncated || tts.truncated || toks.truncated,
    failed: [txs, itxs, wds, tts, toks].map((x) => x.failed).filter(Boolean)[0] || null,
  };
}

export function build(chain, cfg, raws) {
  const own = new Set(raws.map((r) => r.addr.toLowerCase()));
  const res = { chain, legs: [], balances: [], warnings: [], truncated: false, spam: 0 };
  const noHistory = raws.some((r) => r.noHistory);
  const derived = raws.some((r) => r.derivedTokens);
  const native = { key: `${chain}:native`, chain, symbol: cfg.nativeSymbol, name: cfg.nativeName, decimals: 18, priceId: cfg.nativePrice, noHistory };
  const assets = new Map();
  const spamSet = new Set();
  const tokenAsset = (tok) => {
    const addr = tok.address_hash.toLowerCase();
    const key = `${chain}:${addr}`;
    if (!assets.has(key)) {
      assets.set(key, { key, chain, symbol: tok.symbol || addr.slice(0, 8), name: tok.name || tok.symbol || addr, decimals: Number(tok.decimals || 0), priceId: `${cfg.llama}:${addr}`, noHistory, derived });
    }
    return assets.get(key);
  };
  const nativeMoves = new Map();
  const fees = new Map();
  const tokenMoves = new Map();

  for (const r of raws) {
    if (r.truncated) {
      res.truncated = true;
      res.warnings.push(r.failed
        ? `${r.addr} on ${cfg.name || chain}: the explorer stopped answering part way (${r.failed}); balances are complete, history and results are not`
        : `${r.addr} on ${cfg.name || chain}: history is too long and was cut; balances are complete, history and results are not`);
    }
    for (const t of r.txs) {
      if (!t.timestamp) continue; // still pending
      const frm = lower(t.from);
      const to = lower(t.to);
      const v = BigInt(t.value || 0);
      const when = ts(t.timestamp);
      if (own.has(frm)) fees.set(t.hash, { ts: when, fee: BigInt((t.fee && t.fee.value) || 0), failed: t.status !== 'ok' });
      if (t.status === 'ok' && v) {
        nativeMoves.set(`${t.hash}|top`, { txid: t.hash, ts: when, d: (own.has(to) ? v : 0n) - (own.has(frm) ? v : 0n) });
      }
    }
    for (const t of r.itxs) {
      if (t.success === false || !t.timestamp) continue;
      const frm = lower(t.from);
      const to = lower(t.to);
      const v = BigInt(t.value || 0);
      nativeMoves.set(`${t.transaction_hash}|${t.index}|${frm}|${to}|${t.value}`, { txid: t.transaction_hash, ts: ts(t.timestamp), d: (own.has(to) ? v : 0n) - (own.has(frm) ? v : 0n) });
    }
    for (const w of r.wds) {
      nativeMoves.set(`wd|${w.index}`, { txid: `withdrawal-${w.index}`, ts: ts(w.timestamp), d: BigInt(w.amount) });
    }
    for (const t of r.tts) {
      const tok = t.token;
      if (!tok || tok.type !== 'ERC-20' || !t.timestamp) continue;
      if (spam(tok)) { spamSet.add(tok.address_hash.toLowerCase()); continue; }
      const frm = lower(t.from);
      const to = lower(t.to);
      const v = BigInt((t.total && t.total.value) || 0);
      tokenMoves.set(`${t.transaction_hash}|${t.log_index}`, { txid: t.transaction_hash, ts: ts(t.timestamp), asset: tokenAsset(tok), d: (own.has(to) ? v : 0n) - (own.has(frm) ? v : 0n) });
    }
    res.balances.push({ asset: native, raw: BigInt(r.info.coin_balance || 0), addr: r.addr });
    for (const b of r.toks) {
      const tok = b.token;
      if (!tok || tok.type !== 'ERC-20') continue;
      if (spam(tok)) { spamSet.add(tok.address_hash.toLowerCase()); continue; }
      const asset = tokenAsset(tok);
      // The explorer's 24h trading volume for this token (all markets), when it knows one.
      if (tok.volume_24h != null && Number.isFinite(Number(tok.volume_24h))) asset.volume24h = Number(tok.volume_24h);
      res.balances.push({ asset, raw: BigInt(b.value || 0), addr: r.addr });
    }
  }
  for (const [txid, f] of fees) if (f.fee) res.legs.push({ chain, txid, ts: f.ts, asset: native, raw: -f.fee, fee: true, failed: f.failed });
  for (const m of nativeMoves.values()) if (m.d) res.legs.push({ chain, txid: m.txid, ts: m.ts, asset: native, raw: m.d, fee: false });
  for (const m of tokenMoves.values()) if (m.d) res.legs.push({ chain, txid: m.txid, ts: m.ts, asset: m.asset, raw: m.d, fee: false });
  res.spam = spamSet.size;
  return res;
}

// Every smart contract these wallets sent funds to or got funds from, with what went each way.
// It does not depend on knowing the protocol: a contract that received more than it gave back
// is a candidate for "your funds are still in there" (staking, a pool, a vault, a bridge).
const IN_WORDS = /deposit|stake|supply|lock|addliquidity|mint|bond|delegate|join|provide|wrap/i;
const OUT_WORDS = /withdraw|unstake|redeem|claim|exit|removeliquidity|collect|burn|unwrap|harvest/i;

export function contracts(chain, cfg, raws) {
  const own = new Set(raws.map((r) => r.addr.toLowerCase()));
  const native = { key: `${chain}:native`, symbol: cfg.nativeSymbol, decimals: 18, priceId: cfg.nativePrice };
  const map = new Map();
  const entry = (a, when) => {
    const hash = lower(a);
    if (!map.has(hash)) map.set(hash, { chain, address: a.hash, name: a.name || null, verified: !!a.is_verified, methods: new Set(), n: 0, first: when, last: when, flows: new Map(), events: [] });
    const e = map.get(hash);
    e.first = Math.min(e.first, when);
    e.last = Math.max(e.last, when);
    return e;
  };
  const flow = (e, asset, dir, v, when, txid) => {
    if (!e.flows.has(asset.key)) e.flows.set(asset.key, { asset, out: 0n, in: 0n });
    e.flows.get(asset.key)[dir] += v;
    e.events.push({ ts: when, txid, asset, dir, v });
  };
  const method = (e, m) => { if (m && !/^0x/.test(m)) e.methods.add(m); };
  const seen = new Set();
  for (const r of raws) {
    for (const t of r.txs) {
      if (!t.timestamp || !t.to || !protocol(t.to) || own.has(lower(t.to)) || !own.has(lower(t.from)) || seen.has('t' + t.hash)) continue;
      seen.add('t' + t.hash);
      const e = entry(t.to, ts(t.timestamp));
      e.n++;
      method(e, t.method);
      const v = BigInt(t.value || 0);
      if (t.status === 'ok' && v) flow(e, native, 'out', v, ts(t.timestamp), t.hash);
    }
    for (const t of r.itxs) {
      const k = `i${t.transaction_hash}|${t.index}`;
      if (t.success === false || !t.timestamp || !t.from || !protocol(t.from) || own.has(lower(t.from)) || !own.has(lower(t.to)) || seen.has(k)) continue;
      seen.add(k);
      const v = BigInt(t.value || 0);
      if (v) flow(entry(t.from, ts(t.timestamp)), native, 'in', v, ts(t.timestamp), t.transaction_hash);
    }
    for (const t of r.tts) {
      const tok = t.token;
      const k = `x${t.transaction_hash}|${t.log_index}`;
      if (!tok || tok.type !== 'ERC-20' || !t.timestamp || spam(tok) || seen.has(k)) continue;
      seen.add(k);
      const v = BigInt((t.total && t.total.value) || 0);
      if (!v) continue;
      const addr = tok.address_hash.toLowerCase();
      const asset = { key: `${chain}:${addr}`, symbol: tok.symbol || addr.slice(0, 8), decimals: Number(tok.decimals || 0), priceId: `${cfg.llama}:${addr}` };
      const fromOwn = own.has(lower(t.from));
      const toOwn = own.has(lower(t.to));
      const when = ts(t.timestamp);
      if (fromOwn && !toOwn && protocol(t.to)) { const e = entry(t.to, when); flow(e, asset, 'out', v, when, t.transaction_hash); method(e, t.method); }
      if (toOwn && !fromOwn && protocol(t.from)) { const e = entry(t.from, when); flow(e, asset, 'in', v, when, t.transaction_hash); method(e, t.method); }
    }
  }
  return [...map.values()].filter((e) => e.flows.size).map((e) => ({ ...e, methods: [...e.methods], flows: [...e.flows.values()] }));
}

// Money in and out of each contract, transaction by transaction:
//  - a transaction where you sent the contract something and it gave you a different token back is a trade;
//  - otherwise what you sent is a deposit, and what came back is your deposit returning (up to what you put
//    in of that token) or earnings (anything beyond that, or a token you never deposited there).
// Each amount is valued at the price of its own day ("then") and at today's price ("now").
// priceNow(priceId) and priceAt(priceId, ts) -> USD or null.
// skip: set of `${chain}|${txid}` already explained elsewhere (bridges to a wallet in the list).
export function rateContracts(list, priceNow, priceAt = () => null, skip = new Set()) {
  const out = [];
  for (const c of list) {
    const tot = { dep: [0, 0], wd: [0, 0], earn: [0, 0], swapped: 0 };
    const pos = new Map(); // asset key -> { asset, dep, back } in base units
    const earned = new Map();
    const txs = new Map();
    let bridged = 0;
    for (const ev of c.events) { if (skip.has(`${c.chain}|${ev.txid}`)) { bridged++; continue; } if (!txs.has(ev.txid)) txs.set(ev.txid, { ts: ev.ts, list: [] }); txs.get(ev.txid).list.push(ev); }
    let unpriced = 0;
    const val = (ev, raw = ev.v) => {
      const q = Number(raw) / 10 ** ev.asset.decimals;
      const pt = priceAt(ev.asset.priceId, ev.ts);
      const pn = priceNow(ev.asset.priceId);
      if (pt == null && pn == null) unpriced++;
      return [q * (pt ?? pn ?? 0), q * (pn ?? 0)];
    };
    const add = (t, [a, b]) => { t[0] += a; t[1] += b; };
    for (const { list: evs } of [...txs.values()].sort((a, b) => a.ts - b.ts)) {
      const outs = evs.filter((e) => e.dir === 'out');
      const ins = evs.filter((e) => e.dir === 'in');
      if (outs.length && ins.some((i) => !outs.some((o) => o.asset.key === i.asset.key))) {
        for (const o of outs) tot.swapped += val(o)[0];
        continue;
      }
      for (const o of outs) {
        const p = pos.get(o.asset.key) ?? { asset: o.asset, dep: 0n, back: 0n };
        p.dep += o.v;
        pos.set(o.asset.key, p);
        add(tot.dep, val(o));
      }
      for (const i of ins) {
        const p = pos.get(i.asset.key);
        const room = p ? (p.dep > p.back ? p.dep - p.back : 0n) : 0n;
        const back = i.v < room ? i.v : room;
        if (back > 0n) { p.back += back; add(tot.wd, val(i, back)); }
        if (i.v > back) {
          add(tot.earn, val(i, i.v - back));
          const g = earned.get(i.asset.key) ?? { symbol: i.asset.symbol, qty: 0 };
          g.qty += Number(i.v - back) / 10 ** i.asset.decimals;
          earned.set(i.asset.key, g);
        }
      }
    }
    let stillNow = 0;
    const left = [];
    for (const p of pos.values()) {
      if (p.dep <= p.back) continue;
      const q = Number(p.dep - p.back) / 10 ** p.asset.decimals;
      const pn = priceNow(p.asset.priceId);
      if (pn != null) stillNow += q * pn;
      left.push({ symbol: p.asset.symbol, qty: q, priced: pn != null });
    }
    if (!tot.dep[0] && !tot.dep[1] && !tot.wd[0] && !tot.earn[0] && !tot.swapped) continue;
    const words = c.methods.join(' ');
    const open = stillNow >= 20;
    const took = { then: tot.wd[0] + tot.earn[0], now: tot.wd[1] + tot.earn[1] };
    out.push({
      took, inside: stillNow, insideFrom: 'estimate', vsHold: took.now + stillNow - tot.dep[1],
      ...c, events: undefined, deposited: { then: tot.dep[0], now: tot.dep[1] }, withdrawn: { then: tot.wd[0], now: tot.wd[1] }, earnings: { then: tot.earn[0], now: tot.earn[1], tokens: [...earned.values()] },
      swapped: tot.swapped, still: stillNow, left, open, unpriced, bridged,
      result: took.then + stillNow - tot.dep[0],
      hint: IN_WORDS.test(words) ? 'deposit' : OUT_WORDS.test(words) ? 'withdraw' : null,
    });
  }
  return out.sort((a, b) => Number(b.open) - Number(a.open) || b.still - a.still || b.deposited.then - a.deposited.then);
}

// Receipt tokens: a token with no market price that you received in the very transaction where you
// handed over another token (a stake, a deposit). The transactions are the evidence; the name is only a hint.
export function receipts(chain, cfg, raws) {
  const own = new Set(raws.map((r) => r.addr.toLowerCase()));
  const byTx = new Map();
  const seen = new Set();
  for (const r of raws) {
    for (const t of r.tts) {
      const tok = t.token;
      const k = `${t.transaction_hash}|${t.log_index}`;
      if (!tok || tok.type !== 'ERC-20' || !t.timestamp || spam(tok) || seen.has(k)) continue;
      seen.add(k);
      const v = BigInt((t.total && t.total.value) || 0);
      const d = (own.has(lower(t.to)) ? v : 0n) - (own.has(lower(t.from)) ? v : 0n);
      if (!d) continue;
      const addr = tok.address_hash.toLowerCase();
      if (!byTx.has(t.transaction_hash)) byTx.set(t.transaction_hash, { ts: ts(t.timestamp), method: null, tokens: new Map(), minted: new Set() });
      const e = byTx.get(t.transaction_hash);
      if (d > 0n && /^0x0{40}$/.test(lower(t.from))) e.minted.add(addr); // created for you in this transaction
      if (t.method && !/^0x/.test(t.method)) e.method = t.method;
      const cur = e.tokens.get(addr) ?? { asset: { key: `${chain}:${addr}`, symbol: tok.symbol || addr.slice(0, 8), name: tok.name || tok.symbol || addr, decimals: Number(tok.decimals || 0), priceId: `${cfg.llama}:${addr}` }, d: 0n };
      cur.d += d;
      e.tokens.set(addr, cur);
    }
  }
  const pairs = new Map(); // receiptKey|givenKey -> totals
  for (const [txid, e] of byTx) {
    const ins = [...e.tokens.values()].filter((x) => x.d > 0n);
    const outs = [...e.tokens.values()].filter((x) => x.d < 0n);
    if (ins.length !== 1 || outs.length !== 1) continue; // only the unambiguous one-for-one moves
    for (const [got, gave, dir] of [[ins[0], outs[0], 'in'], [outs[0], ins[0], 'out']]) {
      const k = `${got.asset.key}|${gave.asset.key}`;
      if (!pairs.has(k)) pairs.set(k, { chain, receipt: got.asset, given: gave.asset, got: 0, gave: 0, n: 0, minted: 0, txid, ts: e.ts, methods: new Set() });
      const p = pairs.get(k);
      if (dir === 'in') { // you gave `given` and received `receipt`
        p.got += Number(got.d) / 10 ** got.asset.decimals;
        p.gave += Number(-gave.d) / 10 ** gave.asset.decimals;
        p.n++;
        if (e.minted.has(got.asset.key.split(':')[1])) p.minted++;
        if (e.ts >= p.ts) { p.ts = e.ts; p.txid = txid; }
        if (e.method) p.methods.add(e.method);
      }
    }
  }
  return [...pairs.values()].filter((p) => p.n > 0).map((p) => ({ ...p, methods: [...p.methods] }));
}

const STAKE_NAME = /stak|deposit|vault|locked|escrow|bonded|wrapped/i;

// balances: [{ asset, raw }]; priceOf(priceId) -> USD or null.
export function rateReceipts(pairs, balances, priceOf) {
  const held = new Map();
  for (const b of balances) {
    if (!b.asset.key.includes(':0x') || b.raw <= 0n) continue;
    const h = held.get(b.asset.key) ?? { asset: b.asset, qty: 0 };
    h.qty += Number(b.raw) / 10 ** b.asset.decimals;
    held.set(b.asset.key, h);
  }
  const out = [];
  for (const h of held.values()) {
    if (priceOf(h.asset.priceId) != null) continue; // it has a market price: it is an ordinary token
    const named = STAKE_NAME.test(h.asset.name || '') || STAKE_NAME.test(h.asset.symbol || '');
    // A plain purchase of a token without a price also looks like "gave A, got B". It only counts as a
    // receipt when the call was a stake/deposit, the token was minted for you, or its name says so.
    const cands = pairs.filter((p) => p.receipt.key === h.asset.key && priceOf(p.given.priceId) != null && p.got > 0 && (named || p.minted > 0 || IN_WORDS.test(p.methods.join(' '))));
    if (cands.length) {
      const best = cands.sort((a, b) => b.gave * priceOf(b.given.priceId) - a.gave * priceOf(a.given.priceId))[0];
      const ratio = best.gave / best.got;
      out.push({ asset: h.asset, qty: h.qty, confirmed: true, given: best.given, ratio, underlying: h.qty * ratio, value: h.qty * ratio * priceOf(best.given.priceId), n: best.n, minted: best.minted > 0, txid: best.txid, ts: best.ts, methods: best.methods });
    } else if (named) {
      out.push({ asset: h.asset, qty: h.qty, confirmed: false });
    }
  }
  return out.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
}
