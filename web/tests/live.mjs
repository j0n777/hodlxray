// Integration check against the real sources. Usage: node tests/live.mjs <address> [<address> ...]
import { Net } from '../js/net.js';
import { Prices } from '../js/prices.js';
import { CONFIG, classify, fetchWallet, analyze } from '../js/core.js';

const net = new Net({ limits: CONFIG.limits });
const prices = new Prices(net);
const wallets = process.argv.slice(2).map(classify);
if (!wallets.length || wallets.some((w) => !w)) { console.error('give valid BTC or EVM addresses'); process.exit(2); }
const t0 = Date.now();
for (const w of wallets) w.raw = await fetchWallet(net, w);
const now = Math.floor(Date.now() / 1000);
const { book, series } = await analyze(prices, wallets, now);
const usd = (v) => (v == null ? '-' : '$' + Math.round(v).toLocaleString('en-US'));
console.log(`assets ${book.assets.length}  unpriced ${book.unpriced.length}  spam ${book.spam}  lines ${book.lines.length}  check ${book.recon.ok}/${book.recon.total}`);
for (const a of book.assets.slice(0, 12)) console.log(`${a.asset.symbol.padEnd(8)} qty ${String(+a.qty.toPrecision(8)).padEnd(14)} value ${usd(a.value).padEnd(12)} cost ${usd(a.cost).padEnd(12)} realized ${usd(a.realized).padEnd(10)} ${a.recon.status}`);
console.log('issues', book.issues, 'warnings', book.warnings);
console.log('series', series.length, 'last', series.at(-1));
console.log('calls', Object.fromEntries([...net.log].map(([h, v]) => [h, v.calls])), `${((Date.now() - t0) / 1000).toFixed(1)}s`);
