// Page logic. Everything lives in memory; closing the tab erases it.
import { Net } from './net.js';
import { Prices } from './prices.js';
import { CONFIG, classify, fetchWallet, analyze } from './core.js';
import { series as buildSeries, avgSeries } from './ledger.js';
import { flows } from './activity.js';
import * as nft from './nft.js';
import { CHAINS, chainName, chainShort } from './chains.js';
const DEFAULTS = { esplora: 'https://mempool.space/api', ethRpc: 'https://ethereum-rpc.publicnode.com' };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  wallets: [], // { kind, addr, tag, raw, error }
  view: { wallet: 'all', token: null, tab: 'overview', hidden: false, period: { id: 'all' }, mv: 'all', mvN: 50, flagsAll: false },
  help: false,
  share: { round: true },
  fx: null, // { code, rate, date } when not USD
  sort: 'value',
  labels: new Map(), // `${chain}|${txid}|${assetKey}` -> 'own' | 'ignore'
  nft: { key: null, expires: null, busy: false, error: null, items: null, more: false, floors: new Map() },
  busy: false, note: null, error: null, full: null, res: null, now: 0,
};

let statusQueued = false;
const net = new Net({
  limits: CONFIG.limits,
  sendOrigin: CONFIG.sendOrigin,
  onChange: () => {
    if (statusQueued) return;
    statusQueued = true;
    requestAnimationFrame(() => { statusQueued = false; renderStatus(); });
  },
});
const prices = new Prices(net);

// ---------- remembering wallets ----------
// By default the addresses live in sessionStorage: they survive a refresh and vanish when the tab closes.
// "Remember on this device" also copies them to localStorage. Both stay in this browser only.
const KEY = 'hodlxray.wallets';
const OSKEY = 'hodlxray.opensea';
const ESKEY = 'hodlxray.etherscan';
const SOLKEY = 'hodlxray.solrpc';
const LKEY = 'hodlxray.labels';
const store = {
  get device() { try { return localStorage.getItem(KEY) != null; } catch { return false; } },
  load() { try { return sessionStorage.getItem(KEY) || localStorage.getItem(KEY) || ''; } catch { return ''; } },
  save() {
    const v = S.wallets.map((w) => w.addr).join(',');
    try { if (v) sessionStorage.setItem(KEY, v); else sessionStorage.removeItem(KEY); if (this.device) { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } } catch { /* storage blocked: nothing is kept */ }
  },
  setDevice(on) { try { if (on) { localStorage.setItem(KEY, S.wallets.map((w) => w.addr).join(',')); localStorage.setItem(LKEY, JSON.stringify([...S.labels])); } else { localStorage.removeItem(KEY); localStorage.removeItem(LKEY); } } catch { /* ignore */ } },
  saveLabels() { const v = JSON.stringify([...S.labels]); try { sessionStorage.setItem(LKEY, v); if (this.device) localStorage.setItem(LKEY, v); } catch { /* memory only */ } },
  loadLabels() { try { return new Map(JSON.parse(sessionStorage.getItem(LKEY) || localStorage.getItem(LKEY) || '[]')); } catch { return new Map(); } },
  clear() { try { sessionStorage.removeItem(KEY); localStorage.removeItem(KEY); sessionStorage.removeItem(OSKEY); sessionStorage.removeItem(ESKEY); sessionStorage.removeItem(SOLKEY); sessionStorage.removeItem(LKEY); localStorage.removeItem(LKEY); } catch { /* ignore */ } },
};

// ---------- formatting ----------
const RED = '██████';
const us = (v, d = 0) => Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
// Display currency: every dollar figure times today's rate (ECB, via Frankfurter). Values "then" are
// converted at today's rate too; the footer says so.
const CUR = { USD: '$', BRL: 'R$', EUR: '€', GBP: '£' };
const fx = (v) => v * (S.fx ? S.fx.rate : 1);
const cs = () => CUR[S.fx ? S.fx.code : 'USD'];
const money = (v) => (v == null ? '–' : S.view.hidden ? RED : cs() + us(fx(v), Math.abs(fx(v)) < 100 ? 2 : 0));
const signed = (v) => (v == null ? '–' : S.view.hidden ? RED : (v < 0 ? '−' : '+') + cs() + us(fx(v), Math.abs(fx(v)) < 100 ? 2 : 0));
const pct = (v) => (v == null ? '' : (v < 0 ? '−' : '+') + us(v * 100, 1) + '%');
const px = (u) => { if (u == null) return '–'; const v = fx(u); return cs() + (v >= 100 ? us(v) : v >= 1 ? us(v, 2) : v >= 0.01 ? v.toFixed(4) : v.toPrecision(3)); };
const qty = (v) => (S.view.hidden ? RED : Math.abs(v) >= 1000 ? us(v) : String(+v.toPrecision(6)));
const tone = (v) => (v == null ? 'dim' : v < 0 ? 'bad' : 'good');
const short = (a) => (a.length > 16 ? a.slice(0, 7) + '…' + a.slice(-5) : a);
// A token's ticker, with its network when that is not obvious (USDC on Base vs USDC on Ethereum).
// A holding worth more than two days of the token's whole trading volume could not be sold at that price.
const illiquid = (x) => x.value != null && x.value >= 1000 && x.asset.volume24h != null && x.value > 2 * x.asset.volume24h;
const sym = (asset) => asset.symbol + (CHAINS[asset.chain] && asset.chain !== 'ethereum' ? ' ·' + chainShort(asset.chain) : '');
const day = (ts) => new Date(ts * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit', timeZone: 'UTC' });
const num = (raw, dec) => Number(raw) / 10 ** dec;

function path(points, lo, hi, t0, t1) {
  const span = hi - lo || 1;
  const w = t1 - t0 || 1;
  let d = '';
  for (const [t, v] of points) {
    if (v == null) continue;
    d += (d ? 'L' : 'M') + (((t - t0) / w) * 100).toFixed(2) + ' ' + (96 - ((v - lo) / span) * 90).toFixed(2) + ' ';
  }
  return d || 'M0 96';
}
// Charts register their points here; one pointer handler turns them into a tooltip.
const HOV = new Map();
function hov(t0, t1, pts, fmt) { const id = 'h' + HOV.size; HOV.set(id, { t0, t1, pts, fmt }); return id; }
const tipRows = (title, rows) => `<b>${title}</b>` + rows.map(([l, v, c]) => `<span class="tr"><span>${l}</span><span class="${c ?? ''}">${v}</span></span>`).join('');
// Labels for the grid lines (the chart area runs from y=96 at `lo` to y=6 at `hi`).
const ylabels = (lo, hi, fmt) => [6, 25, 50, 75].map((y) => `<span class="yl" style="top:${y}%">${fmt(lo + ((96 - y) / 90) * (hi - lo))}</span>`).join('');
const spark = (s, cls = '') => {
  if (s.length < 2) return '<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><path class="ln ink thin" d="M0 96"></path></svg>';
  const id = hov(s[0][0], s.at(-1)[0], s.map(([ts, v]) => ({ ts, v })), (p) => tipRows(day(p.ts), [['price', px(p.v)]]));
  return `<svg class="${cls}" data-hov="${id}" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><path class="ln ink thin" d="${path(s, Math.min(...s.map((p) => p[1])) * 0.98, Math.max(...s.map((p) => p[1])), s[0][0], s.at(-1)[0])}"></path></svg>`;
};
// Long figures (billions) shrink to fit their box instead of running into the next one.
const fit = (html) => ` style="--n:${String(html).replace(/<[^>]*>/g, '').length}"`;
const stat = ([l, v, c, sub, tip]) => `<div class="stat"${tip ? ` data-tip="${esc(tip)}"` : ''}><div class="label">${l}</div><div class="n22 ${c ?? ''}"${fit(v)}>${v}</div>${sub ? `<div class="s12 dim">${sub}</div>` : ''}</div>`;

// Money put in and taken out, for the wallet, token and period in view.
function flowScope() {
  const [from, to] = periodRange();
  const rows = S.full.book.activity.rows.filter((r) => r.ts > from && r.ts <= to && (S.view.wallet === 'all' || r.addr === S.view.wallet) && (!S.view.token || r.key === S.view.token));
  const now = new Map(S.full.book.assets.map((a) => [a.key, a.price]));
  return { rows, f: flows(rows, (k) => now.get(k) ?? null) };
}
const FLOW_TIP = {
  in: 'Everything that arrived from outside the wallets listed here, in dollars at the price of the day it arrived. Swaps and moves between your own wallets are not counted.',
  out: 'Everything that left to addresses outside the wallets listed here, in dollars at the price of the day it left. That includes payments, sends to an exchange and deposits into contracts.',
};

const GRID = '<line class="gridl" x1="0" y1="25" x2="100" y2="25"></line><line class="gridl" x1="0" y1="50" x2="100" y2="50"></line><line class="gridl" x1="0" y1="75" x2="100" y2="75"></line>';

// ---------- data flow ----------
async function add(text) {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  let ignored = 0;
  let names = 0;
  let over = 0;
  S.error = S.note = null;
  for (const p of parts) {
    const w = classify(p);
    if (!w) { ignored++; if (/\.(eth|sol)$/i.test(p)) names++; continue; }
    if (S.wallets.some((x) => x.addr.toLowerCase() === w.addr.toLowerCase())) continue;
    if (S.wallets.length >= CONFIG.maxWallets) { over++; continue; }
    S.wallets.push({ ...w, state: 'queued' });
  }
  if (S.wallets.some((w) => w.xpub)) S.note = 'Extended keys stay in this tab: addresses are derived here and only those addresses are looked up. mempool.space still sees them together, which links them to each other.';
  if (ignored >= 12) S.error = 'That looks like a seed phrase. Never paste a seed phrase anywhere. Nothing was sent.';
  else if (names) S.error = 'Names like .eth or .sol are not supported yet. Paste the address itself.';
  else if (ignored) S.error = `${ignored} ${ignored === 1 ? 'entry is' : 'entries are'} not a Bitcoin, Ethereum or Solana address and ${ignored === 1 ? 'was' : 'were'} ignored.`;
  if (over) S.error = `Limit of ${CONFIG.maxWallets} wallets per session: ${over} not added.`;
  if (location.hash.startsWith('#w=')) history.replaceState(null, '', '#w=' + S.wallets.map((w) => w.addr).join(','));
  store.save();
  load();
}

// One wallet at a time, in the order they were added. The screen fills in as each one finishes.
async function load() {
  if (S.busy) { render(); return; }
  S.busy = true;
  for (;;) {
    const w = S.wallets.find((x) => x.state === 'queued');
    if (!w) break;
    w.state = 'reading';
    render();
    try { w.raw = await fetchWallet(net, w); w.state = 'done'; } catch (e) { w.error = e.message; w.state = 'error'; }
    if (!S.wallets.includes(w)) continue; // removed while it was being read
    try { await compute(); } catch (e) { S.error = 'Something failed while calculating: ' + e.message; }
  }
  S.busy = false;
  render();
}

async function compute() {
  const ok = S.wallets.filter((w) => w.state === 'done');
  S.now = Math.floor(Date.now() / 1000);
  S.full = ok.length ? await analyze(prices, ok, S.now, S.labels) : null;
  const one = S.view.wallet === 'all' ? [] : ok.filter((w) => w.addr === S.view.wallet);
  if (!one.length) S.view.wallet = 'all';
  S.res = one.length && ok.length > 1 ? await analyze(prices, one, S.now, S.labels) : S.full;
  if (S.view.token && !(S.res && S.res.book.assets.some((a) => a.key === S.view.token))) S.view.token = null;
}

function wipe() {
  S.wallets = [];
  S.full = S.res = null;
  S.view = { wallet: 'all', token: null, tab: 'overview', hidden: false, period: { id: 'all' }, mv: 'all', mvN: 50, flagsAll: false };
  S.note = S.error = null;
  net.cache.clear();
  net.log.clear();
  net.tags.clear();
  S.nft = { key: null, expires: null, busy: false, error: null, items: null, more: false, floors: new Map() };
  CONFIG.keys.etherscan = null;
  S.labels = new Map();
  CONFIG.solana.rpc = null;
  prices.hist.clear();
  prices.warnings.clear();
  history.replaceState(null, '', location.pathname);
  store.clear();
  $('#addr').value = '';
  render();
}

// ---------- rendering ----------
const KIND = { bitcoin: 'bitcoin', evm: 'evm', solana: 'solana' };
function walletLine(w) {
  if (w.state === 'error') return esc(w.error);
  if (w.state === 'queued') { const ahead = S.wallets.filter((x) => x.state === 'reading' || (x.state === 'queued' && S.wallets.indexOf(x) < S.wallets.indexOf(w))).length; return `queued · ${ahead} ahead`; }
  if (w.state === 'reading') return `reading… ${net.tags.get(w.addr) ?? 0} requests`;
  if (w.xpub && w.raw) return `bitcoin · ${w.raw.kind} · ${w.raw.derived} used address${w.raw.derived === 1 ? '' : 'es'} derived here`;
  if (w.kind === 'evm' && w.raw) { const c = Object.keys(w.raw.chains); return c.length ? c.map(chainName).join(' · ') : 'no activity on the networks read'; }
  return KIND[w.kind];
}

function renderStatus() {
  const calls = [...net.log.values()].reduce((a, v) => a + v.calls, 0);
  const done = S.wallets.filter((w) => w.state === 'done' || w.state === 'error').length;
  let h = '';
  if (S.busy) h += `reading wallet ${Math.min(done + 1, S.wallets.length)} of ${S.wallets.length} · ${calls} requests so far${net.status ? ' · ' + esc(net.status) : ''}. You can keep adding; they wait in line.`;
  else if (S.note) h += esc(S.note);
  if (S.error) h += `${h ? '<br>' : ''}<span class="bad">${esc(S.error)}</span>`;
  $('#status').innerHTML = h;
  for (const el of document.querySelectorAll('[data-prog]')) {
    const w = S.wallets.find((x) => x.addr === el.dataset.prog);
    if (w && w.state !== 'done') el.textContent = w.state === 'error' ? w.error : walletLine(w).replace(/&amp;/g, '&');
  }
}

function walletValue(w) {
  if (!S.full || w.state !== 'done') return null;
  let v = 0;
  for (const b of S.full.book.balances) {
    if (b.addr !== w.addr) continue;
    const p = b.asset.priceId ? S.full.book.current.get(b.asset.priceId) : null;
    if (p != null) v += num(b.raw, b.asset.decimals) * p;
  }
  return v;
}

function vWallets() {
  const total = S.full ? S.full.book.assets.reduce((a, x) => a + (x.value ?? 0), 0) : null;
  const all = `<button class="chip" data-act="wallet" data-id="all" aria-pressed="${S.view.wallet === 'all'}">
    <span class="hrow"><span class="tag">ALL</span><span class="b">all wallets</span></span>
    <span class="s12 dim">${S.wallets.length} ${S.wallets.length === 1 ? 'address' : 'addresses'}</span><span class="n18">${money(total)}</span></button>`;
  const each = S.wallets.map((w) => `<div class="chip" role="group" aria-label="${esc(short(w.addr))}" ${S.view.wallet === w.addr ? 'style="border:2px solid var(--accent);padding:11px 13px"' : ''}>
    <span class="hrow"><span class="tag">${w.tag}</span><button class="link b cut" style="color:var(--ink);text-decoration:none" data-act="wallet" data-id="${esc(w.addr)}" aria-pressed="${S.view.wallet === w.addr}" title="${esc(w.addr)}">${esc(short(w.addr))}</button>
    <button class="link x" data-act="rm" data-id="${esc(w.addr)}" aria-label="Remove ${esc(short(w.addr))}">remove</button></span>
    <span class="s12 ${w.state === 'error' ? 'bad' : 'dim'}" data-prog="${esc(w.addr)}">${walletLine(w)}</span>
    ${w.state === 'error' ? `<button class="link" data-act="retry" data-id="${esc(w.addr)}">try again</button>` : `<span class="n18">${w.state === 'done' ? money(walletValue(w)) : '…'}</span>`}</div>`).join('');
  return `<section class="sec" aria-label="Wallets"><div class="hrow" style="flex-wrap:wrap;gap:4px 16px"><span class="label">// wallets · kept until you close this tab</span>
    <button class="link s12" data-act="device" aria-pressed="${store.device}">remember on this device: ${store.device ? 'on' : 'off'}</button></div><div class="grid g-w">${S.wallets.length > 1 ? all : ''}${each}</div></section>`;
}

function vTokens(book) {
  const chips = book.assets.slice(0, 14).map((a) => `<button class="chip inl" data-act="token" data-id="${esc(a.key)}" aria-pressed="${S.view.token === a.key}">
    <span class="b">${esc(sym(a.asset))}</span><span class="s12 ${tone(a.ret)}">${pct(a.ret)}</span></button>`).join('');
  return `<section class="sec" aria-label="Tokens"><div class="label">// tokens</div><div class="wrap">
    <button class="chip inl" data-act="token" data-id="" aria-pressed="${!S.view.token}"><span class="b">all</span></button>${chips}</div></section>`;
}

function vTabs(book) {
  const t = (id, label, n) => `<button class="tab" data-act="tab" data-id="${id}" aria-pressed="${S.view.tab === id}">${label}${n === '' ? '' : ` <span class="s12" style="font-weight:400;opacity:.7">${n}</span>`}</button>`;
  return `<nav class="tabs" aria-label="Views">${t('overview', 'overview', '')}${t('tokens', 'tokens', book.assets.length)}${t('activity', 'activity', '')}${t('defi', 'defi', book.defi.uni.length + book.defi.aave.length + book.contracts.filter((c) => c.open).length + book.receipts.length + book.solDefi.clmm.length + book.solDefi.kamino.length || '')}${t('fees', 'fees', '')}${t('nfts', 'nfts', S.nft.items ? S.nft.items.length : '')}${t('checks', 'checks', '')}</nav>`;
}

const PERIODS = [['all', 'all time'], ['ytd', 'this year'], ['1y', '1 year'], ['90d', '90 days'], ['30d', '30 days'], ['custom', 'custom']];
function periodRange() {
  const p = S.view.period;
  const d = 86400;
  if (p.id === 'ytd') return [Date.UTC(new Date(S.now * 1000).getUTCFullYear(), 0, 1) / 1000, S.now];
  if (p.id === '1y') return [S.now - 365 * d, S.now];
  if (p.id === '90d') return [S.now - 90 * d, S.now];
  if (p.id === '30d') return [S.now - 30 * d, S.now];
  if (p.id === 'custom') {
    const from = p.from ? Date.parse(p.from + 'T00:00:00Z') / 1000 : -Infinity;
    const to = p.to ? Math.min(S.now, Date.parse(p.to + 'T23:59:59Z') / 1000) : S.now;
    return [from, Math.max(from, to)];
  }
  return [-Infinity, S.now];
}
function vPeriod() {
  const p = S.view.period;
  const chips = PERIODS.map(([id, label]) => `<button class="chip inl" data-act="period" data-id="${id}" aria-pressed="${p.id === id}"><span class="b">${label}</span></button>`).join('');
  const custom = p.id === 'custom' ? `<label class="s12 dim" for="pfrom">from</label><input id="pfrom" type="date" data-date="from" value="${esc(p.from ?? '')}"><label class="s12 dim" for="pto">to</label><input id="pto" type="date" data-date="to" value="${esc(p.to ?? '')}">` : '';
  return `<section class="sec" aria-label="Period"><div class="label">// period</div><div class="period">${chips}${custom}</div></section>`;
}

function vHelp() {
  return `<section class="card help" aria-label="How to save and privacy"><div class="head"><h2>how to save &amp; privacy</h2><span class="grow"></span><button class="link" data-act="help">close</button></div>
  <div class="two"><div class="sec"><h3>come back without pasting again</h3><ol>
    <li>Add your wallets with <b>ADD WALLET</b>.</li>
    <li>Click <b>[ keep in link ]</b>. Your addresses go into this page's link, after the <b>#</b>.</li>
    <li>Bookmark the page (Ctrl+D, or ⌘D on a Mac). Opening the bookmark reads everything again.</li>
    <li>Adding or removing a wallet later updates the link: save the bookmark again.</li>
    <li><b>[ wipe session ]</b> clears the wallets and the link.</li></ol>
    <div class="note">Three levels, all inside this browser, never on a server: <b>this tab</b> (default: the addresses survive a refresh and vanish when you close the tab), <b>the link</b> (steps above), and <b>remember on this device</b> (switch above the wallets: they stay until you turn it off or wipe).</div>
    <div class="note">Anyone who gets that link sees which addresses are yours, and it stays in this browser's history. If that worries you, skip [ keep in link ], use a private window and paste the addresses each time.</div></div>
  <div class="sec"><h3>what is private and what is not</h3><ul>
    <li><b>No account, no cookies, no database.</b> The math runs in this tab.</li>
    <li><b>This site's server never receives your addresses.</b> It only delivers the page, and like any website it sees the IP that loaded it.</li>
    <li><b>The public sources do see your IP and the addresses you look up:</b> mempool.space (Bitcoin), the Blockscout explorers of each EVM network (eth, base, arbitrum, polygon, zksync and unichain .blockscout.com, explorer.optimism.io), api.routescan.io (Avalanche), bsc-rpc.publicnode.com (BNB Chain), ethereum-rpc.publicnode.com (Aave and Uniswap), lite-api.jup.ag and solana-rpc.publicnode.com (Solana holdings and positions), api.kamino.finance (Kamino), api-v3.raydium.io (Raydium LP prices), the Solana RPC you give, if any, and coins.llama.fi (prices). Every 0x address is looked up on every network. The network log at the bottom lists every call.</li>
    <li><b>To hide your IP from them, use Tor or a VPN.</b> Solana's public RPC may refuse some VPNs.</li>
    <li><b>A VPN hides who you are, not that the addresses belong together.</b> A source that gets several addresses from the same connection in the same minute can link them. To avoid that, look them up in separate sessions.</li>
    <li><b>Public addresses only.</b> This page never asks for a seed phrase or a private key. Do not type one here or anywhere.</li>
    <li><b>[ redact ]</b> covers the amounts, for screenshots or when someone is looking.</li></ul></div></div></section>`;
}

function vOverview({ book, charts }) {
  const scope = S.view.token ? book.assets.filter((a) => a.key === S.view.token) : book.assets;
  const value = scope.reduce((a, x) => a + (x.value ?? 0), 0);
  const costed = scope.filter((x) => x.unrealized != null);
  const cost = costed.reduce((a, x) => a + x.cost, 0);
  const unreal = costed.reduce((a, x) => a + x.unrealized, 0);
  const untracked = scope.filter((x) => x.noHistory).reduce((a, x) => a + (x.value ?? 0), 0);
  const thin = scope.filter(illiquid).sort((a, b) => b.value - a.value);
  const thinValue = thin.reduce((a, x) => a + x.value, 0);
  const realized = scope.reduce((a, x) => a + x.realized, 0);
  const fees = scope.reduce((a, x) => a + x.fees, 0);
  const serAll = S.view.token ? buildSeries(book, charts, S.now, new Set([S.view.token])) : S.res.series;
  const who = S.view.wallet === 'all' ? 'all wallets' : short(S.view.wallet);
  // Result in the chosen period = realized in it + change in the unrealized result between its two ends.
  const [from, to] = periodRange();
  const openAt = (t) => { let u = 0; for (const p of serAll) { if (p.ts > t) break; u = p.value - p.cost; } return u; };
  const inP = (l) => l.ts > from && l.ts <= to && (!S.view.token || l.key === S.view.token);
  const realizedP = book.lines.reduce((a, l) => a + (inP(l) ? l.gain ?? 0 : 0), 0);
  const feesP = book.lines.reduce((a, l) => a + (inP(l) && l.kind === 'fee' ? l.usd ?? 0 : 0), 0);
  const openP = (to >= S.now ? unreal : openAt(to)) - (from === -Infinity ? 0 : openAt(from));
  const totalP = realizedP + openP - feesP; // a fee is money gone, so it comes off the result
  const plabel = PERIODS.find((x) => x[0] === S.view.period.id)[1] + (S.view.period.id === 'custom' ? ` (${from === -Infinity ? 'start' : day(from)} to ${day(to)})` : '');
  const ser = serAll.filter((p) => p.ts >= from && p.ts <= to);
  const stats = [['realized', signed(realizedP), tone(realizedP), '', 'Result of what already left: value on the way out minus what it had cost you (average cost).'],
    ['change in open positions', signed(openP), tone(openP), '', 'How much the gain or loss on what you still hold moved in this period.'],
    ['network fees paid', money(feesP), '', '', 'Gas and miner fees, in dollars at the price of each day.'],
    ['cost basis now', money(cost), '', '', 'What the coins you still hold cost you, at the price of the day each one arrived.']].map(stat).join('');
  const { f } = flowScope();
  const netIn = f.inThen - f.outThen;
  const overall = value - untracked + f.outThen - f.inThen;
  const parked = scope.reduce((a, x) => a + (x.value == null ? Math.max(0, x.cost) : 0), 0);
  const flowHtml = `<section class="card" aria-label="Money in and out"><div class="head"><h2>put_in vs taken_out</h2><span class="s12 dim">${esc(plabel)} · from and to outside your wallets</span></div>
    <div class="grid g-stat">${[['put in · value then', money(f.inThen), '', `same coins today: ${money(f.inNow)}`, FLOW_TIP.in],
      ['taken out · value then', money(f.outThen), '', `same coins today: ${money(f.outNow)}`, FLOW_TIP.out],
      ['net put in', signed(netIn).replace('+', ''), '', 'put in minus taken out', 'Positive: you still have more money in than you took out. Negative: you already took out more than you put in.'],
      ...(S.view.period.id === 'all' ? [['overall', signed(overall), tone(overall), 'left + taken out − put in', 'What is left today plus everything taken out, minus everything put in. Fees and swap costs are already inside this number.']] : [])].map(stat).join('')}</div>
    <div class="note">"Value then" uses the market price on the day of each move. "Same coins today" is that same amount of coins at today's price: what it would be worth if it had never been touched.${f.noPrice ? ` ${f.noPrice} move${f.noPrice > 1 ? 's' : ''} without a price ${f.noPrice > 1 ? 'are' : 'is'} left out.` : ''} A deposit into a staking or DeFi contract counts as taken out; the defi tab lists those.${parked >= 1 ? ` <span class="acc">${money(parked)} of your money went into tokens that have no market price today (receipt tokens, NFTs paid in a swap, dead coins). They count as zero in "overall".</span>` : ''}</div></section>`;

  let chart = '<div class="note">Not enough price history in this period to draw the chart.</div>';
  if (ser.length > 1) {
    const t0 = ser[0].ts;
    const t1 = ser.at(-1).ts;
    const max = Math.max(1e-9, ...ser.map((p) => Math.max(p.value, p.cost))) * 1.05;
    const w = path(ser.map((p) => [p.ts, p.value]), 0, max, t0, t1);
    const hid = hov(t0, t1, ser, (p) => tipRows(day(p.ts), [['net worth', money(p.value)], ['cost basis', money(p.cost)], ['open result', signed(p.value - p.cost), tone(p.value - p.cost)]]));
    chart = `<div class="chart" data-hov="${hid}"><svg role="img" aria-label="Net worth and cost basis over time" viewBox="0 0 100 100" preserveAspectRatio="none">${GRID}
      <path class="area" d="${w}L100 96 L0 96 Z"></path><path class="ln dash" d="${path(ser.map((p) => [p.ts, p.cost]), 0, max, t0, t1)}"></path><path class="ln acc" d="${w}"></path></svg>
      ${S.view.hidden ? '' : ylabels(0, max, money)}</div>
      <div class="axis"><span>${day(t0)}</span><span>${day((t0 + t1) / 2)}</span><span>${day(t1)}</span></div>`;
  }

  const positions = scope.slice(0, 4).map((a) => {
    const s = charts.get(a.asset.priceId) ?? [];
    const vals = s.map((p) => p[1]).concat(a.price ?? [], a.avg ?? []);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const at = (v) => (((v - lo) / (hi - lo || 1)) * 100).toFixed(1) + '%';
    return `<button class="pos" data-act="open" data-id="${esc(a.key)}">
      <span class="hrow"><span class="sym">${esc(a.asset.symbol.slice(0, 8))}</span><span style="display:flex;flex-direction:column;min-width:0"><span class="b cut">${esc(a.asset.name)}</span><span class="s12 dim">${qty(a.qty)} ${esc(sym(a.asset))}</span></span>
      <span class="grow"></span><span class="pill ${tone(a.ret)}">${pct(a.ret) || 'n/a'}</span></span>
      ${spark(s)}
      <span class="hrow" style="align-items:baseline"><span class="n22">${money(a.value)}</span><span class="s13 b ${tone(a.unrealized)}">${signed(a.unrealized)}</span></span>
      ${a.avg != null && a.price != null ? `<span class="rule"><span class="tr"></span><span class="tk avg" style="left:${at(a.avg)}"></span><span class="tk now" style="left:${at(a.price)}"></span></span>
      <span class="axis"><span>avg ${px(a.avg)}</span><span style="color:var(--ink)">now ${px(a.price)}</span></span>` : `<span class="axis"><span>now ${px(a.price)}</span></span>`}
    </button>`;
  }).join('');

  const total = book.assets.reduce((a, x) => a + (x.value ?? 0), 0) || 1;
  const OP = [1, 0.74, 0.54, 0.4, 0.28, 0.18];
  const parts = book.assets.filter((a) => a.value).slice(0, 6).map((a, i) => ({ sym: sym(a.asset), v: a.value, op: OP[i] }));
  const rest = book.assets.filter((a) => a.value).slice(6).reduce((a, x) => a + x.value, 0);
  if (rest > 0) parts.push({ sym: 'others', v: rest, op: 0.1 });
  const alloc = parts.length ? `<div class="alloc">${parts.map((p) => `<span data-tip="${esc(p.sym)}: ${money(p.v)} · ${us((p.v / total) * 100, 1)}%" style="flex:${Math.max(p.v / total, 0.008).toFixed(4)} 1 0;opacity:${p.op}"></span>`).join('')}</div>
    <ul class="cols">${parts.map((p) => `<li class="hrow"><span class="sw" style="opacity:${p.op}"></span><span class="cut">${esc(p.sym)}</span><span class="grow"></span><span>${us((p.v / total) * 100, 1)}%</span></li>`).join('')}</ul>` : '<div class="note">Nothing with a market price is held now.</div>';

  const end = new Date(S.now * 1000);
  const months = [];
  for (let i = 11; i >= 0; i--) months.push(new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const byMonth = new Map(months.map((m) => [m, 0]));
  for (const l of book.lines) {
    if (l.gain == null || (S.view.token && l.key !== S.view.token)) continue;
    const m = new Date(l.ts * 1000).toISOString().slice(0, 7);
    if (byMonth.has(m)) byMonth.set(m, byMonth.get(m) + l.gain);
  }
  const rmax = Math.max(1e-9, ...[...byMonth.values()].map(Math.abs));
  const bars = months.map((m) => {
    const v = byMonth.get(m);
    const h = v === 0 ? 0 : Math.max(2, (Math.abs(v) / rmax) * 48);
    return `<span class="col" data-tip="${m}: ${signed(v)} realized"><span class="bar" style="height:${h.toFixed(1)}%;background:var(--${v < 0 ? 'bad' : 'good'});${v >= 0 ? 'bottom:50%' : 'top:50%'}"></span></span>`;
  }).join('');

  return `<section class="split"><div class="side"><div class="sec"><div class="label">// net worth now · ${esc(who)}${S.view.token ? ' · ' + esc(scope[0]?.asset.symbol ?? '') : ''}</div>
      <div class="hero"${fit(money(value))}>${money(value)}</div><div class="b ${tone(unreal)}">${signed(unreal)}${cost > 0 ? ` (${pct(unreal / cost)})` : ''} on what you still hold</div>
      ${thin.length ? `<div class="s13 dim" data-tip="Price times quantity assumes you could sell at that price. For these tokens your holding is larger than two days of all trading in them (24h volume from the explorer), so selling would move the price a lot.">${money(thinValue)} of it is in tokens that barely trade (${thin.slice(0, 4).map((x) => esc(sym(x.asset))).join(', ')}${thin.length > 4 ? '…' : ''}): without them, ${money(value - thinValue)}.</div>` : ''}
      ${untracked >= 0.01 ? `<div class="s13 dim">${money(untracked)} of it is on BNB Chain, read as a balance only: no cost and no result for that part. The checks tab explains.</div>` : ''}
      ${!S.view.token && (book.defi.uniValue || book.defi.aaveDebt || book.receiptsValue) ? `<div class="s13 dim">Not in this number: ${[book.receiptsValue ? money(book.receiptsValue) + ' in staked tokens (estimate)' : '', book.defi.uniValue ? money(book.defi.uniValue) + ' in Uniswap positions' : '', book.defi.aaveDebt ? money(book.defi.aaveDebt) + ' of Aave debt' : ''].filter(Boolean).join(', ')}. See the defi tab.</div>` : ''}</div>
      <div class="sec"><div class="label">// result · ${esc(plabel)}</div><div class="result ${tone(totalP)}">${signed(totalP)}</div><div class="s12 dim">realized + change in open positions − network fees</div></div>
      <div class="grid g-stat">${stats}</div></div>
    <div class="wide card"><div class="head"><h2>net_worth vs cost_basis</h2><span class="grow"></span><span class="key"><span class="k-line"></span>net worth</span><span class="key"><span class="k-dash"></span>cost basis</span></div>${chart}${scope.some((x) => x.recon && (x.recon.status === 'incomplete' || x.recon.status === 'mismatch')) ? '<div class="note">Part of the history could not be read (see checks), so this line follows only the moves that were read and can sit far from today\'s real value.</div>' : ''}</div></section>
  ${flowHtml}
  <section class="sec" aria-label="Top positions"><div class="label">// top positions · click to open</div><div class="grid g-pos">${positions || '<div class="note">No priced assets in these wallets.</div>'}</div></section>
  <section class="split" style="gap:12px"><div class="half card"><h2>allocation</h2>${alloc}</div>
    <div class="half card"><h2>realized_pnl / month</h2><div class="bars"><span class="zero"></span>${bars}</div><div class="axis"><span>${months[0]}</span><span>${months[11]}</span></div>
    <div class="note">Profit above the line, loss below. Average-cost method, months in UTC.</div></div></section>`;
}

function vTokenTab({ book, charts }) {
  if (!book.assets.length) return '<div class="note">No priced assets in these wallets.</div>';
  const a = book.assets.find((x) => x.key === S.view.token) ?? book.assets[0];
  const side = (s) => a.marks.filter((m) => m.side === s);
  const usdOf = (list) => list.reduce((x, m) => x + m.qty * m.price, 0);
  const qtyOf = (list) => list.reduce((x, m) => x + m.qty, 0);
  const stats = [['holdings', qty(a.qty), ''], ['value', money(a.value), ''], ['avg cost', px(a.avg), '', '', 'Average dollar price of the coins you still hold.'], ['unrealized', signed(a.unrealized), tone(a.unrealized)], ['realized', signed(a.realized), tone(a.realized)],
    ['all entries · value then', money(usdOf(side('buy'))), '', a.price == null ? '' : `same coins today: ${money(qtyOf(side('buy')) * a.price)}`, 'Every time this token entered your wallets (buys, swaps and deposits), in dollars at the price of that day.'],
    ['all exits · value then', money(usdOf(side('sell'))), '', a.price == null ? '' : `same coins today: ${money(qtyOf(side('sell')) * a.price)}`, 'Every time this token left your wallets (sales, swaps, sends and fees), in dollars at the price of that day.']];

  const [pFrom, pTo] = periodRange();
  const sAll = (charts.get(a.asset.priceId) ?? []).concat(a.price != null ? [[S.now, a.price]] : []);
  const sCut = sAll.filter((p) => p[0] >= pFrom && p[0] <= pTo);
  const s = sCut.length > 1 ? sCut : sAll;
  const inPeriod = a.marks.filter((m) => m.ts > pFrom && m.ts <= pTo);
  const realizedP = inPeriod.reduce((x, m) => x + (m.side === 'sell' ? m.gain ?? 0 : 0), 0);
  if (S.view.period.id !== 'all') stats.push(['realized in period', signed(realizedP), tone(realizedP)]);
  const statsHtml = stats.map(stat).join('');
  let chart = '<div class="note">No price history available for this token.</div>';
  if (s.length > 1) {
    const t0 = s[0][0];
    const t1 = s.at(-1)[0];
    const marks = inPeriod.filter((m) => m.ts >= t0 && m.ts <= t1).slice(-300);
    const all = s.map((p) => p[1]).concat(marks.map((m) => m.price));
    const lo = Math.min(...all) * 0.96;
    const hi = Math.max(...all) * 1.04;
    const avg = avgSeries(book, a.key);
    const steps = [];
    let prev = null;
    for (const [t, v] of avg) { if (prev != null && v != null && t >= t0) steps.push([t, prev]); if (t >= t0) steps.push([t, v]); prev = v; }
    if (prev != null) steps.push([t1, prev]);
    const dots = marks.map((m) => `<span class="mark m-${m.side}" data-tip="${day(m.ts)}: ${m.side === 'buy' ? 'in' : 'out'} ${qty(m.qty)} ${esc(a.asset.symbol)} @ ${px(m.price)} = ${money(m.qty * m.price)}${m.gain != null && m.side === 'sell' ? ` · result ${signed(m.gain)}` : ''}" style="left:${(((m.ts - t0) / (t1 - t0 || 1)) * 100).toFixed(2)}%;top:${(96 - ((m.price - lo) / (hi - lo || 1)) * 90).toFixed(2)}%"></span>`).join('');
    const avgAt = (t) => { let v = null; for (const [ts, x] of avg) { if (ts > t) break; v = x; } return v; };
    const hid = hov(t0, t1, s.map(([ts, v]) => ({ ts, v })), (p) => { const av = avgAt(p.ts); return tipRows(day(p.ts), [['price', px(p.v)], ['your avg cost', px(av)], ...(av ? [['price vs avg', pct(p.v / av - 1), tone(p.v / av - 1)]] : [])]); });
    chart = `<div class="chart" data-hov="${hid}"><svg role="img" aria-label="Price history with your entries and exits" viewBox="0 0 100 100" preserveAspectRatio="none">${GRID}
      <path class="ln dash a" d="${path(steps, lo, hi, t0, t1)}"></path><path class="ln ink" d="${path(s, lo, hi, t0, t1)}"></path></svg>${dots}${ylabels(lo, hi, px)}</div>
      <div class="axis"><span>${day(t0)}</span><span>${day((t0 + t1) / 2)}</span><span>${day(t1)}</span></div>`;
  }

  const held = S.full.book.balances.filter((b) => b.asset.key === a.key && b.raw > 0n && (S.view.wallet === 'all' || b.addr === S.view.wallet));
  const hmax = Math.max(1e-18, ...held.map((b) => num(b.raw, b.asset.decimals)));
  const heldHtml = held.map((b) => { const q = num(b.raw, b.asset.decimals); return `<div class="held"><div class="hrow"><span class="b" title="${esc(b.addr)}">${esc(short(b.addr))}</span><span class="grow"></span><span>${qty(q)} ${esc(a.asset.symbol)}</span></div><div class="tr"><div style="width:${((q / hmax) * 100).toFixed(1)}%"></div></div></div>`; }).join('') || '<div class="note">Not held now.</div>';
  const last = inPeriod.slice(-10).reverse();
  const log = last.map((m) => `<li><span class="dot m-${m.side}"></span><span class="dim" style="flex:none">${day(m.ts)}</span><span>${m.side === 'buy' ? 'in ' : 'out'} ${qty(m.qty)} @ ${px(m.price)}${m.gain != null && m.side === 'sell' && !S.view.hidden ? ` (${signed(m.gain)})` : ''}</span></li>`).join('');

  const SORTS = { value: (a, b) => (b.value ?? 0) - (a.value ?? 0), result: (a, b) => (b.ret ?? -Infinity) - (a.ret ?? -Infinity), name: (a, b) => a.asset.symbol.localeCompare(b.asset.symbol), network: (a, b) => String(a.asset.chain).localeCompare(String(b.asset.chain)) || (b.value ?? 0) - (a.value ?? 0) };
  const sortChips = [['value', 'value'], ['result', '% result'], ['name', 'name'], ['network', 'network']].map(([id, l]) => `<button class="chip inl sm" data-act="sort" data-id="${id}" aria-pressed="${S.sort === id}"><span class="b">${l}</span></button>`).join('');
  const rows = book.assets.slice().sort(SORTS[S.sort] ?? SORTS.value).map((x) => {
    const sp = charts.get(x.asset.priceId) ?? [];
    return `<button class="row" data-act="open" data-id="${esc(x.key)}" aria-pressed="${x.key === a.key}">
      <span class="nm"><span class="sym" style="min-width:36px;height:36px">${esc(x.asset.symbol.slice(0, 8))}</span><span style="display:flex;flex-direction:column;min-width:0"><span class="b cut">${esc(x.asset.name)}</span><span class="s12 dim">${qty(x.qty)} ${esc(sym(x.asset))}${illiquid(x) ? ` <span class="pill acc" data-tip="Your holding is worth more than two days of all trading in this token (24h volume ${money(x.asset.volume24h)}). The price shown is not one you could sell at.">THIN MARKET</span>` : ''}</span></span></span>
      ${spark(sp)}
      <span class="c1">${px(x.price)}</span><span class="c2">${money(x.value)}</span><span class="pill ${tone(x.ret)}">${pct(x.ret) || 'n/a'}</span></button>`;
  }).join('');

  return `<section class="card" aria-label="Token detail" style="gap:20px">
    <div class="head" style="align-items:center"><span class="sym" style="min-width:48px;height:48px">${esc(a.asset.symbol.slice(0, 8))}</span><div style="min-width:0"><h2 style="font-size:20px;line-height:26px" class="cut">${esc(a.asset.name)}</h2>
      <span class="s12 ${a.recon.ok ? 'dim' : 'bad'}">${esc(a.asset.symbol)} · ${esc(chainName(a.asset.chain))} · ${a.recon.status === 'nohistory' ? 'balance only: no history source for this network' : a.recon.status === 'derived' ? 'balance rebuilt from the transfers' : a.recon.ok ? 'history matches chain balance' : a.recon.status === 'incomplete' ? 'history incomplete: profit not reliable' : 'history does not match chain balance: profit not reliable'}</span></div>
      <span class="grow"></span><div style="text-align:right"><div class="n22">${px(a.price)}</div><div class="s12 dim">price now</div></div></div>
    <div class="grid g-stat">${statsHtml}</div>
    <div class="split"><div class="wide sec" style="gap:12px"><div class="head"><h3>entries &amp; exits</h3><span class="grow"></span><span class="key"><span class="k-buy"></span>in</span><span class="key"><span class="k-sell"></span>out</span><span class="key"><span class="k-dash a"></span>avg cost</span></div>${chart}</div>
      <div class="side" style="justify-content:flex-start;gap:20px"><div class="sec" style="gap:10px"><h3>held in</h3>${heldHtml}</div>
      <div class="sec"><h3>tx log</h3><ul class="tx sec">${log || '<li class="dim">No priced moves in this period.</li>'}</ul>${inPeriod.length > 10 ? `<div class="note">Showing the last 10 of ${inPeriod.length}. The activity tab has all of them.</div>` : ''}</div></div></div></section>
  <section class="sec" aria-label="All tokens" style="gap:6px"><div class="hrow" style="flex-wrap:wrap;gap:8px"><span class="label">// all tokens · sort by</span>${sortChips}</div>${rows}</section>`;
}

async function loadNfts(pasted) {
  const n = S.nft;
  if (n.busy) return;
  n.busy = true; n.error = null;
  render();
  try {
    if (pasted) { n.key = pasted; n.expires = null; }
    if (!n.key) { const k = await nft.instantKey(); n.key = k.key; n.expires = k.expires; }
    try { sessionStorage.setItem(OSKEY, JSON.stringify({ key: n.key, expires: n.expires })); } catch { /* memory only */ }
    const items = [];
    let more = false;
    for (const w of S.wallets.filter((x) => x.kind === 'evm' && x.state === 'done')) {
      const r = await nft.fetchNfts(net, n.key, w.addr);
      items.push(...r.items);
      more = more || r.more;
    }
    const counts = new Map();
    for (const i of items) counts.set(i.collection, (counts.get(i.collection) ?? 0) + 1);
    const slugs = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 40).map((x) => x[0]);
    n.floors = await nft.floors(net, n.key, slugs);
    n.items = items; n.more = more;
  } catch (e) {
    n.error = e.message + (/401|403/.test(e.message) ? '. The key was refused: get a new one.' : '');
    if (/401|403/.test(e.message)) { n.key = null; try { sessionStorage.removeItem(OSKEY); } catch { /* ignore */ } }
  }
  n.busy = false;
  render();
}

function vNfts(book) {
  const n = S.nft;
  const evm = S.wallets.filter((x) => x.kind === 'evm' && x.state === 'done');
  if (!evm.length) return '<div class="note">NFTs are read for Ethereum wallets only. Add a 0x address first.</div>';
  const intro = `<section class="card" aria-label="Load NFTs"><h2>nfts</h2>
    <div>NFT data comes from OpenSea, which requires a key on every request. Nothing is loaded until you ask.</div>
    <div class="period"><button class="primary" style="flex:0 0 auto" data-act="nft-load" ${n.busy ? 'disabled' : ''}>${n.busy ? 'LOADING…' : n.items ? 'RELOAD' : 'GET A FREE KEY AND LOAD'}</button>
      <label class="s12 dim" for="oskey">or paste your own key</label><input id="oskey" type="password" autocomplete="off" spellcheck="false" style="flex:1 1 220px;min-width:0" placeholder="OpenSea API key">
      <button class="btn" data-act="nft-key">USE THIS KEY</button></div>
    ${n.error ? `<div class="bad b">${esc(n.error)}</div>` : ''}
    <div class="note">The free key is issued by OpenSea on the spot, with no signup, and lasts 7 days${n.expires ? ` (this one until ${esc(String(n.expires).slice(0, 10))})` : ''}. It stays in this tab only. OpenSea sees your IP, the key and the addresses you look up, so the advice about a VPN applies here too. A key from your own OpenSea account (Settings › Developer) ties the lookups to that account.</div></section>`;
  if (!n.items) return intro;
  const items = n.items.filter((i) => S.view.wallet === 'all' || i.addr === S.view.wallet);
  const eth = book.current.get('coingecko:ethereum') ?? (book.assets.find((a) => a.key === 'ethereum:native') || {}).price ?? null;
  const sum = nft.summarize(items, n.floors, eth);
  const priced = sum.groups.filter((g) => g.value != null);
  const rest = sum.groups.filter((g) => g.value == null);
  const stats = [['nfts', String(sum.count), ''], ['collections', String(sum.groups.length), ''], ['value at floor', money(sum.value), ''], ['collections with a floor', String(priced.length), '']]
    .map(([l, v, c]) => `<div class="stat"><div class="label">${l}</div><div class="n22 ${c}"${fit(v)}>${v}</div></div>`).join('');
  const row = (g) => `<li class="mv" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) 120px 44px"><span class="t"><b>${esc(g.slug)}</b> <span class="dim">× ${g.items.length}</span><br><span class="dim s12">${g.items.slice(0, 4).map((i) => esc(i.name)).join(', ')}${g.items.length > 4 ? '…' : ''}</span></span>
    <span class="t dim">${g.floor != null ? `floor ${esc(String(+g.floor.toPrecision(5)))} ${esc(g.symbol || '')}${g.floorUsd != null ? ' · ' + money(g.floorUsd) + ' each' : ''}` : 'no floor on OpenSea'}</span>
    <span class="u">${g.value != null ? money(g.value) : ''}</span><span class="l"><a class="s12 dim" href="https://opensea.io/collection/${encodeURIComponent(g.slug)}" target="_blank" rel="noopener noreferrer">open</a></span></li>`;
  return `${intro}<section class="grid g-stat">${stats}</section>
  <section class="card" aria-label="Collections"><h2>collections</h2><ul class="mvs">${priced.map(row).join('') || '<li class="dim">No collection with a floor price.</li>'}</ul>
    ${rest.length ? `<details><summary class="s13">${rest.length} collection${rest.length > 1 ? 's' : ''} without a floor (often spam airdrops)</summary><ul class="mvs">${rest.slice(0, 60).map(row).join('')}</ul></details>` : ''}
    ${n.more ? '<div class="note">Only the first 600 NFTs per wallet were read.</div>' : ''}
    <div class="note">Value at floor is the cheapest listing of each collection times how many you hold. It is a floor, not what a rare piece is worth, and it is not added to net worth. What you paid, best offers and rarity are not read yet.</div></section>`;
}

function vDefi(book) {
  const d = book.defi;
  const hf = (h) => (h == null ? 'no debt' : h > 100 ? '>100' : h.toFixed(2));
  const hfTone = (h) => (h == null ? 'dim' : h < 1.2 ? 'bad' : h < 1.6 ? 'acc' : 'good');
  const fees = d.uni.reduce((a, p) => a + (p.feesValue ?? 0), 0);
  const [pf, pt] = periodRange();
  const cs = book.contracts.filter((c) => c.last > pf && c.first <= pt);
  const sum = (fn) => cs.reduce((a, c) => a + fn(c), 0);
  const inside = sum((c) => (c.open ? c.inside : 0));
  const exact = sum((c) => (c.open && c.insideFrom === 'position' ? c.inside : 0));
  const res = sum((c) => c.result);
  const vs = sum((c) => c.vsHold);
  const stats = [['put into contracts · value then', money(sum((c) => c.deposited.then)), '', `same coins today: ${money(sum((c) => c.deposited.now))}`, 'Everything you sent to smart contracts outside of trades (deposits, stakes, liquidity), at the price of each day. "Same coins today" is what those coins would be worth had you kept them.'],
    ['taken out · value then', money(sum((c) => c.took.then)), '', `same coins today: ${money(sum((c) => c.took.now))}`, 'Everything those contracts sent back to you outside of trades: your deposits returning, rewards and collected fees.'],
    ['not back yet', money(inside), '', exact ? `${money(exact)} read from open positions` : 'estimate, see each row', 'Open Uniswap v3 positions on Ethereum are read from the position itself. For any other contract it is what you put in and has not come back, at today\'s prices: it assumes you could withdraw it one for one. A deposit to an exchange or a bridge to a wallet not listed here also lands in this number.'],
    ['result if it all comes back', signed(res), tone(res), 'taken out + not back yet − put in', 'Taken out (value then) plus what has not come back yet (now) minus what you put in (value then).'],
    ['vs just holding', signed(vs), tone(vs), 'compared with never depositing', 'Taken out and inside, both at today\'s prices, minus what you put in at today\'s prices. Negative means keeping the coins in your wallet would have been worth more (impermanent loss, fees or a loss inside the protocol).']].map(stat).join('')
    + [['staked tokens (estimate)', money(book.receiptsValue), ''], ['uniswap v3 positions', money(d.uniValue), '', `of which uncollected fees ${money(fees)}`], ['aave collateral', money(d.aaveCollateral), ''], ['aave debt', d.aaveDebt ? '−' + money(d.aaveDebt) : money(0), d.aaveDebt ? 'bad' : '']].map(stat).join('');
  const aave = d.aave.map((a) => `<li class="mv" style="grid-template-columns:130px minmax(0,1fr) 150px"><span class="w" title="${esc(a.addr)}">${esc(short(a.addr))}</span>
    <span class="t">collateral ${money(a.collateral)} · debt ${money(a.debt)} · net <b>${money(a.collateral - a.debt)}</b></span>
    <span class="u ${hfTone(a.health)}">health ${hf(a.health)}</span></li>`).join('');
  const uni = d.uni.map((p) => `<li class="mv" style="grid-template-columns:130px minmax(0,1fr) 130px"><span class="w" title="${esc(p.addr)}">${esc(short(p.addr))}</span>
    <span class="t"><b>${esc(p.t0.symbol)}/${esc(p.t1.symbol)}</b> ${p.fee / 10000}% <span class="pill ${p.inRange ? 'good' : 'acc'}">${p.inRange ? 'IN RANGE' : 'OUT OF RANGE'}</span><br>
      <span class="dim">${qty(p.amount0)} ${esc(p.t0.symbol)} + ${qty(p.amount1)} ${esc(p.t1.symbol)} · fees to collect ${p.priced ? money(p.feesValue) : qty(p.fees0) + ' + ' + qty(p.fees1)} · position #${esc(p.id)}</span></span>
    <span class="u">${p.priced ? money(p.value + p.feesValue) : 'no price'}</span></li>`).join('');
  const open = cs.filter((c) => c.open);
  const others = cs.filter((c) => !c.open);
  const cRow = (c) => `<li class="mv" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1.6fr) 120px 44px"><span class="t"><b>${esc(c.name || short(c.address))}</b> <span class="pill dim">${esc(chainShort(c.chain).toUpperCase())}</span>${c.verified ? '' : ' <span class="pill dim">UNVERIFIED</span>'}<br><span class="dim s12">${c.methods.length ? esc(c.methods.slice(0, 4).join(', ')) : 'no decoded method'} · last ${day(c.last)}</span></span>
    <span class="t dim"><span data-tip="Value then · same coins today">put in ${money(c.deposited.then)} · ${money(c.deposited.now)} today</span><br><span data-tip="Value then · same coins today">took out ${money(c.took.then)} · ${money(c.took.now)} today</span>${c.earnings.tokens.length ? `<br>beyond what you put in: ${c.earnings.tokens.slice(0, 3).map((t) => qty(t.qty) + ' ' + esc(t.symbol)).join(' + ')}` : ''}${c.swapped ? `<br>trades through it: ${money(c.swapped)}` : ''}
      ${c.open ? `<br><span style="color:var(--ink)">${c.insideFrom === 'position' ? `inside now ${money(c.inside)} (read from ${c.positions} open position${c.positions > 1 ? 's' : ''}${c.uncollected ? ', ' + money(c.uncollected) + ' of it uncollected fees' : ''})` : `inside now about ${money(c.inside)}: ${c.left.slice(0, 3).map((l) => qty(l.qty) + ' ' + esc(l.symbol)).join(' + ')}, if it returns what you put in`}</span>` : ''}
      <br><span class="${tone(c.result)}">result ${signed(c.result)}</span>${c.insideFrom === 'position' || c.took.then > 0 ? ` · <span class="${tone(c.vsHold)}" data-tip="Compared with keeping the coins in your wallet, all at today's prices">vs holding ${signed(c.vsHold)}</span>` : ''}${c.bridged ? ` · ${c.bridged} bridge move${c.bridged > 1 ? 's' : ''} to your own wallets left out` : ''}</span>
    <span class="u">${c.open ? money(c.inside) : ''}</span><span class="l"><a class="s12 dim" href="${CHAINS[c.chain].explorer.replace(/tx\/$/, 'address/')}${encodeURIComponent(c.address)}" target="_blank" rel="noopener noreferrer">open</a></span></li>`;
  const found = `<section class="card" aria-label="Contracts holding your funds"><div class="head"><h2>contracts that may hold your funds</h2><span class="s12 dim">found in your history, whatever the protocol</span></div>
    <ul class="mvs">${open.slice(0, 20).map(cRow).join('') || '<li class="dim">No contract received clearly more than it gave back.</li>'}</ul>
    <div class="note">How it reads each contract, transaction by transaction: when you sent it something and got a different token back, that was a trade. Otherwise what you sent is put in, and what came back is your deposit returning or, beyond what you put in of that token, earnings. A contract is listed here when at least $20 of what you put in has not come back. This catches staking, pools, vaults and bridges without knowing them by name, but also plain payments to a contract. For a liquidity pool the tokens come back in a different mix, so "inside now" is only exact where the position is read directly (Uniswap v3 on Ethereum).</div>
    ${others.length ? `<details><summary class="s13">${others.length} other contract${others.length > 1 ? 's' : ''} you used (trades, withdrawals, closed positions)</summary><ul class="mvs">${others.slice(0, 40).map(cRow).join('')}</ul></details>` : ''}</section>`;
  const rc = book.receipts.map((r) => r.confirmed
    ? `<li class="mv" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1.6fr) 120px 44px"><span class="t"><b>${esc(r.asset.name)}</b> <span class="pill good">CONFIRMED</span><br><span class="dim s12">${qty(r.qty)} ${esc(r.asset.symbol)}</span></span>
      <span class="t dim">you gave ${esc(r.given.symbol)} and got this back in ${r.n} transaction${r.n > 1 ? 's' : ''}${r.methods.length ? ' (' + esc(r.methods.slice(0, 2).join(', ')) + ')' : ''}${r.minted ? ', minted for you' : ''}<br><span style="color:var(--ink)">stands for about ${qty(r.underlying)} ${esc(r.given.symbol)}</span></span>
      <span class="u">${money(r.value)}</span><span class="l">${txLink({ chain: r.asset.key.split(':')[0], txid: r.txid })}</span></li>`
    : `<li class="mv" style="grid-template-columns:minmax(0,1.2fr) minmax(0,1.6fr) 120px 44px"><span class="t"><b>${esc(r.asset.name)}</b> <span class="pill dim">BY NAME ONLY</span><br><span class="dim s12">${qty(r.qty)} ${esc(r.asset.symbol)}</span></span>
      <span class="t dim">the name suggests a staked or deposited token, but no transaction of yours shows what was given for it</span><span class="u"></span><span class="l"></span></li>`).join('');
  const staked = `<section class="card" aria-label="Staked tokens"><div class="head"><h2>staked or deposited tokens</h2><span class="s12 dim">tokens without a market price that stand for something you handed over</span></div>
    <ul class="mvs">${rc || '<li class="dim">None found in these wallets.</li>'}</ul>
    <div class="note">CONFIRMED means your own history has a transaction where you gave one token and received this one, in a stake or deposit call, or freshly minted for you. The value assumes it still converts back at the rate you got it; rewards, penalties and lock-ups are not read. These amounts are not in net worth.</div></section>`;
  if (!S.wallets.some((w) => w.kind === 'evm' && w.state === 'done')) return vSolDefi(book);
  return `<section class="grid g-stat">${stats}</section>${staked}${found}
  <section class="card" aria-label="Aave"><div class="head"><h2>aave v3</h2><span class="s12 dim">Ethereum mainnet · read from the pool contract</span></div>
    <ul class="mvs">${aave || '<li class="dim">No Aave v3 position in these wallets.</li>'}</ul>
    <div class="note">Health factor under 1 means the position can be liquidated. Collateral usually also shows up in the tokens tab as aTokens; the debt does not, so it is not subtracted from net worth.</div></section>
  <section class="card" aria-label="Uniswap"><div class="head"><h2>uniswap v3</h2><span class="s12 dim">Ethereum mainnet · open liquidity positions</span></div>
    <ul class="mvs">${uni || '<li class="dim">No open Uniswap v3 position in these wallets.</li>'}</ul>
    ${d.more ? `<div class="note">${d.more} older position${d.more > 1 ? 's were' : ' was'} not read: only the 12 newest per wallet.</div>` : ''}
    <div class="note">These tokens sit inside the pool, so they are not in the tokens tab or in net worth. When you opened the position, the ledger counted the deposit as a sale.</div></section>
  ${vSolDefi(book)}
  <div class="note">Staked ETH (stETH, wstETH, rETH), Solana liquid staking (JitoSOL, mSOL…), Kamino liquidity and vault shares and Raydium LP tokens appear as normal tokens with their share price. Aave and Uniswap are read on Ethereum mainnet only; on the other networks the contracts list above covers them.</div>`;
}

// Ticker of a Solana mint, when one of the priced assets knows it.
function tokSym(mint) {
  const a = S.res && S.res.book.assets.find((x) => x.asset.priceId === 'solana:' + mint);
  return a ? a.asset.symbol : (S.res && S.res.book.symbols.get('solana:' + mint)) || mint.slice(0, 4) + '…';
}

function vSolDefi(book) {
  const sd = book.solDefi;
  if (!S.wallets.some((w) => w.kind === 'solana' && w.state === 'done')) return '';
  const clmm = sd.clmm.slice().sort((a, b) => (b.value ?? -1) - (a.value ?? -1)).slice(0, 25).map((p) => `<li class="mv" style="grid-template-columns:130px minmax(0,1fr) 130px"><span class="w" title="${esc(p.addr)}">${esc(short(p.addr))}</span>
    <span class="t"><b>${esc(p.dex)}</b> ${esc(tokSym(p.mintA))}/${esc(tokSym(p.mintB))} <span class="pill ${p.inRange ? 'good' : 'acc'}">${p.inRange ? 'IN RANGE' : 'OUT OF RANGE'}</span><br>
      <span class="dim">${qty(p.amountA)} ${esc(tokSym(p.mintA))} + ${qty(p.amountB)} ${esc(tokSym(p.mintB))} · fees owed ${p.priced ? money(p.feesValue) : qty(p.feesA) + ' + ' + qty(p.feesB)}</span></span>
    <span class="u">${p.priced ? money(p.value + p.feesValue) : 'no price'}</span></li>`).join('');
  const kam = sd.kamino.map((k) => `<li class="mv" style="grid-template-columns:130px minmax(0,1fr) 130px"><span class="w" title="${esc(k.addr)}">${esc(short(k.addr))}</span>
    <span class="t"><b>${esc(k.market)}</b> <span class="pill dim">${esc(k.tag.toUpperCase())}</span><br>
      <span class="dim">deposited ${money(k.deposit)} · borrowed ${money(k.borrow)} · LTV ${us(k.ltv * 100, 1)}% (liquidation at ${us(k.liqLtv * 100, 0)}%)</span>
      ${k.invested != null ? `<br><span data-tip="From Kamino's own accounting of this position">invested ${money(k.invested)} · result <span class="${tone(k.pnl)}">${signed(k.pnl)}</span></span>` : ''}</span>
    <span class="u">${money(k.net)}</span></li>`).join('');
  return `<section class="card" aria-label="Solana DeFi"><div class="head"><h2>solana defi</h2><span class="s12 dim">Orca and Raydium positions read on-chain · Kamino Lend from Kamino's API</span></div>
    <div class="grid g-stat">${[['orca + raydium positions', money(sd.clmmValue), ''], ['kamino net value', money(sd.kaminoNet), '', `invested ${money(sd.kamino.reduce((a, k) => a + (k.invested ?? 0), 0))}`, 'What you deposited minus what you borrowed, now. "Invested" is what Kamino counts as put into these positions, in dollars of each day.'], ['kamino result', signed(sd.kamino.reduce((a, k) => a + (k.pnl ?? 0), 0)), tone(sd.kamino.reduce((a, k) => a + (k.pnl ?? 0), 0)), 'Kamino\'s own figure']].map(stat).join('')}</div>
    <h3>liquidity positions</h3><ul class="mvs">${clmm || `<li class="dim">${CONFIG.solana.rpc ? 'No open Orca Whirlpool or Raydium CLMM position.' : 'Not read: finding Orca and Raydium positions needs a Solana RPC (checks tab).'}</li>`}</ul>${sd.clmm.length > 25 ? `<div class="note">Showing the 25 largest of ${sd.clmm.length}.</div>` : ''}
    <h3>kamino lend</h3><ul class="mvs">${kam || '<li class="dim">No Kamino Lend position.</li>'}</ul>
    <div class="note">Orca and Raydium positions are NFTs in your wallet; the page reads each position's account and its pool to get the tokens inside. "Fees owed" is what the position had recorded at its last update; fees earned since then are not counted. Kamino is asked only about markets where your wallet has an account, plus the main market, so Kamino sees your Solana address. Positions are not added to net worth.</div></section>`;
}

const TX_URL = { bitcoin: 'https://mempool.space/tx/', solana: 'https://explorer.solana.com/tx/', ...Object.fromEntries(Object.entries(CHAINS).map(([k, c]) => [k, c.explorer])) };
function txLink(r) {
  if (!TX_URL[r.chain] || r.txid.startsWith('withdrawal-')) return '';
  return `<a class="s12 dim" href="${TX_URL[r.chain]}${encodeURIComponent(r.txid)}" target="_blank" rel="noopener noreferrer">open</a>`;
}

function vActivity({ book }) {
  const act = S.full.book.activity;
  const [from, to] = periodRange();
  const scope = (r) => r.ts > from && r.ts <= to && (S.view.wallet === 'all' || r.addr === S.view.wallet) && (!S.view.token || r.key === S.view.token);
  const rows = act.rows.filter(scope);
  const all = rows.filter((r) => !r.fee);
  const sum = (list) => list.reduce((a, r) => a + (r.usd ?? 0), 0);
  const { f } = flowScope();
  const stats = [['moves', String(all.length), ''],
    ['put in · value then', money(f.inThen), '', `same coins today: ${money(f.inNow)}`, FLOW_TIP.in],
    ['taken out · value then', money(f.outThen), '', `same coins today: ${money(f.outNow)}`, FLOW_TIP.out],
    ['swapped', money(f.swapped), '', '', 'Trades of one token for another inside a wallet, by the value that left. Not counted as put in or taken out.'],
    ['between yours', money(f.own), '', '', 'Moves from one wallet in this list to another, and bridges: the same coin leaving one network and arriving on another within 6 hours in about the same amount. Not counted as put in or taken out.'],
    ['network fees', money(sum(rows.filter((r) => r.fee))), '']].map(stat).join('');
  const KINDS = { all: () => true, in: (r) => r.qty > 0 && !r.internal && !r.swap, out: (r) => r.qty < 0 && !r.internal && !r.swap, swap: (r) => r.swap, own: (r) => r.internal, large: (r) => r.large };
  const moves = all.filter(KINDS[S.view.mv] ?? KINDS.all);
  const kindChips = [['all', 'all'], ['in', 'put in'], ['out', 'taken out'], ['swap', 'swaps'], ['own', 'between yours'], ['large', 'large']].map(([id, label]) => `<button class="chip inl sm" data-act="mv" data-id="${id}" aria-pressed="${S.view.mv === id}"><span class="b">${label}</span> <span class="s12 dim">${all.filter(KINDS[id]).length}</span></button>`).join('');

  const flags = act.flags.filter(scope);
  const dust = all.filter((r) => r.dust).length;
  const flagHtml = flags.slice(0, S.view.flagsAll ? 200 : 6).map((f) => f.kind === 'emptied'
    ? `<li><span class="pill ${f.own ? 'dim' : 'bad'}">${f.own ? 'MOVED' : 'EMPTIED'}</span> <span class="dim">${day(f.ts)}</span> ${esc(short(f.addr))} sent out ${Math.round(f.share * 100)}% of its ${esc(f.symbol)} in one day (${money(f.usd)}), ${f.own ? 'to another wallet in this list' : 'to addresses outside this list'}.</li>`
    : `<li><span class="pill acc">LARGE</span> <span class="dim">${day(f.ts)}</span> ${esc(short(f.addr))} ${f.qty > 0 ? 'received' : 'sent'} ${qty(Math.abs(f.qty))} ${esc(f.symbol)} (${money(f.usd)}). ${txLink(f)}</li>`).join('')
    + (flags.length > 6 ? `<li><button class="link" data-act="flags">${S.view.flagsAll ? 'show fewer' : `show all ${Math.min(flags.length, 200)}`}</button></li>` : '')
    + (dust ? `<li><span class="pill dim">DUST</span> ${dust} deposit${dust > 1 ? 's' : ''} under $1 from outside. Often spam or address poisoning: never copy an address from these.</li>` : '');

  const months = new Map();
  const mon = (ts) => new Date(ts * 1000).toISOString().slice(0, 7);
  const cell = (m) => { if (!months.has(m)) months.set(m, { n: 0, inn: 0, out: 0, own: 0, swap: 0, fees: 0, realized: 0 }); return months.get(m); };
  for (const r of rows) {
    const c = cell(mon(r.ts));
    if (r.fee) c.fees += r.usd ?? 0;
    else { c.n++; if (r.internal) { if (r.qty > 0) c.own += r.usd ?? 0; } else if (r.swap) { if (r.qty < 0) c.swap += r.usd ?? 0; } else if (r.qty > 0) c.inn += r.usd ?? 0; else c.out += r.usd ?? 0; }
  }
  for (const l of book.lines) if (l.gain != null && l.ts > from && l.ts <= to && (!S.view.token || l.key === S.view.token)) cell(mon(l.ts)).realized += l.gain;
  const monthRows = [...months].sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, 36).map(([m, c]) => `<tr><th scope="row">${m}</th><td>${c.n}</td><td>${money(c.inn)}</td><td>${money(c.out)}</td><td>${money(c.swap)}</td><td>${money(c.own)}</td><td class="${tone(c.realized)}">${signed(c.realized)}</td><td>${money(c.fees)}</td></tr>`).join('');

  const max = Math.max(1e-9, ...moves.map((r) => r.usd ?? 0));
  const list = moves.slice().reverse().slice(0, S.view.mvN).map((r) => {
    const lk = `${r.chain}|${r.txid}|${r.key}`;
    const how = `<select class="lab" data-label="${esc(lk)}" aria-label="How to count this move"><option value="">${r.qty > 0 ? 'bought / received' : 'sold / spent'}</option><option value="own" ${r.label === 'own' ? 'selected' : ''}>my other account</option><option value="ignore" ${r.label === 'ignore' ? 'selected' : ''}>ignore</option></select>`;
    const tag = r.label === 'own' ? '<span class="pill dim">YOURS</span>' : r.label === 'ignore' ? '<span class="pill dim">IGNORED</span>' : r.bridge ? `<span class="pill dim">BRIDGE · ${esc(chainShort(r.chain).toUpperCase())}</span>` : r.internal ? '<span class="pill dim">OWN</span>' : r.large ? '<span class="pill acc">LARGE</span>' : r.dust ? '<span class="pill dim">DUST</span>' : r.swap ? '<span class="pill dim">SWAP</span>' : '';
    return `<li class="mv${r.large ? ' big' : ''}"><span class="d dim">${day(r.ts)}</span><span class="w" title="${esc(r.addr)}">${esc(short(r.addr))}</span>
      <span class="t"><span class="${r.qty > 0 ? 'good' : 'bad'} b">${r.qty > 0 ? 'in ' : 'out'}</span> ${qty(Math.abs(r.qty))} ${esc(r.symbol)}${CHAINS[r.chain] && r.chain !== 'ethereum' ? ` <span class="dim">${esc(chainShort(r.chain))}</span>` : ''} ${tag}</span>
      <span class="u">${money(r.usd)}</span><span class="l">${txLink(r)}</span>${r.internal && !r.label ? '' : how}
      <span class="bar"><span style="width:${(((r.usd ?? 0) / max) * 100).toFixed(1)}%;background:var(--${r.internal ? 'dim' : r.qty > 0 ? 'good' : 'bad'})"></span></span></li>`;
  }).join('');

  return `<section class="grid g-stat">${stats}</section>
  <div class="note">Put in and taken out count only what crossed the edge of the wallets listed here, each move in dollars at the price of its own day. "Same coins today" shows what that amount of coins is worth now.</div>
  <section class="card issues" aria-label="Worth a look"><h2>worth a look</h2><ul>${flagHtml || '<li class="dim">Nothing stood out in this period.</li>'}</ul>
    <div class="note">Rules: LARGE is any move from $${us(act.largeFrom)} up (a quarter of your biggest move, at least $100). EMPTIED is a wallet sending out 90% or more of an asset in one UTC day. MOVED is the same, when it all went to another wallet in this list. These are prompts to check, not proof of anything.</div></section>
  <section class="card" aria-label="By month"><h2>by month</h2><div class="scroll"><table class="tbl"><thead><tr><th scope="col">month</th><th scope="col">moves</th><th scope="col">put in</th><th scope="col">taken out</th><th scope="col">swapped</th><th scope="col">between yours</th><th scope="col">realized</th><th scope="col">fees</th></tr></thead><tbody>${monthRows || '<tr><td colspan="8" class="dim">No moves in this period.</td></tr>'}</tbody></table></div></section>
  <section class="card" aria-label="Movements"><div class="head"><h2>movements</h2><span class="s12 dim">newest first · bar length = size in dollars</span><span class="grow"></span><button class="link" data-act="csv">download csv</button></div>
    <div class="wrap">${kindChips}</div>
    <ul class="mvs">${list || '<li class="dim">No moves in this period.</li>'}</ul>${moves.length > S.view.mvN ? `<div class="hrow"><span class="note">Showing the newest ${S.view.mvN} of ${moves.length}.</span><button class="link" data-act="more">show 100 more</button></div>` : ''}</section>`;
}

// ---------- fees ----------
function feeData(book) {
  const [from, to] = periodRange();
  const price = new Map(book.assets.map((a) => [a.key, a.price]));
  const list = book.lines.filter((l) => l.kind === 'fee' && l.ts > from && l.ts <= to);
  const f = { n: list.length, then: 0, now: 0, failed: 0, failedN: 0, noPrice: 0, chains: new Map(), years: new Map(), top: [] };
  for (const l of list) {
    const q = -l.qty;
    const p = price.get(l.key);
    const now = p == null ? 0 : q * p;
    if (l.usd == null) f.noPrice++;
    f.then += l.usd ?? 0;
    f.now += now;
    if (l.failed) { f.failed += l.usd ?? 0; f.failedN++; }
    const c = f.chains.get(l.chain) ?? { n: 0, then: 0, now: 0, max: 0, sym: l.symbol, qty: 0 };
    c.n++; c.then += l.usd ?? 0; c.now += now; c.qty += q; c.max = Math.max(c.max, l.usd ?? 0);
    f.chains.set(l.chain, c);
    const y = new Date(l.ts * 1000).getUTCFullYear();
    f.years.set(y, (f.years.get(y) ?? 0) + (l.usd ?? 0));
  }
  f.top = list.filter((l) => l.usd != null).sort((a, b) => b.usd - a.usd).slice(0, 10);
  const { f: fl } = flowScope();
  f.putIn = fl.inThen;
  return f;
}

function vFees(book) {
  const f = feeData(book);
  if (!f.n) return '<div class="note">No network fees paid by these wallets in this period.</div>';
  const plabel = PERIODS.find((x) => x[0] === S.view.period.id)[1];
  const stats = [['paid in fees · value then', money(f.then), 'bad', `same coins today: ${money(f.now)}`, 'Every network fee these wallets paid (gas on EVM networks, miner fees on Bitcoin, Solana fees), in dollars at the price of the day it was paid.'],
    ['transactions that paid a fee', String(f.n), '', `average ${money(f.then / f.n)}`],
    ['on failed transactions', money(f.failed), f.failed ? 'bad' : '', `${f.failedN} failed`, 'A failed transaction still pays gas. This is money spent on nothing.'],
    ['as a share of what you put in', f.putIn > 0 ? us((f.then / f.putIn) * 100, 2) + '%' : '–', '', `put in: ${money(f.putIn)}`, 'Fees divided by everything that came in from outside these wallets, both in dollars of the day.']].map(stat).join('');
  const chains = [...f.chains].sort((a, b) => b[1].then - a[1].then);
  const cmax = Math.max(1e-9, ...chains.map(([, c]) => c.then));
  const chainRows = chains.map(([id, c]) => `<li class="mv" style="grid-template-columns:120px minmax(0,1fr) 120px 120px"><span class="b">${esc(chainName(id))}</span>
    <span class="t dim">${c.n} tx · avg ${money(c.then / c.n)} · max ${money(c.max)} · ${qty(c.qty)} ${esc(c.sym)}</span><span class="u">${money(c.then)}</span><span class="u dim" data-tip="Same coins at today's price">${money(c.now)} today</span>
    <span class="bar"><span style="width:${((c.then / cmax) * 100).toFixed(1)}%;background:var(--bad)"></span></span></li>`).join('');
  const years = [...f.years].sort((a, b) => a[0] - b[0]);
  const ymax = Math.max(1e-9, ...years.map(([, v]) => v));
  const yBars = years.map(([y, v]) => `<span class="col" data-tip="${y}: ${money(v)} in fees"><span class="bar" style="height:${Math.max(2, (v / ymax) * 96).toFixed(1)}%;background:var(--bad);bottom:0"></span></span>`).join('');
  const top = f.top.map((l) => `<li class="mv"><span class="d dim">${day(l.ts)}</span><span class="w">${esc(chainName(l.chain))}</span><span class="t">${qty(-l.qty)} ${esc(l.symbol)}${l.failed ? ' <span class="pill bad">FAILED</span>' : ''}</span><span class="u">${money(l.usd)}</span><span class="l">${txLink(l)}</span></li>`).join('');
  return `<section class="grid g-stat">${stats}</section>
  <section class="card" aria-label="Share"><div class="head"><h2>share_card</h2><span class="s12 dim">an image with totals only: no address, no token list</span><span class="grow"></span>
    <label class="s12 dim"><input type="checkbox" data-share="round" ${S.share.round ? 'checked' : ''}> round the amounts</label>
    <button class="btn" data-act="share-png">DOWNLOAD IMAGE</button><button class="btn" data-act="share-text">COPY TEXT</button></div>
    <canvas id="sharecv" width="1080" height="1350" style="width:min(100%,360px);height:auto;border:1px solid var(--edge);align-self:flex-start"></canvas>
    <div class="note">The image is drawn in this tab and never uploaded. It shows the period, the totals and the networks. Check it before you post: amounts and dates can still say something about you.</div></section>
  <section class="split" style="gap:12px"><div class="half card"><h2>by network · ${esc(plabel)}</h2><ul class="mvs">${chainRows}</ul></div>
    <div class="half card"><h2>by year</h2><div class="bars" style="height:160px">${yBars}</div><div class="axis"><span>${years[0][0]}</span><span>${years.at(-1)[0]}</span></div></div></section>
  <section class="card" aria-label="Most expensive"><h2>most expensive transactions</h2><ul class="mvs">${top}</ul>
    <div class="note">"Value then" uses the price of the coin on the day the fee was paid; "today" is the same amount of coins at today's price.${f.noPrice ? ` ${f.noPrice} fee${f.noPrice > 1 ? 's' : ''} had no price and count as zero.` : ''}</div></section>`;
}

function shareNumbers(book) {
  const f = feeData(book);
  const r = (v) => (S.share.round ? (v >= 1000 ? Math.round(v / 100) * 100 : v >= 100 ? Math.round(v / 10) * 10 : Math.round(v)) : Math.round(v));
  const $n = (v) => cs() + us(r(fx(v)));
  const plabel = PERIODS.find((x) => x[0] === S.view.period.id)[1];
  return { f, $n, plabel };
}

function drawShare() {
  const cv = document.getElementById('sharecv');
  if (!cv || !S.res) return;
  const { f, $n, plabel } = shareNumbers(S.res.book);
  const x = cv.getContext('2d');
  const css = getComputedStyle(document.documentElement);
  const C = (v) => css.getPropertyValue(v).trim();
  const mono = "ui-monospace,'SF Mono','JetBrains Mono',Menlo,Consolas,monospace";
  x.fillStyle = C('--bg'); x.fillRect(0, 0, 1080, 1350);
  x.strokeStyle = C('--edge'); x.lineWidth = 2; x.strokeRect(40, 40, 1000, 1270);
  const logo = document.querySelector(document.documentElement.className === 't-light' ? '.logo.on-light' : '.logo.on-dark');
  if (logo && logo.complete) x.drawImage(logo, 76, 76, 282, 96);
  x.fillStyle = C('--dim'); x.font = `28px ${mono}`;
  x.fillText(`// network fees · ${plabel}`, 90, 250);
  x.fillStyle = C('--ink'); x.font = `700 44px ${mono}`;
  x.fillText('I paid', 90, 330);
  x.fillStyle = C('--bad'); x.font = `700 132px ${mono}`;
  x.fillText($n(f.then), 84, 470);
  x.fillStyle = C('--ink'); x.font = `700 44px ${mono}`;
  x.fillText(`in fees, across ${f.n} transaction${f.n > 1 ? 's' : ''}.`, 90, 545);
  x.fillStyle = C('--dim'); x.font = `32px ${mono}`;
  x.fillText(`Those same coins are worth ${$n(f.now)} today.`, 90, 615);
  if (f.failedN) x.fillText(`${$n(f.failed)} went on ${f.failedN} failed transaction${f.failedN > 1 ? 's' : ''}.`, 90, 665);
  const chains = [...f.chains].sort((a, b) => b[1].then - a[1].then).slice(0, 6);
  const max = Math.max(1e-9, ...chains.map(([, c]) => c.then));
  let y = 760;
  for (const [id, c] of chains) {
    x.fillStyle = C('--ink'); x.font = `700 30px ${mono}`;
    x.fillText(chainName(id), 90, y);
    x.textAlign = 'right'; x.fillText($n(c.then), 990, y); x.textAlign = 'left';
    x.fillStyle = C('--line'); x.fillRect(90, y + 16, 900, 14);
    x.fillStyle = C('--bad'); x.fillRect(90, y + 16, Math.max(4, (c.then / max) * 900), 14);
    y += 82;
  }
  const years = [...f.years].sort((a, b) => a[0] - b[0]).slice(-6);
  if (years.length > 1 && y < 1080) {
    const ymax = Math.max(1e-9, ...years.map(([, v]) => v));
    const top = y + 10;
    const h = 1190 - top;
    const w = 900 / years.length;
    x.fillStyle = C('--dim'); x.font = `24px ${mono}`;
    x.fillText('by year', 90, top);
    years.forEach(([yr, v], i) => {
      const bh = Math.max(3, (v / ymax) * (h - 70));
      x.fillStyle = C('--bad'); x.fillRect(90 + i * w + 6, top + h - 40 - bh, w - 12, bh);
      x.fillStyle = C('--dim'); x.textAlign = 'center'; x.fillText(String(yr), 90 + i * w + w / 2, top + h - 8); x.textAlign = 'left';
    });
  }
  x.fillStyle = C('--dim'); x.font = `26px ${mono}`;
  x.fillText('hodlXray · crypto portfolio tracker, no login, no database', 90, 1270);
}

function shareText() {
  const { f, $n, plabel } = shareNumbers(S.res.book);
  const chains = [...f.chains].sort((a, b) => b[1].then - a[1].then).slice(0, 4).map(([id, c]) => `${chainName(id)} ${$n(c.then)}`).join(' · ');
  return `I paid ${$n(f.then)} in network fees (${plabel}) across ${f.n} transactions. Those coins are worth ${$n(f.now)} today.\n${chains}\nChecked with hodlXray, no login, no database.`;
}

function vChecks(book) {
  const items = [];
  const bad = book.assets.filter((a) => !a.recon.ok);
  items.push(`<li><span class="b ${bad.length ? 'bad' : 'good'}">VERIFIED ${book.recon.ok}/${book.recon.total}</span> · the balance rebuilt from your transactions equals what the chain reports now${bad.length ? `. Not matching: ${bad.map((a) => esc(a.asset.symbol)).join(', ')}. Profit for these is not reliable.` : '.'}</li>`);
  const i = book.issues;
  if (i.inNoPrice) items.push(`<li>${i.inNoPrice} inflow${i.inNoPrice > 1 ? 's' : ''} had no market price at that moment. Their cost counts as zero.</li>`);
  if (i.outNoPrice) items.push(`<li>${i.outNoPrice} outflow${i.outNoPrice > 1 ? 's' : ''} had no market price. Their result is not in the realized total.</li>`);
  if (i.overspent) items.push(`<li>${i.overspent} outflow${i.overspent > 1 ? 's were' : ' was'} larger than the history explains. A wallet may be missing from the list.</li>`);
  if (book.unpriced.length) items.push(`<li>${book.unpriced.length} token${book.unpriced.length > 1 ? 's' : ''} without a market price ${book.unpriced.length > 1 ? 'are' : 'is'} hidden (usually airdrop spam): ${book.unpriced.slice(0, 12).map((a) => esc(a.symbol)).join(', ')}${book.unpriced.length > 12 ? '…' : ''}.</li>`);
  if (book.spam) items.push(`<li>${book.spam} token${book.spam > 1 ? 's' : ''} flagged as scam by Blockscout ${book.spam > 1 ? 'were' : 'was'} ignored.</li>`);
  for (const w of new Set(book.warnings)) items.push(`<li class="bad">${esc(w)}</li>`);
  for (const w of S.wallets.filter((x) => x.state === 'error')) items.push(`<li class="bad">${esc(short(w.addr))}: ${esc(w.error)}</li>`);
  return `${vNetworks()}${vNode()}<section class="card issues" aria-label="Checks"><h2>checks</h2><ul>${items.join('')}</ul>
    <div class="note">How it counts: every inflow is treated as a buy at that moment's market price and every outflow as a sale. Moves between the wallets listed here cancel out. Labels for transfers, income and payments come in a later version. This is not tax advice.</div></section>`;
}

const SRC = { blockscout: 'full history · Blockscout, no key', scan: 'full history · Routescan, no key', balances: 'balances only · public RPC' };
function vSolSource() {
  if (!S.wallets.some((w) => w.kind === 'solana')) return '';
  return `<section class="card" aria-label="Solana source"><div class="head"><h2>solana source</h2><span class="s12 dim">${CONFIG.solana.rpc ? 'your RPC: full history' : 'no RPC given: holdings only, no cost or result'}</span></div>
    <div class="period"><label class="s12 dim" for="solrpc">Solana RPC address</label><input id="solrpc" type="password" autocomplete="off" spellcheck="false" style="flex:1 1 260px;min-width:0" placeholder="${CONFIG.solana.rpc ? 'RPC in use for this tab' : 'https://mainnet.helius-rpc.com/?api-key=…'}">
      <button class="btn" data-act="sol-rpc">USE THIS RPC</button>${CONFIG.solana.rpc ? '<button class="link" data-act="sol-clear">forget it</button>' : ''}</div>
    <div class="note">Solana's official public RPC refuses every request made from a web page, and the free public ones keep only a few days of history. Without an RPC this page shows what each address holds now (from Jupiter's public API), Kamino positions and share prices, but no cost, no result and no Orca or Raydium positions. A free Helius account gives an RPC address that works here (step by step on the <a href="setup.html#solana">setup page</a>); QuickNode, Alchemy, Chainstack and Triton (rpcpool) addresses work too. For your own node at another address, use the downloadable version. The address stays in this tab only; the provider sees your Solana addresses and your IP.</div></section>`;
}

const NODEKEY = 'hodlxray.node';
function vNode() {
  const custom = CONFIG.esplora !== DEFAULTS.esplora || CONFIG.ethRpc !== DEFAULTS.ethRpc;
  return `<section class="card" aria-label="Own node"><div class="head"><h2>your own node</h2><span class="s12 dim">${custom ? 'in use for this tab' : 'optional'}</span></div>
    <div class="period"><label class="s12 dim" for="node-btc">Bitcoin Esplora API</label><input id="node-btc" type="url" spellcheck="false" style="flex:1 1 260px;min-width:0" value="${esc(CONFIG.esplora)}"></div>
    <div class="period"><label class="s12 dim" for="node-eth">Ethereum JSON-RPC</label><input id="node-eth" type="url" spellcheck="false" style="flex:1 1 260px;min-width:0" value="${esc(CONFIG.ethRpc)}">
      <button class="btn" data-act="node-set">USE THESE</button>${custom ? '<button class="link" data-act="node-reset">back to the public ones</button>' : ''}</div>
    <div class="note">Your own mempool/Esplora instance (it ends in /api) and an Ethereum node keep those lookups off third parties. This hosted page only allows the public hosts in its security policy, so a node at another address works in the downloadable version (link at the bottom), opened from your disk. Opened from disk, the Base, Arbitrum and Polygon explorers refuse to answer (they want to know the page's address), so those three networks are skipped there. EVM history still comes from Blockscout; Solana uses the RPC above. <a href="setup.html#node">Setup page</a>.</div></section>`;
}

function vNetworks() {
  const evm = S.wallets.filter((w) => w.kind === 'evm' && w.state === 'done');
  if (!evm.length) return vSolSource();
  const rows = Object.entries(CHAINS).map(([id, c]) => {
    const found = evm.filter((w) => w.raw.chains[id]).length;
    const err = evm.filter((w) => w.raw.errors && w.raw.errors[id]).length;
    const how = c.src === 'balances' && CONFIG.keys.etherscan ? 'full history · Etherscan, your key' : SRC[c.src];
    return `<li><span class="h b">${esc(c.name)}</span><span class="n">${found ? `${found} wallet${found > 1 ? 's' : ''}` : '<span class="dim">not used</span>'}${err ? ` <span class="bad">${err} failed</span>` : ''}</span><span class="w">${how}</span></li>`;
  }).join('');
  return `<section class="card log" aria-label="Networks"><div class="head"><h2>networks</h2><span class="s12 dim">every 0x address is looked up on each of these</span></div><ul>${rows}</ul>
    <div class="period"><label class="s12 dim" for="eskey">BNB Chain history: Etherscan API key</label><input id="eskey" type="password" autocomplete="off" spellcheck="false" style="flex:1 1 220px;min-width:0" placeholder="${CONFIG.keys.etherscan ? 'key in use for this tab' : 'needs a paid plan with BNB Chain'}">
      <button class="btn" data-act="es-key">USE THIS KEY</button>${CONFIG.keys.etherscan ? '<button class="link" data-act="es-clear">forget key</button>' : ''}</div>
    <div class="note">BNB Chain has no free history source left: Etherscan moved it, Base, Optimism and Avalanche to paid plans in November 2025, and the others need an account. Without a key this page reads what each address holds now (BNB and about 1,000 tokens from PancakeSwap's public token list), so BNB Chain counts in net worth but has no cost and no result. A key stays in this tab only and Etherscan sees it together with your addresses. <a href="setup.html#bsc">How to get one</a>.</div></section>${vSolSource()}`;
}

function vLog() {
  const SAW = { 'mempool.space': 'your IP + your Bitcoin addresses', 'blockstream.info': 'your IP + your Bitcoin addresses (backup)', '1rpc.io': 'your IP + your Ethereum addresses (backup)', 'eth.blockscout.com': 'your IP + your Ethereum addresses', 'base.blockscout.com': 'your IP + your 0x addresses (Base)', 'arbitrum.blockscout.com': 'your IP + your 0x addresses (Arbitrum)', 'explorer.optimism.io': 'your IP + your 0x addresses (Optimism)', 'polygon.blockscout.com': 'your IP + your 0x addresses (Polygon)', 'zksync.blockscout.com': 'your IP + your 0x addresses (zkSync)', 'unichain.blockscout.com': 'your IP + your 0x addresses (Unichain)', 'api.routescan.io': 'your IP + your 0x addresses (Avalanche)', 'bsc-rpc.publicnode.com': 'your IP + your 0x addresses (BNB Chain balances)', 'tokens.pancakeswap.finance': 'your IP only (a public token list)', 'api.etherscan.io': 'your IP + your 0x addresses + your Etherscan key (only if you gave one)', 'coins.llama.fi': 'your IP + which tokens and dates you asked prices for', 'lite-api.jup.ag': 'your IP + your Solana addresses (holdings)', 'solana-rpc.publicnode.com': 'your IP + the Solana accounts read (positions, Kamino checks)', 'ethereum-rpc.publicnode.com': 'your IP + your Ethereum addresses (Aave and Uniswap reads)', 'api.opensea.io': 'your IP + your Ethereum addresses + the temporary key (only if you load NFTs)', 'api.kamino.finance': 'your IP + your Solana addresses (Kamino positions and share prices)', 'api-v3.raydium.io': 'your IP + which LP tokens you hold (no address)', 'api.frankfurter.dev': 'your IP + the currency you chose (no address)' };
  const rows = [...net.log].map(([h, v]) => `<li><span class="h">${esc(h)}</span><span class="n">${v.calls} call${v.calls === 1 ? '' : 's'}${v.failed ? `, ${v.failed} failed` : ''}</span><span class="w">${SAW[h] ?? 'your IP'}</span></li>`).join('');
  return `<section class="card log" aria-label="Network log"><div class="head"><h2>network log</h2><span class="s12 dim">every request this page made, and what the other side could see</span></div>
    <ul><li><span class="h b good">this site's server</span><span class="n">0 calls</span><span class="w">nothing after the page loaded</span></li>${rows}</ul>
    <div class="note">Use Tor or a VPN to hide your IP from these sources.</div></section>`;
}

function csv() {
  const [from, to] = periodRange();
  const rows = S.full.book.activity.rows.filter((r) => r.ts > from && r.ts <= to && (S.view.wallet === 'all' || r.addr === S.view.wallet) && (!S.view.token || r.key === S.view.token));
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const kind = (r) => (r.fee ? 'fee' : r.internal ? 'between your wallets' : r.swap ? 'swap' : r.qty > 0 ? 'put in' : 'taken out');
  const text = ['date_utc,wallet,chain,type,quantity,symbol,usd_value_then,transaction'].concat(rows.map((r) => [new Date(r.ts * 1000).toISOString(), r.addr, r.chain, kind(r), r.qty, r.symbol, r.usd == null ? '' : r.usd.toFixed(2), r.txid].map(q).join(','))).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = 'hodlxray-movements.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function setCurrency(code) {
  if (code === 'USD') { S.fx = null; try { localStorage.removeItem('hodlxray.cur'); } catch { /* ignore */ } render(); return; }
  try {
    const d = await net.json(`https://api.frankfurter.dev/v1/latest?base=USD&symbols=${code}`);
    S.fx = { code, rate: d.rates[code], date: d.date };
    try { localStorage.setItem('hodlxray.cur', code); } catch { /* ignore */ }
  } catch (e) { S.error = 'Exchange rate unavailable: ' + e.message; }
  render();
}

function render() {
  HOV.clear();
  hideTip();
  renderStatus();
  document.querySelector('[data-act=hide]').setAttribute('aria-pressed', S.view.hidden);
  document.querySelector('[data-act=hide]').textContent = S.view.hidden ? '[ reveal ]' : '[ redact ]';
  document.querySelector('[data-act=help]').setAttribute('aria-pressed', S.help);
  if (!S.wallets.length) {
    $('#main').innerHTML = `${S.help ? vHelp() : ''}<section class="empty"><h2>Paste a public address. See what you hold, what you paid and what you made.</h2>
      <div>This page reads the public blockchain straight from your browser and does the math here. There is no account, no cookie and no database. Close the tab and it is gone.</div>
      <div class="dim">Works today with Bitcoin addresses (bc1…, 1…, 3…), Ethereum addresses (0x…) and, as an experiment, Solana addresses. Paste several at once, separated by spaces: they are read one at a time.</div>
      <div class="dim">Your addresses stay in this tab until you close it. To come back later, use [ keep in link ] and bookmark the page, or turn on "remember on this device".</div></section>`;
    return;
  }
  let h = (S.help ? vHelp() : '') + vWallets();
  if (S.res) {
    const book = S.res.book;
    h += vTokens(book) + vPeriod() + vTabs(book);
    h += S.view.tab === 'tokens' ? vTokenTab(S.res) : S.view.tab === 'activity' ? vActivity(S.res) : S.view.tab === 'defi' ? vDefi(book) : S.view.tab === 'fees' ? vFees(book) : S.view.tab === 'nfts' ? vNfts(book) : S.view.tab === 'checks' ? vChecks(book) : vOverview(S.res);
    h += vLog();
  } else if (!S.busy) {
    h += '<div class="note">No wallet could be read. Use "try again" on the wallet, or check the address.</div>';
  }
  $('#main').innerHTML = h;
  $('#cur').innerHTML = Object.keys(CUR).map((c) => `<button type="button" class="link${(S.fx ? S.fx.code : 'USD') === c ? ' b' : ''}" data-act="cur" data-id="${c}" aria-pressed="${(S.fx ? S.fx.code : 'USD') === c}">${c}</button>`).join(' ') + (S.fx ? ` <span class="dim">· 1 USD = ${esc(S.fx.rate)} ${S.fx.code} (ECB, ${esc(S.fx.date)}); past values use today's rate</span>` : '');
  if (S.view.tab === 'fees') drawShare();
}

// ---------- events ----------
$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#addr').value;
  $('#addr').value = '';
  const done = v.trim() ? add(v) : Promise.resolve();
  // Declarative WebMCP: when an agent submitted the form, answer it instead of leaving it waiting.
  if (e.agentInvoked && typeof e.respondWith === 'function') e.respondWith(done.then(toolReply));
});

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const { act, id } = el.dataset;
  if (act === 'hide') { S.view.hidden = !S.view.hidden; render(); }
  else if (act === 'help') { S.help = !S.help; render(); if (S.help) window.scrollTo({ top: 0 }); }
  else if (act === 'nft-load') loadNfts();
  else if (act === 'nft-key') { const v = ($('#oskey').value || '').trim(); if (v) loadNfts(v); }
  else if (act === 'device') { store.setDevice(!store.device); render(); }
  else if (act === 'period') { S.view.period = { ...S.view.period, id }; render(); }
  else if (act === 'theme') { document.documentElement.className = document.documentElement.className === 't-dark' ? 't-light' : 't-dark'; }
  else if (act === 'wipe') wipe();
  else if (act === 'link') {
    if (!S.wallets.length) { S.note = 'Add a wallet first.'; }
    else {
      history.replaceState(null, '', '#w=' + S.wallets.map((w) => w.addr).join(','));
      S.note = 'Your addresses are now in this page\'s link. Bookmark it to come back. The part after # is never sent to a server, but it stays in this browser\'s history.';
    }
    renderStatus();
  }
  else if (act === 'token') { S.view.token = id || null; render(); }
  else if (act === 'tab') { S.view.tab = id; render(); }
  else if (act === 'mv') { S.view.mv = id; S.view.mvN = 50; render(); }
  else if (act === 'more') { S.view.mvN += 100; render(); }
  else if (act === 'flags') { S.view.flagsAll = !S.view.flagsAll; render(); }
  else if (act === 'csv') csv();
  else if (act === 'sort') { S.sort = id; render(); }
  else if (act === 'node-set' || act === 'node-reset') {
    const b = act === 'node-set' ? ($('#node-btc').value || '').trim().replace(/\/$/, '') : DEFAULTS.esplora;
    const e = act === 'node-set' ? ($('#node-eth').value || '').trim() : DEFAULTS.ethRpc;
    for (const u of [b, e]) { try { const x = new URL(u); if (!/^https?:$/.test(x.protocol)) throw new Error(); } catch { S.error = 'Node addresses must be http(s) URLs.'; renderStatus(); return; } }
    CONFIG.esplora = b; CONFIG.ethRpc = e;
    try { if (act === 'node-set') sessionStorage.setItem(NODEKEY, JSON.stringify({ b, e })); else sessionStorage.removeItem(NODEKEY); } catch { /* memory only */ }
    net.cache.clear();
    for (const w of S.wallets) if (w.kind !== 'solana') { w.state = 'queued'; w.error = null; }
    load();
  }
  else if (act === 'cur') setCurrency(id);
  else if (act === 'share-png') {
    drawShare();
    document.getElementById('sharecv').toBlob((b) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'hodlxray-fees.png'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }, 'image/png');
  }
  else if (act === 'share-text') { navigator.clipboard.writeText(shareText()).then(() => { S.note = 'Text copied.'; renderStatus(); }, () => { S.error = 'The browser did not allow copying.'; renderStatus(); }); }
  else if (act === 'sol-rpc' || act === 'sol-clear') {
    let v = act === 'sol-rpc' ? ($('#solrpc').value || '').trim() : null;
    if (act === 'sol-rpc') { try { const u = new URL(v); if (u.protocol !== 'https:') throw new Error(); } catch { S.error = 'The RPC address must start with https://'; renderStatus(); return; } }
    CONFIG.solana.rpc = v;
    try { if (v) sessionStorage.setItem(SOLKEY, v); else sessionStorage.removeItem(SOLKEY); } catch { /* memory only */ }
    net.cache.clear();
    for (const w of S.wallets) if (w.kind === 'solana') { w.state = 'queued'; w.error = null; }
    load();
  }
  else if (act === 'es-key' || act === 'es-clear') {
    const v = act === 'es-key' ? ($('#eskey').value || '').trim() : null;
    if (act === 'es-key' && !v) return;
    CONFIG.keys.etherscan = v;
    try { if (v) sessionStorage.setItem(ESKEY, v); else sessionStorage.removeItem(ESKEY); } catch { /* memory only */ }
    net.cache.clear();
    for (const w of S.wallets) if (w.kind === 'evm') { w.state = 'queued'; w.error = null; }
    load();
  }
  else if (act === 'open') { S.view.token = id; S.view.tab = 'tokens'; render(); window.scrollTo({ top: document.querySelector('.tabs').offsetTop - 12 }); }
  else if (act === 'retry') { const w = S.wallets.find((x) => x.addr === id); if (w) { w.state = 'queued'; w.error = null; load(); } }
  else if (act === 'wallet') { if (S.busy) { S.note = null; S.error = 'Wait for the reading to finish before filtering by wallet.'; renderStatus(); return; } S.view.wallet = id; S.busy = true; render(); try { await compute(); } catch (err) { S.error = err.message; } S.busy = false; render(); }
  else if (act === 'rm') {
    S.wallets = S.wallets.filter((w) => w.addr !== id);
    store.save();
    if (S.busy) { render(); return; }
    if (location.hash.startsWith('#w=')) history.replaceState(null, '', S.wallets.length ? '#w=' + S.wallets.map((w) => w.addr).join(',') : location.pathname);
    S.busy = true; render(); try { await compute(); } catch (err) { S.error = err.message; } S.busy = false; render();
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.dataset && e.target.dataset.label) {
    const k = e.target.dataset.label;
    if (e.target.value) S.labels.set(k, e.target.value); else S.labels.delete(k);
    store.saveLabels();
    if (S.busy) return;
    S.busy = true; renderStatus();
    try { await compute(); } catch (err) { S.error = err.message; }
    S.busy = false; render();
    return;
  }
  if (e.target.dataset && e.target.dataset.share) { S.share.round = e.target.checked; drawShare(); return; }
  const k = e.target.dataset && e.target.dataset.date;
  if (!k) return;
  S.view.period = { ...S.view.period, id: 'custom', [k]: e.target.value };
  render();
});

// ---------- tooltip ----------
const tip = document.createElement('div');
tip.id = 'tip';
tip.hidden = true;
tip.setAttribute('role', 'tooltip');
document.body.append(tip);
function hideTip() { tip.hidden = true; for (const c of document.querySelectorAll('.cur')) c.remove(); }
function placeTip(x, y) {
  tip.hidden = false;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  tip.style.left = Math.max(8, Math.min(x + 14, innerWidth - w - 8)) + 'px';
  tip.style.top = (y - h - 14 < 8 ? y + 20 : y - h - 14) + 'px';
}
function onPoint(e) {
  const el = e.target instanceof Element ? e.target : null;
  const t = el && el.closest('[data-tip]');
  const c = el && el.closest('[data-hov]');
  if (t && (!c || c.contains(t))) {
    for (const x of document.querySelectorAll('.cur')) x.remove();
    tip.textContent = t.dataset.tip;
    placeTip(e.clientX, e.clientY);
    return;
  }
  const h = c && HOV.get(c.dataset.hov);
  if (!h) { hideTip(); return; }
  const box = (c.tagName.toLowerCase() === 'svg' ? c : c.querySelector('svg')).getBoundingClientRect();
  const ts = h.t0 + Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * (h.t1 - h.t0);
  let lo = 0;
  let hi = h.pts.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (h.pts[mid].ts < ts) lo = mid + 1; else hi = mid; }
  const p = lo > 0 && ts - h.pts[lo - 1].ts < h.pts[lo].ts - ts ? h.pts[lo - 1] : h.pts[lo];
  tip.innerHTML = h.fmt(p);
  placeTip(e.clientX, e.clientY);
  for (const x of document.querySelectorAll('.cur')) if (x.parentNode !== c) x.remove();
  if (c.classList.contains('chart')) {
    let cur = c.querySelector('.cur');
    if (!cur) { cur = document.createElement('span'); cur.className = 'cur'; c.append(cur); }
    cur.style.left = (((p.ts - h.t0) / (h.t1 - h.t0 || 1)) * 100).toFixed(2) + '%';
  }
}
document.addEventListener('pointermove', onPoint);
document.addEventListener('pointerdown', onPoint);
document.addEventListener('scroll', hideTip, { passive: true });
document.documentElement.addEventListener('pointerleave', hideTip);

S.labels = store.loadLabels();
try { const n = JSON.parse(sessionStorage.getItem(NODEKEY) || 'null'); if (n) { CONFIG.esplora = n.b; CONFIG.ethRpc = n.e; } } catch { /* ignore */ }
try { const c = localStorage.getItem('hodlxray.cur'); if (c && CUR[c] && c !== 'USD') setCurrency(c); } catch { /* ignore */ }
try { CONFIG.keys.etherscan = sessionStorage.getItem(ESKEY) || null; CONFIG.solana.rpc = sessionStorage.getItem(SOLKEY) || null; } catch { /* no saved key */ }
try { const k = JSON.parse(sessionStorage.getItem(OSKEY) || 'null'); if (k && k.key) { S.nft.key = k.key; S.nft.expires = k.expires; } } catch { /* no saved key */ }
function toolReply() {
  const list = S.wallets.map((w) => `${w.addr} (${w.kind}, ${w.state})`).join('; ');
  return (S.error ? S.error + ' ' : '') + (list ? `Wallets in this session: ${list}. Results appear on the page as each wallet finishes reading.` : 'No wallet was added.');
}
// WebMCP (https://github.com/webmachinelearning/webmcp): lets an agent in the browser add addresses the
// same way the form does. Nothing leaves the tab that the form would not send; reading starts as usual.
const mc = document.modelContext || navigator.modelContext;
if (mc && typeof mc.registerTool === 'function') {
  Promise.resolve(mc.registerTool({
    name: 'track_wallet',
    description: 'Add public crypto addresses to this tracker; it then reads their holdings, cost basis, result, DeFi positions and fees in the browser and shows them on the page. Accepts Bitcoin addresses or xpub/ypub/zpub, 0x EVM addresses and Solana addresses. Never pass a seed phrase or a private key.',
    inputSchema: { type: 'object', properties: { addresses: { type: 'string', description: 'One or more public addresses separated by spaces or commas' } }, required: ['addresses'] },
    annotations: { readOnlyHint: true },
    async execute({ addresses }) {
      await add(String(addresses ?? ''));
      return { content: [{ type: 'text', text: toolReply() }] };
    },
  })).catch(() => { /* older or partial implementations: the form still works */ });
}

const m = location.hash.match(/^#w=(.+)$/);
const saved = m ? decodeURIComponent(m[1]) : store.load();
if (saved) add(saved.replace(/,/g, ' '));
else render();
