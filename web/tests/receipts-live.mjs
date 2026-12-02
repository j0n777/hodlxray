// Check of the receipt-token detection on a real wallet. Usage: node tests/receipts-live.mjs <0x address>
import { Net } from '../js/net.js';
import { Prices } from '../js/prices.js';
import { CONFIG, classify, fetchWallet, analyze } from '../js/core.js';
const net = new Net({ limits: CONFIG.limits });
const prices = new Prices(net);
const w = classify(process.argv[2]);
w.raw = await fetchWallet(net, w);
const { book } = await analyze(prices, [w], Math.floor(Date.now() / 1000));
for (const r of book.receipts) console.log(r.confirmed ? 'CONFIRMED' : 'name only', r.asset.name, '| qty', +r.qty.toPrecision(8), r.confirmed ? `| given ${r.given.symbol} ratio ${+r.ratio.toPrecision(6)} -> ${+r.underlying.toPrecision(8)} ${r.given.symbol} = $${Math.round(r.value)} | ${r.n} tx, methods ${r.methods.join(',')}` : '');
console.log('receipts value', Math.round(book.receiptsValue), '| unpriced hidden', book.unpriced.length);
