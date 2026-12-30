import test from 'node:test';
import assert from 'node:assert/strict';
import { build, series, avgSeries } from '../js/ledger.js';
import { build as btcBuild } from '../js/btc.js';
import { build as evmBuild } from '../js/evm.js';

const ETH = { key: 'ethereum:native', chain: 'ethereum', symbol: 'ETH', name: 'Ether', decimals: 18, priceId: 'coingecko:ethereum' };
const USDC = { key: 'ethereum:0xusdc', chain: 'ethereum', symbol: 'USDC', name: 'USD Coin', decimals: 6, priceId: 'ethereum:0xusdc' };
const NOPX = { key: 'ethereum:0xnopx', chain: 'ethereum', symbol: 'NOPX', name: 'No price', decimals: 18, priceId: 'ethereum:0xnopx' };
const E = 10n ** 18n;
const leg = (txid, ts, asset, raw, fee = false) => ({ chain: 'ethereum', txid, ts, asset, raw, fee });
const prices = (table) => ({ at: (id, t) => table[`${id}|${t}`] ?? null });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('average cost and realized result', () => {
  const res = { chain: 'ethereum', legs: [leg('a', 100, ETH, 2n * E), leg('b', 200, ETH, 2n * E), leg('c', 300, ETH, -1n * E)], balances: [{ asset: ETH, raw: 3n * E }], warnings: [], truncated: false };
  const book = build([res], prices({ 'coingecko:ethereum|100': 1000, 'coingecko:ethereum|200': 3000, 'coingecko:ethereum|300': 4000 }), new Map([['coingecko:ethereum', 5000]]));
  const a = book.assets[0];
  near(a.avg, 2000);
  near(a.cost, 6000);
  near(a.realized, 2000);
  near(a.value, 15000);
  near(a.unrealized, 9000);
  assert.equal(book.recon.ok, 1);
});

test('fee is processed after the buy in the same transaction', () => {
  const res = { chain: 'ethereum', legs: [leg('a', 100, ETH, -1n * E / 100n, true), leg('a', 100, ETH, 1n * E)], balances: [{ asset: ETH, raw: 99n * E / 100n }], warnings: [], truncated: false };
  const book = build([res], prices({ 'coingecko:ethereum|100': 1000 }), new Map([['coingecko:ethereum', 1000]]));
  assert.equal(book.issues.overspent, 0);
  near(book.assets[0].fees, 10);
});

test('swap: the side without a price takes the value of the priced side', () => {
  const res = { chain: 'ethereum', legs: [leg('s', 100, ETH, -1n * E), leg('s', 100, NOPX, 50n * E)], balances: [{ asset: NOPX, raw: 50n * E }], warnings: [], truncated: false };
  const book = build([res], prices({ 'coingecko:ethereum|100': 2000 }), new Map());
  const nopx = book.assets.find((a) => a.key === NOPX.key);
  near(nopx.cost, 2000);
  assert.equal(book.issues.inNoPrice, 0);
});

test('mismatch between history and chain balance is reported', () => {
  const res = { chain: 'ethereum', legs: [leg('a', 100, USDC, 5_000_000n)], balances: [{ asset: USDC, raw: 7_000_000n }], warnings: [], truncated: false };
  const book = build([res], prices({ 'ethereum:0xusdc|100': 1 }), new Map([['ethereum:0xusdc', 1]]));
  assert.equal(book.assets[0].recon.status, 'mismatch');
  assert.equal(book.recon.ok, 0);
});

test('outflow larger than history is counted as an issue', () => {
  const res = { chain: 'ethereum', legs: [leg('a', 100, ETH, -1n * E)], balances: [], warnings: [], truncated: false };
  const book = build([res], prices({ 'coingecko:ethereum|100': 1000 }), new Map());
  assert.equal(book.issues.overspent, 1);
});

test('series ends at current value and average cost follows buys', () => {
  const res = { chain: 'ethereum', legs: [leg('a', 100000, ETH, 1n * E), leg('b', 300000, ETH, 1n * E)], balances: [{ asset: ETH, raw: 2n * E }], warnings: [], truncated: false };
  const book = build([res], prices({ 'coingecko:ethereum|100000': 1000, 'coingecko:ethereum|300000': 3000 }), new Map([['coingecko:ethereum', 4000]]));
  const s = series(book, new Map([['coingecko:ethereum', [[150000, 1500], [350000, 3500]]]]), 400000);
  near(s.at(-1).value, 8000);
  near(s.at(-1).cost, 4000);
  near(s[0].value, 0);
  near(s.find((p) => p.ts === 100000).value, 1000);
  near(s.find((p) => p.ts === 150000).value, 1500);
  near(avgSeries(book, ETH.key).at(-1)[1], 2000);
});

test('bitcoin: move between two own addresses leaves only the fee', () => {
  const tx = { txid: 't', status: { confirmed: true, block_time: 10 }, fee: 500, vin: [{ prevout: { scriptpubkey_address: 'A', value: 10000 } }], vout: [{ scriptpubkey_address: 'B', value: 9500 }] };
  const both = btcBuild([{ addr: 'A', sat: 0n, expected: 1, txs: [tx] }, { addr: 'B', sat: 9500n, expected: 1, txs: [tx] }]);
  assert.deepEqual(both.legs.map((l) => [l.raw, l.fee]), [[-500n, true]]);
  const onlyA = btcBuild([{ addr: 'A', sat: 0n, expected: 1, txs: [tx] }]);
  assert.deepEqual(onlyA.legs.map((l) => [l.raw, l.fee]), [[-500n, true], [-9500n, false]]);
});

test('evm: spam tokens are dropped and counted', () => {
  const raw = { addr: '0xAA', truncated: false, info: { coin_balance: '0' }, txs: [], itxs: [], wds: [], toks: [],
    tts: [{ transaction_hash: 'h', log_index: 1, timestamp: '2024-01-01T00:00:00Z', from: { hash: '0xbb' }, to: { hash: '0xaa' }, total: { value: '5' }, token: { type: 'ERC-20', address_hash: '0xSPAM', reputation: 'scam' } },
      { transaction_hash: 'h2', log_index: 1, timestamp: '2024-01-01T00:00:00Z', from: { hash: '0xbb' }, to: { hash: '0xaa' }, total: { value: '7' }, token: { type: 'ERC-20', address_hash: '0xGOOD', symbol: 'GOOD', decimals: '6', reputation: 'ok' } }] };
  const res = evmBuild('ethereum', { llama: 'ethereum', nativeSymbol: 'ETH', nativeName: 'Ether', nativePrice: 'coingecko:ethereum' }, [raw]);
  assert.equal(res.spam, 1);
  assert.deepEqual(res.legs.map((l) => [l.asset.symbol, l.raw]), [['GOOD', 7n]]);
});

test('solana: balance deltas give the fee, the SOL move and the token move', async () => {
  const { build: solBuild } = await import('../js/sol.js');
  const raw = { addr: 'ME', lamports: 989_995_000n, tokens: [{ account: 'ATA', mint: 'MINT', raw: 5_000_000n, decimals: 6 }], truncated: false, missing: 0,
    txs: [{ sig: 's1', ts: 100, fee: 5000, keys: ['ME', 'POOL'], pre: [1_000_000_000, 0], post: [989_995_000, 10_000_000],
      preTok: [], postTok: [{ owner: 'ME', mint: 'MINT', raw: '5000000', decimals: 6 }, { owner: 'ME', mint: 'NFT', raw: '1', decimals: 0 }] }] };
  const res = solBuild([raw]);
  assert.deepEqual(res.legs.map((l) => [l.asset.key, l.raw, l.fee]), [['solana:native', -5000n, true], ['solana:native', -10_000_000n, false], ['solana:MINT', 5_000_000n, false]]);
  assert.deepEqual(res.balances.map((b) => [b.asset.key, b.raw]), [['solana:native', 989_995_000n], ['solana:MINT', 5_000_000n]]);
});

test('classify tells the three kinds apart', async () => {
  const { classify } = await import('../js/core.js');
  assert.equal(classify('bc1q78w0e2pvyflq3vwu8t003a3qmjfmp4adhx798g').kind, 'bitcoin');
  assert.equal(classify('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').kind, 'bitcoin');
  assert.equal(classify('0x3F3EA2c184d8c84596E39d06255B1Ee969d0207b').kind, 'evm');
  assert.equal(classify('9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM').kind, 'solana');
  assert.equal(classify('vitalik.eth'), null);
});

test('price charts ask for about 300 points whatever the range', async () => {
  const { Prices } = await import('../js/prices.js');
  const urls = [];
  const p = new Prices({ json: async (u) => { urls.push(u); return { coins: {} }; } });
  await p.charts(['coingecko:bitcoin'], 1400000000, 1795000000); // ~12.5 years
  const span = Number(new URL(urls[0]).searchParams.get('span'));
  assert.ok(span > 250 && span <= 302, String(span));
  assert.match(urls[0], /period=\d+d/);
});

test('activity: own transfers, large moves, dust and an emptied wallet', async () => {
  const { buildActivity } = await import('../js/activity.js');
  const A = { key: 'bitcoin:btc', chain: 'bitcoin', symbol: 'BTC', decimals: 8, priceId: 'btc' };
  const L = (txid, ts, raw, fee = false) => ({ chain: 'bitcoin', txid, ts, asset: A, raw, fee });
  const per = [
    { addr: 'W1', legs: [L('buy', 86400, 100_000_000n), L('move', 3 * 86400, -100_000_000n), L('move', 3 * 86400, -1000n, true)] },
    { addr: 'W2', legs: [L('move', 3 * 86400, 100_000_000n), L('dust', 4 * 86400, 100n), L('sell', 9 * 86400, -95_000_000n)] },
  ];
  const act = buildActivity(per, () => 50000);
  const by = (txid, addr) => act.rows.find((r) => r.txid === txid && r.addr === addr && !r.fee);
  assert.equal(by('move', 'W1').internal, true);
  assert.equal(by('move', 'W2').internal, true);
  assert.equal(by('buy', 'W1').large, true);
  assert.equal(by('move', 'W1').large, false);
  assert.equal(by('dust', 'W2').dust, true);
  const emptied = act.flags.filter((f) => f.kind === 'emptied');
  assert.deepEqual(emptied.map((f) => [f.addr, f.own]), [['W2', false], ['W1', true]]);
});

test('activity: only the coins that reached another listed wallet are an internal transfer', async () => {
  const { buildActivity, flows } = await import('../js/activity.js');
  const A = { key: 'bitcoin:btc', chain: 'bitcoin', symbol: 'BTC', decimals: 8, priceId: 'btc' };
  const L = (txid, ts, raw, fee = false) => ({ chain: 'bitcoin', txid, ts, asset: A, raw, fee });
  // W1 sends 1 BTC. 0.4 arrives in W2; 0.6 leaves to someone who is not listed. BTC is $50,000.
  const per = [
    { addr: 'W1', legs: [L('buy', 86400, 100_000_000n), L('out', 2 * 86400, -100_000_000n)] },
    { addr: 'W2', legs: [L('out', 2 * 86400, 40_000_000n)] },
  ];
  const act = buildActivity(per, () => 50000);
  const w1 = act.rows.filter((r) => r.txid === 'out' && r.addr === 'W1');
  const w2 = act.rows.find((r) => r.txid === 'out' && r.addr === 'W2');
  assert.equal(w2.internal, true);
  near(w2.qty, 0.4);
  const internal = w1.find((r) => r.internal);
  const external = w1.find((r) => !r.internal);
  near(internal.qty, -0.4);
  near(external.qty, -0.6);
  assert.equal(external.large, true);
  assert.equal(internal.large, false);
  const f = flows(act.rows, () => 50000);
  assert.equal(f.inThen, 50000);
  assert.equal(f.outThen, 30000);
  assert.equal(f.own, 20000);
  const emptied = act.flags.filter((x) => x.kind === 'emptied');
  assert.deepEqual(emptied.map((x) => [x.addr, x.own]), [['W1', false]]);
});

test('uniswap v3 amounts: in range, below and above', async () => {
  const { uniAmounts, decodeString } = await import('../js/defi.js');
  const L = 10n ** 18n;
  const sqrt = (tick) => BigInt(Math.round(Math.pow(1.0001, tick / 2) * 2 ** 96));
  const mid = uniAmounts(L, sqrt(0), -600, 600); // price 1, symmetric range: equal amounts
  assert.equal(mid.inRange, true);
  assert.ok(Math.abs(mid.amount0 - mid.amount1) / mid.amount0 < 1e-6);
  assert.ok(Math.abs(mid.amount0 - 1e18 * (1 - Math.pow(1.0001, -300))) / mid.amount0 < 1e-6);
  const below = uniAmounts(L, sqrt(-1000), -600, 600);
  assert.equal(below.amount1, 0);
  assert.ok(below.amount0 > 0);
  const above = uniAmounts(L, sqrt(1000), -600, 600);
  assert.equal(above.amount0, 0);
  assert.equal(decodeString('0x' + '20'.padStart(64, '0') + '4'.padStart(64, '0') + '5553444300000000000000000000000000000000000000000000000000000000'), 'USDC');
});

test('contracts: a deposit stays open, a trade does not', async () => {
  const { contracts, rateContracts } = await import('../js/evm.js');
  const C = (hash, name) => ({ hash, name, is_contract: true, is_verified: true });
  const me = { hash: '0xME', is_contract: false };
  const tok = (a, s) => ({ type: 'ERC-20', address_hash: a, symbol: s, decimals: '18', reputation: 'ok' });
  const tt = (h, i, from, to, token, value, method) => ({ transaction_hash: h, log_index: i, timestamp: '2025-01-01T00:00:00Z', from, to, token, total: { value }, method });
  const raw = { addr: '0xME', txs: [], itxs: [], tts: [
    tt('a', 1, me, C('0xSTAKE', 'StakingVault'), tok('0xAAA', 'AAA'), '100000000000000000000', 'stake'),
    tt('b', 1, me, C('0xROUTER', 'Router'), tok('0xAAA', 'AAA'), '50000000000000000000', 'swap'),
    tt('b', 2, C('0xROUTER', 'Router'), me, tok('0xBBB', 'BBB'), '50000000000000000000', 'swap'),
  ] };
  const list = rateContracts(contracts('ethereum', { llama: 'ethereum', nativeSymbol: 'ETH', nativePrice: 'coingecko:ethereum' }, [raw]), () => 2);
  const by = (n) => list.find((c) => c.name === n);
  assert.equal(by('StakingVault').open, true);
  assert.equal(by('StakingVault').still, 200);
  assert.equal(by('StakingVault').deposited.now, 200);
  assert.equal(by('StakingVault').hint, 'deposit');
  assert.equal(by('Router').open, false);
});

test('contracts: a payment to an EIP-7702 wallet is not a deposit in a protocol', async () => {
  const { contracts, rateContracts } = await import('../js/evm.js');
  const me = { hash: '0xME', is_contract: false };
  // Blockscout sets is_contract on a delegated EOA: the account still belongs to a person.
  const friend = { hash: '0xFRIEND', name: null, is_contract: true, is_verified: true, proxy_type: 'eip7702' };
  const tok = { type: 'ERC-20', address_hash: '0xUSDC', symbol: 'USDC', decimals: '6', reputation: 'ok' };
  const raw = { addr: '0xME', txs: [
    { hash: 'eth', timestamp: '2025-01-01T00:00:00Z', from: me, to: friend, value: '1000000000000000000', status: 'ok', fee: { value: '0' } },
  ], itxs: [], tts: [
    { transaction_hash: 'usdc', log_index: 1, timestamp: '2025-01-02T00:00:00Z', from: me, to: friend, token: tok, total: { value: '100000000' }, method: 'transfer' },
  ] };
  const list = contracts('ethereum', { llama: 'ethereum', nativeSymbol: 'ETH', nativePrice: 'coingecko:ethereum' }, [raw]);
  assert.equal(list.length, 0);
  const rated = rateContracts(list, (id) => (id.includes('usdc') ? 1 : 3000), () => 1);
  assert.equal(rated.length, 0);
});

test('receipts: a stake is confirmed by its transaction, a plain purchase is not', async () => {
  const { receipts, rateReceipts } = await import('../js/evm.js');
  const me = { hash: '0xME' };
  const zero = { hash: '0x' + '0'.repeat(40) };
  const pool = { hash: '0xPOOL', is_contract: true };
  const tok = (a, s, n) => ({ type: 'ERC-20', address_hash: a, symbol: s, name: n, decimals: '18', reputation: 'ok' });
  const E = '000000000000000000';
  const tt = (h, i, from, to, token, value, method) => ({ transaction_hash: h, log_index: i, timestamp: '2025-01-01T00:00:00Z', from, to, token, total: { value }, method });
  const raw = { addr: '0xME', txs: [], itxs: [], tts: [
    tt('s', 1, me, pool, tok('0xmeme', 'MEME', 'Memecoin'), '100' + E, 'stake'),
    tt('s', 2, zero, me, tok('0xstk', 'stMEME', 'Staked Memecoin'), '100' + E, 'stake'),
    tt('b', 1, me, pool, tok('0xusdc', 'USDC', 'USD Coin'), '50' + E, 'swap'),
    tt('b', 2, pool, me, tok('0xrekt', 'REKT', 'Rekt'), '5' + E, 'swap'),
  ] };
  const asset = (a, s, n) => ({ key: 'ethereum:' + a, symbol: s, name: n, decimals: 18, priceId: 'ethereum:' + a });
  const balances = [{ asset: asset('0xstk', 'stMEME', 'Staked Memecoin'), raw: 100n * 10n ** 18n }, { asset: asset('0xrekt', 'REKT', 'Rekt'), raw: 5n * 10n ** 18n }];
  const price = (id) => ({ 'ethereum:0xmeme': 0.5, 'ethereum:0xusdc': 1 }[id] ?? null);
  const out = rateReceipts(receipts('ethereum', { llama: 'ethereum' }, [raw]), balances, price);
  assert.equal(out.length, 1);
  assert.equal(out[0].asset.symbol, 'stMEME');
  assert.equal(out[0].confirmed, true);
  assert.equal(out[0].value, 50);
});

test('nfts: grouped by collection and valued at floor', async () => {
  const { summarize } = await import('../js/nft.js');
  const items = [{ collection: 'apes', name: '#1' }, { collection: 'apes', name: '#2' }, { collection: 'spam', name: 'x' }, { collection: 'usd', name: 'y' }];
  const s = summarize(items, new Map([['apes', { floor: 2, symbol: 'ETH' }], ['spam', { floor: null, symbol: null }], ['usd', { floor: 30, symbol: 'USDC' }]]), 3000);
  assert.equal(s.count, 4);
  assert.equal(s.value, 2 * 2 * 3000 + 30);
  assert.deepEqual(s.groups.map((g) => g.slug), ['apes', 'usd', 'spam']);
});

test('flows: put in and taken out, then and now, without swaps or own transfers', async () => {
  const { flows } = await import('../js/activity.js');
  const r = (qty, usd, extra = {}) => ({ key: 'k', qty, usd, fee: false, internal: false, swap: false, ...extra });
  const f = flows([r(2, 100), r(-1, 80), r(-1, 70, { swap: true }), r(1, 70, { swap: true, key: 'x' }), r(-1, 60, { internal: true }), r(1, 60, { internal: true }), r(-0.1, 5, { fee: true })], (k) => (k === 'k' ? 200 : null));
  assert.equal(f.inThen, 100); assert.equal(f.inNow, 400);
  assert.equal(f.outThen, 80); assert.equal(f.outNow, 200);
  assert.equal(f.swapped, 70); assert.equal(f.own, 60); assert.equal(f.n, 6);
});

test('series: unpriced assets and unexplained negative balances do not bend the chart', async () => {
  const { series } = await import('../js/ledger.js');
  const line = (ts, key, qty, cost, posQty, posCost) => ({ ts, key, qty, cost, posQty, posCost });
  const book = { assets: [{ key: 'a', price: 10, asset: { priceId: 'pa' } }, { key: 'ghost', price: null, asset: { priceId: null } }],
    lines: [line(1000000, 'a', 1, 5, 1, 5), line(1100000, 'ghost', 1, 999, 1, 999), line(1200000, 'a', -3, 5, 0, 0)] };
  const s = series(book, new Map([['pa', [[900000, 5], [1150000, 8]]]]), 1300000);
  assert.ok(s.every((p) => p.value >= 0 && p.cost <= 5));
  assert.ok(s.some((p) => p.ts === 1200000));
  assert.equal(s.find((p) => p.ts === 1150000).value, 8);
});

test('bridges: same coin out on one network and in on another is a move, not a sale', async () => {
  const { pairBridges } = await import('../js/ledger.js');
  const it = (chain, ts, qty, extra = {}) => ({ chain, ts, qty, usd: Math.abs(qty) * 2000, priceId: 'coingecko:ethereum', symbol: 'ETH', fee: false, ...extra });
  const items = [it('ethereum', 1000, -1), it('base', 1600, 0.998), it('base', 90000, 0.5), it('arbitrum', 2000, -2), it('arbitrum', 2100, 1.5)];
  assert.equal(pairBridges(items), 1);
  assert.ok(items[0].bridge && items[0].bridge === items[1].bridge);
  assert.ok(!items[2].bridge && !items[3].bridge && !items[4].bridge);
});

test('bridges: cost moves with the coin and nothing is realized', () => {
  const E = 10n ** 18n;
  const ETHm = { key: 'ethereum:native', chain: 'ethereum', symbol: 'ETH', decimals: 18, priceId: 'coingecko:ethereum' };
  const ETHb = { key: 'base:native', chain: 'base', symbol: 'ETH', decimals: 18, priceId: 'coingecko:ethereum' };
  const leg = (chain, txid, ts, asset, raw) => ({ chain, txid, ts, asset, raw, fee: false });
  const px = { at: (id, ts) => (ts < 50000 ? 1000 : 3000) };
  const book = build([
    { chain: 'ethereum', legs: [leg('ethereum', 'a', 1000, ETHm, 1n * E), leg('ethereum', 'b', 60000, ETHm, -1n * E)], balances: [{ asset: ETHm, raw: 0n }], warnings: [] },
    { chain: 'base', legs: [leg('base', 'c', 61000, ETHb, 99n * E / 100n)], balances: [{ asset: ETHb, raw: 99n * E / 100n }], warnings: [] },
  ], px, new Map([['coingecko:ethereum', 3000]]));
  const b = book.assets.find((a) => a.key === 'base:native');
  near(book.assets.reduce((x, a) => x + a.realized, 0), 0);
  near(b.cost, 1000);
  near(b.unrealized, 0.99 * 3000 - 1000);
});

test('balance-only networks have value but no cost or result', () => {
  const BNB = { key: 'bsc:native', chain: 'bsc', symbol: 'BNB', decimals: 18, priceId: 'coingecko:binancecoin', noHistory: true };
  const book = build([{ chain: 'bsc', legs: [], balances: [{ asset: BNB, raw: 2n * 10n ** 18n }], warnings: [] }], { at: () => null }, new Map([['coingecko:binancecoin', 500]]));
  const a = book.assets[0];
  near(a.value, 1000);
  assert.equal(a.unrealized, null);
  assert.equal(a.recon.status, 'nohistory');
});

test('contracts: deposit, partial withdrawal, earnings and claims, then and now', async () => {
  const { contracts, rateContracts } = await import('../js/evm.js');
  const V = { hash: '0xVAULT', name: 'Vault', is_contract: true, is_verified: true };
  const me = { hash: '0xME', is_contract: false };
  const A = { type: 'ERC-20', address_hash: '0xAAA', symbol: 'AAA', decimals: '0', reputation: 'ok' };
  const R = { type: 'ERC-20', address_hash: '0xRRR', symbol: 'RWD', decimals: '0', reputation: 'ok' };
  const tt = (h, day, from, to, token, value) => ({ transaction_hash: h, log_index: 1, timestamp: new Date(day * 86400000).toISOString(), from, to, token, total: { value: String(value) }, method: 'deposit' });
  const raw = { addr: '0xME', txs: [], itxs: [], tts: [tt('d', 1, me, V, A, 100), tt('w', 10, V, me, A, 60), tt('w2', 20, V, me, A, 50), tt('c', 30, V, me, R, 5)] };
  const at = (id, t) => (id === 'ethereum:0xaaa' ? (t < 5 * 86400 ? 1 : 2) : 10);
  const [c] = rateContracts(contracts('ethereum', { llama: 'ethereum', nativeSymbol: 'ETH', nativePrice: 'coingecko:ethereum' }, [raw]), (id) => (id === 'ethereum:0xaaa' ? 3 : 10), at);
  near(c.deposited.then, 100); near(c.deposited.now, 300);
  near(c.withdrawn.then, 200); near(c.withdrawn.now, 300); // 60 + 40 of principal, at $2 then, $3 now
  near(c.earnings.then, 10 * 2 + 5 * 10); near(c.earnings.now, 10 * 3 + 5 * 10);
  near(c.still, 0);
  near(c.result, 200 + 70 - 100);
});

test('solana: program-derived addresses match associated token accounts', async () => {
  const { pda, b58decode } = await import('../js/soldefi.js');
  // Owner, mint and token account taken from mainnet (GBPKabo… holds this USDC-like mint in an ATA).
  const ata = await pda([b58decode('GBPKabosevVwhcrwatKqcKxzqi23mYQJCwJBv9woK9kJ'), b58decode('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), b58decode('GVHsb3S23k5wNsejDdu8DyypBhtT7nLn8uxoTuHWuXnr')], 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
  assert.equal(ata, 'w55a386tytfbtqcShFPXpcd6b2KzE62MQePMY7usPWs');
});

test('labels: a move to your own account is not a sale; ignored moves leave the ledger', () => {
  const E = 10n ** 18n;
  const A = { key: 'ethereum:native', chain: 'ethereum', symbol: 'ETH', decimals: 18, priceId: 'coingecko:ethereum' };
  const leg = (txid, ts, raw) => ({ chain: 'ethereum', txid, ts, asset: A, raw, fee: false });
  const px = { at: (id, ts) => (ts < 50000 ? 1000 : 3000) };
  const res = [{ chain: 'ethereum', legs: [leg('buy', 1000, 2n * E), leg('cex', 60000, -1n * E), leg('dust', 61000, 1n * E / 1000n)], balances: [{ asset: A, raw: 1001n * E / 1000n }], warnings: [] }];
  const plain = build(res, px, new Map([['coingecko:ethereum', 3000]]));
  near(plain.assets[0].realized, 2000);
  const labeled = build(res, px, new Map([['coingecko:ethereum', 3000]]), new Map([['ethereum|cex|ethereum:native', 'own'], ['ethereum|dust|ethereum:native', 'ignore']]));
  near(labeled.assets[0].realized, 0);
  near(labeled.assets[0].cost, 1000);
  assert.equal(labeled.assets[0].recon.status, 'ok');
});

test('labels: coins returning from your own account keep the cost that left', () => {
  const E = 10n ** 18n;
  const A = { key: 'ethereum:native', chain: 'ethereum', symbol: 'ETH', decimals: 18, priceId: 'coingecko:ethereum' };
  const leg = (txid, ts, raw) => ({ chain: 'ethereum', txid, ts, asset: A, raw, fee: false });
  const px = { at: (id, ts) => (ts < 50000 ? 1000 : 3000) };
  // Buy 2 ETH at $1000, send 1 to an unlisted account, receive that 1 back when the price is $3000.
  const res = [{ chain: 'ethereum', legs: [leg('buy', 1000, 2n * E), leg('toCex', 60000, -1n * E), leg('fromCex', 90000, 1n * E)], balances: [{ asset: A, raw: 2n * E }], warnings: [] }];
  const book = build(res, px, new Map([['coingecko:ethereum', 3000]]), new Map([['ethereum|toCex|ethereum:native', 'own'], ['ethereum|fromCex|ethereum:native', 'own']]));
  const a = book.assets[0];
  near(a.realized, 0);
  near(a.cost, 2000);
  near(a.avg, 1000);
  near(a.unrealized, 4000);
});

test('xpub: addresses match the BIP84 and BIP44 test vectors; RIPEMD-160 matches its spec', async () => {
  const { parse, derive, ripemd160 } = await import('../js/xpub.js');
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  assert.equal(hex(ripemd160(new TextEncoder().encode('abc'))), '8eb208f7e05d987a9b044a8e98c6b087f15a0bfc');
  const z = await parse('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs');
  assert.equal(await derive(z, 0, 0), 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  assert.equal(await derive(z, 1, 0), 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el');
  const x = await parse('xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj');
  assert.equal(await derive(x, 0, 0), '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA');
});

test('prices: a low-confidence quote is ignored', async () => {
  const { Prices } = await import('../js/prices.js');
  const net = { json: async () => ({ coins: { 'ethereum:0xfake': { price: 5e-6, symbol: 'PEPE', confidence: 0.83 }, 'coingecko:pepe': { price: 3.5e-6, symbol: 'PEPE', confidence: 0.99 } } }), log: new Map() };
  const p = new Prices(net);
  const cur = await p.current(['ethereum:0xfake', 'coingecko:pepe']);
  assert.equal(cur.has('ethereum:0xfake'), false);
  assert.equal(cur.get('coingecko:pepe'), 3.5e-6);
  assert.ok(p.doubtful.has('ethereum:0xfake'));
});

test('series: an asset with no price yet is left out of both lines, not drawn as a drop to zero', async () => {
  const { series } = await import('../js/ledger.js');
  const line = (ts, key, qty, posQty, posCost) => ({ ts, key, qty, cost: null, usd: null, posQty, posCost });
  const book = { assets: [{ key: 'a', price: 10, asset: { priceId: 'pa' } }, { key: 'b', price: 2, asset: { priceId: 'pb' } }],
    lines: [line(100 * 86400, 'a', 1, 1, 5), line(110 * 86400, 'b', 100, 100, 150)] };
  // b's market chart only starts 60 days after the purchase.
  const s = series(book, new Map([['pa', [[90 * 86400, 5], [200 * 86400, 9]]], ['pb', [[170 * 86400, 1]]]]), 300 * 86400);
  const mid = s.find((p) => p.ts === 110 * 86400);
  assert.equal(mid.value, 5);
  assert.equal(mid.cost, 5);
  assert.equal(mid.missing, 1);
  const end = s.at(-1);
  assert.equal(end.value, 10 + 200);
  assert.equal(end.cost, 155);
});
