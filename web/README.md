# hodlXray: crypto portfolio tracker that runs in the browser

Static page. Paste public addresses, the browser reads the chains directly and does the math locally.
No backend, no account, no cookies, no database. Addresses stay in the tab (or on the device, if you
turn that on); closing the tab erases the session.

## Scope

- **Bitcoin**: addresses and extended public keys (xpub, ypub, zpub). Addresses are derived in the
  browser; the key is never sent. Data from an Esplora API (mempool.space, blockstream.info if it fails, or your own).
- **EVM**: every 0x address is read on Ethereum, Base, Arbitrum, Optimism, Polygon, zkSync Era and
  Unichain (Blockscout API v2, no key), Avalanche (Routescan, no key) and BNB Chain (balances over
  public RPC from the PancakeSwap token list; full history with an Etherscan key that covers BSC).
  Bridges between networks are paired and move their cost instead of counting a sale.
- **Solana**: holdings from Jupiter's public API. History and Orca/Raydium positions need a Solana
  RPC that answers browsers (the official public RPC answers 403 to any request with an Origin header).
- **DeFi**: per contract, money put in and taken out at the price of each day and at today's price,
  earnings, result and "vs just holding" (any protocol, any EVM network); Aave v3 and Uniswap v3 read
  on Ethereum mainnet; staked/receipt tokens confirmed by your own transactions; Orca Whirlpool and
  Raydium CLMM positions; Kamino Lend (deposits, borrows, invested and result from Kamino's API);
  Kamino liquidity/vault shares and Raydium LP tokens priced from their share price.
- **NFTs** on Ethereum with an OpenSea key (a free 7-day key can be created from the page).
- **Fees** tab with a shareable image that carries no address.
- Prices in US dollars from DefiLlama; display in BRL, EUR or GBP at today's ECB rate (Frankfurter).

## How it counts

Average cost per asset. Every inflow is a buy at that moment's market price, every outflow a sale,
unless you label a move as "my other account" (the cost moves with it, nothing is realized) or
"ignore". Moves between the listed wallets cancel out. The balance rebuilt from history is compared,
in base units, with the balance the chain reports; assets that do not match are flagged.

## Run and test

```bash
cd web
python3 -m http.server 8000        # open http://127.0.0.1:8000
node --test tests/ledger.test.mjs  # unit tests
node tests/live.mjs <address> ...  # check against the real sources
web/tools/release.sh <empty-dir>   # from the repo root: rebuild the `site` deploy branch
node web/tools/offline.mjs out.html  # the downloadable single-file version
```

## Your own node, offline

`hodlxray.html` (the "download this page" link) is the whole app in one file. Opened from the disk,
its security policy allows any https host and `localhost`, so the checks tab can point Bitcoin at
your own Esplora (mempool) instance and Ethereum at your own node. Opened from disk, the Base,
Arbitrum and Polygon explorers refuse requests (they require a Referer), so those networks are skipped.

## Privacy

The hosted page can only call the hosts listed in the Content-Security-Policy of `index.html`.
Those sources see the visitor's IP and the addresses asked; the network log on the page lists every
call. The host of this page sees only the page load. "Keep in link" puts the addresses after `#`,
which browsers do not send to servers. Base, Arbitrum and Polygon's explorers receive this site's
bare origin as Referer (they refuse requests without it); everything else gets no Referer.

## Search engines and agents

- `robots.txt` (with a `Content-Signal` line: search and AI answers yes, AI training no), `sitemap.xml`,
  `llms.txt` and `index.md` (the home page as Markdown) are served from the site root.
  `.htaccess` answers `Accept: text/markdown` on `/` with `index.md`, sends a `Link` header pointing at
  `index.md` and `llms.txt`, and keeps the downloadable `hodlxray.html` out of search results.
- Each page has a canonical URL and JSON-LD (Organization, WebSite, WebApplication, SoftwareSourceCode).
  `node web/tools/check-seo.mjs` checks them; add new pages to `sitemap.xml` and to `web/tools/release.sh`.
- WebMCP: the form carries `toolname`/`tooldescription` (declarative, answered through `respondWith`), and
  `js/app.js` registers the same `track_wallet` tool when the browser offers `document.modelContext`.
- There is no MCP server card: the site has no MCP server, so publishing one would advertise an endpoint
  that does not exist.

## Brand

The logo files, colour tokens and the guidelines PDF are in `brand/` at the repository root.
The name is written `hodlXray`.
