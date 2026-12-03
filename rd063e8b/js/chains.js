// EVM networks and where each one is read from. All sources are free and answer browsers directly.
//  blockscout: full history from a Blockscout API v2 instance, no key.
//  scan: full history from an Etherscan-compatible API (Routescan needs no key; Etherscan needs one).
//  balances: what is held now, read over public JSON-RPC from a token list. No history, so no cost or result.

const ETH = { nativeSymbol: 'ETH', nativeName: 'Ether', nativePrice: 'coingecko:ethereum' };

export const CHAINS = {
  ethereum: { name: 'Ethereum', short: 'eth', id: 1, src: 'blockscout', host: 'https://eth.blockscout.com', llama: 'ethereum', ...ETH, explorer: 'https://eth.blockscout.com/tx/' },
  base: { name: 'Base', short: 'base', id: 8453, src: 'blockscout', host: 'https://base.blockscout.com', llama: 'base', ...ETH, explorer: 'https://base.blockscout.com/tx/' },
  arbitrum: { name: 'Arbitrum', short: 'arb', id: 42161, src: 'blockscout', host: 'https://arbitrum.blockscout.com', llama: 'arbitrum', ...ETH, explorer: 'https://arbitrum.blockscout.com/tx/' },
  optimism: { name: 'Optimism', short: 'op', id: 10, src: 'blockscout', host: 'https://explorer.optimism.io', llama: 'optimism', ...ETH, explorer: 'https://explorer.optimism.io/tx/' },
  polygon: { name: 'Polygon', short: 'pol', id: 137, src: 'blockscout', host: 'https://polygon.blockscout.com', llama: 'polygon', nativeSymbol: 'POL', nativeName: 'Polygon', nativePrice: 'coingecko:polygon-ecosystem-token', explorer: 'https://polygon.blockscout.com/tx/' },
  zksync: { name: 'zkSync Era', short: 'zks', id: 324, src: 'blockscout', host: 'https://zksync.blockscout.com', llama: 'era', ...ETH, explorer: 'https://zksync.blockscout.com/tx/' },
  unichain: { name: 'Unichain', short: 'uni', id: 130, src: 'blockscout', host: 'https://unichain.blockscout.com', llama: 'unichain', ...ETH, explorer: 'https://unichain.blockscout.com/tx/' },
  avalanche: { name: 'Avalanche', short: 'avax', id: 43114, src: 'scan', host: 'https://api.routescan.io/v2/network/mainnet/evm/43114/etherscan/api', llama: 'avax', nativeSymbol: 'AVAX', nativeName: 'Avalanche', nativePrice: 'coingecko:avalanche-2', explorer: 'https://snowtrace.io/tx/' },
  // BNB Chain has no free history source left (Etherscan moved it to paid plans in Nov 2025). Without a
  // key it shows balances only; an Etherscan key with BSC access switches it to full history.
  bsc: { name: 'BNB Chain', short: 'bsc', id: 56, src: 'balances', rpc: 'https://bsc-rpc.publicnode.com', tokens: 'https://tokens.pancakeswap.finance/pancakeswap-extended.json', keyed: 'https://api.etherscan.io/v2/api?chainid=56', llama: 'bsc', nativeSymbol: 'BNB', nativeName: 'BNB', nativePrice: 'coingecko:binancecoin', explorer: 'https://bscscan.com/tx/' },
};

export const chainName = (id) => (CHAINS[id] ? CHAINS[id].name : id === 'bitcoin' ? 'Bitcoin' : id === 'solana' ? 'Solana' : id);
export const chainShort = (id) => (CHAINS[id] ? CHAINS[id].short : id === 'bitcoin' ? 'btc' : id === 'solana' ? 'sol' : id);
