# hodlXray: crypto portfolio tracker without login

> See through your wallets. Nobody sees you.

hodlXray is a crypto portfolio tracker that runs entirely in your browser. Paste public addresses and see what you hold, what you paid and what you made. No account, no backend, no cookies, no analytics.

Open the tracker in a browser: https://hodlxray.com/ (the app needs JavaScript; this Markdown version describes it).

## What it reads

| Network | Source (no key needed) | What you get |
|---|---|---|
| Bitcoin | mempool.space, blockstream.info as backup | Addresses and xpub/ypub/zpub (derived locally, gap limit 20). Full history, cost and result. |
| Ethereum, Base, Arbitrum, Optimism, Polygon, zkSync Era, Unichain | Blockscout API v2 | One 0x address is read on all of them at once. Full history, cost and result. |
| Avalanche | Routescan | Full history, cost and result. |
| BNB Chain | Public RPC + PancakeSwap token list | Balances. Full history with an Etherscan key that covers BSC. |
| Solana | Jupiter + PublicNode | Holdings, Kamino positions, Kamino and Raydium share tokens. History and Orca/Raydium positions with your own RPC. |
| NFTs (Ethereum) | OpenSea | Collections valued at floor, with a free key. |

Prices come from DefiLlama; BRL, EUR and GBP use the ECB rate from Frankfurter.

## How it counts

Average cost per asset. Every inflow is a buy at that moment's market price, every outflow a sale, unless you label a move as "my other account" (the cost moves with it) or "ignore". Moves between the listed wallets cancel out. The balance rebuilt from history is compared with the balance the chain reports; assets that do not match are flagged.

## Privacy

- Never a seed phrase or a private key: only public addresses.
- Extended keys (xpub) stay in the browser; only derived addresses are looked up.
- Every host the page may call is listed in its Content-Security-Policy, and the network log on the page lists every request.
- The public sources see your IP and the addresses you ask about. Use a VPN or Tor if that matters to you.

## Links

- [Setup: keys, nodes and sources](https://hodlxray.com/setup.html)
- [About](https://hodlxray.com/about.html)
- [Contact](https://hodlxray.com/contact.html)
- [Terms of use and privacy](https://hodlxray.com/terms.html)
- [Source code (AGPL-3.0)](https://github.com/j0n777/hodlxray)
