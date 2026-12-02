// Usage: node web/tests/backtest-eth.mjs <0x address> ...
// Balances from Blockscout (what the app uses) against an Ethereum node read directly (publicnode).
const RPC = 'https://ethereum-rpc.publicnode.com';
const rpc = async (method, params) => (await (await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()).result;
for (const a of process.argv.slice(2)) {
  const info = await (await fetch(`https://eth.blockscout.com/api/v2/addresses/${a}`)).json();
  const toks = (await (await fetch(`https://eth.blockscout.com/api/v2/addresses/${a}/tokens?type=ERC-20`)).json()).items;
  const node = BigInt(await rpc('eth_getBalance', [a, 'latest']));
  let same = 0, diff = [];
  for (const t of toks.slice(0, 30)) {
    const v = BigInt(await rpc('eth_call', [{ to: t.token.address_hash, data: '0x70a08231' + a.slice(2).toLowerCase().padStart(64, '0') }, 'latest']) || '0x0');
    if (v === BigInt(t.value)) same++; else diff.push(`${t.token.symbol}: explorer ${t.value} node ${v}`);
  }
  console.log(a.slice(0, 10), 'ETH explorer', info.coin_balance, 'node', String(node), node === BigInt(info.coin_balance || 0) ? 'SAME' : 'DIFF', '| tokens same', same, 'of', Math.min(30, toks.length), diff.slice(0, 3));
}
