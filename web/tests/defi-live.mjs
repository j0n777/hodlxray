// Check of the DeFi readers against the real contracts. Usage: node tests/defi-live.mjs <0x address> [max positions]
import { Net } from '../js/net.js';
import { Prices } from '../js/prices.js';
import { CONFIG } from '../js/core.js';
import * as defi from '../js/defi.js';

const net = new Net({ limits: CONFIG.limits });
const prices = new Prices(net);
const t0 = Date.now();
const raw = await defi.fetchRaw(net, CONFIG.ethRpc, process.argv[2], Number(process.argv[3] || 6));
const cur = await prices.current(defi.priceIds([raw]));
const v = defi.value([raw], (id) => cur.get(id) ?? null);
const n = (x) => (x == null ? '-' : Number(x.toPrecision(6)));
console.log('aave', v.aave.map((a) => ({ collateral: n(a.collateral), debt: n(a.debt), health: n(a.health) })));
for (const p of v.uni) console.log(`uni #${p.id} ${p.t0.symbol}/${p.t1.symbol} ${p.fee / 10000}% ${p.inRange ? 'in range' : 'out of range'} | ${n(p.amount0)} ${p.t0.symbol} + ${n(p.amount1)} ${p.t1.symbol} = $${n(p.value)} | fees ${n(p.fees0)} + ${n(p.fees1)} = $${n(p.feesValue)}`);
console.log('more positions not read:', v.more, '| calls', [...net.log].map(([h, x]) => `${h} ${x.calls}/${x.failed} failed`).join(', '), `| ${((Date.now() - t0) / 1000).toFixed(0)}s`);
