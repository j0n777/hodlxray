<div align="center">

<a href="https://hodlxray.com">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/img/logo-dark.svg">
    <img src="web/img/logo-light.svg" alt="hodlXray" width="360">
  </picture>
</a>

### See through your wallets. Nobody sees you.

A crypto portfolio tracker that runs entirely in your browser.<br>
Paste public addresses and see what you hold, what you paid and what you made.<br>
No account. No backend. No cookies. No analytics.

<br>

[![Live](https://img.shields.io/badge/live-hodlxray.com-ff9d2e?style=flat-square&labelColor=0a0c0b)](https://hodlxray.com)
[![License: AGPL-3.0](https://img.shields.io/github/license/j0n777/hodlxray?style=flat-square&labelColor=0a0c0b&color=4fd08a)](LICENSE)
[![Stars](https://img.shields.io/github/stars/j0n777/hodlxray?style=flat-square&labelColor=0a0c0b&color=ff9d2e)](https://github.com/j0n777/hodlxray/stargazers)
[![Tests](https://img.shields.io/github/actions/workflow/status/j0n777/hodlxray/tests.yml?branch=main&style=flat-square&labelColor=0a0c0b&label=tests)](https://github.com/j0n777/hodlxray/actions/workflows/tests.yml)
[![Last commit](https://img.shields.io/github/last-commit/j0n777/hodlxray?style=flat-square&labelColor=0a0c0b&color=e4e9e5)](https://github.com/j0n777/hodlxray/commits/main)
<br>
![No backend](https://img.shields.io/badge/backend-none-e4e9e5?style=flat-square&labelColor=0a0c0b)
![No tracking](https://img.shields.io/badge/tracking-none-e4e9e5?style=flat-square&labelColor=0a0c0b)
![No build step](https://img.shields.io/badge/build_step-none-e4e9e5?style=flat-square&labelColor=0a0c0b)
![Vanilla JS](https://img.shields.io/badge/vanilla-JS_modules-e4e9e5?style=flat-square&labelColor=0a0c0b)

**[Open the tracker](https://hodlxray.com)** · **[Setup: keys, nodes and sources](https://hodlxray.com/setup.html)** · **[Brand kit](brand/)**

<br>

<img src="docs/demo.gif" alt="Pasting a Bitcoin address into hodlXray and going through the overview, tokens, activity and fees tabs" width="900">

</div>

---

## Why

Portfolio trackers usually want an account, an email, a wallet connection or an API key from your exchange, and they keep your whole portfolio on their servers. hodlXray does the opposite:

- **The page has no backend.** It is static HTML, CSS and plain JavaScript modules. Your browser reads the public chain data directly and does all the math locally.
- **Nothing to sign up for.** Paste a public address. Never a seed phrase, never a private key.
- **Extended keys stay local.** For an `xpub`/`ypub`/`zpub`, the addresses are derived in your browser; the key itself is never sent anywhere.
- **Every host it may call is written in the page's Content-Security-Policy**, and the network log at the bottom of the page lists every request the tab made.
- **Addresses live in the tab.** Closing it erases the session, unless you turn on "remember on this device". "Keep in link" puts them after the `#`, which browsers never send to servers.

## What it reads

| Network | Source (no key needed) | What you get |
|---|---|---|
| **Bitcoin** | mempool.space, with blockstream.info as backup | Addresses and `xpub`/`ypub`/`zpub` (derived locally, gap limit 20). Full history, cost and result. |
| **Ethereum, Base, Arbitrum, Optimism, Polygon, zkSync Era, Unichain** | Blockscout API v2 | One 0x address is read on all of them at once. Full history, cost and result. |
| **Avalanche** | Routescan | Full history, cost and result. |
| **BNB Chain** | Public RPC + PancakeSwap token list | Balances. Full history with an Etherscan key that covers BSC. |
| **Solana** | Jupiter + PublicNode | Holdings, Kamino positions, Kamino and Raydium share tokens. History and Orca/Raydium positions with your own RPC (Helius free tier works). |
| **NFTs** (Ethereum) | OpenSea | Collections valued at floor, with a free key the page can create for you. |

Prices come from DefiLlama (prices it marks as low-confidence are refused); other currencies (BRL, EUR, GBP) use the ECB rate from Frankfurter.

## Screenshots

<table>
<tr>
<td width="50%"><img src="docs/themes.png" alt="Overview in the dark and light themes"><br><sub><b>Overview</b>: net worth against cost basis over time, result, realized and open, fees. Dark terminal by default, paper-light one click away.</sub></td>
<td width="50%"><img src="docs/token.png" alt="Per-token view of Ether"><br><sub><b>Every token</b>: holdings, average cost, realized and unrealized, every entry and exit on the price chart, value then and value today.</sub></td>
</tr>
<tr>
<td><img src="docs/defi.png" alt="DeFi tab"><br><sub><b>DeFi</b>: per contract, money put in and taken out at the day's price and at today's, earnings, "if it all comes back" and "vs just holding". Aave v3, Uniswap v3, staked tokens, Kamino, Orca, Raydium.</sub></td>
<td><img src="docs/activity.png" alt="Activity tab"><br><sub><b>Activity</b>: put in, taken out, swapped and moved between your own wallets, month by month, with large moves, emptied wallets and address-poisoning dust flagged.</sub></td>
</tr>
<tr>
<td><img src="docs/share-card.png" alt="Fees share card"><br><sub><b>Fees</b>: what you paid the networks, by chain and by year, and a share image with totals only: no address, no token list.</sub></td>
<td><img src="docs/mobile.png" alt="hodlXray on a phone, dark and light"><br><sub><b>Phone</b>: same app, same numbers, no horizontal scroll.</sub></td>
</tr>
</table>

<sub>Screenshots taken on hodlxray.com with public addresses: a large Bitcoin address and vitalik.eth.</sub>

## How it counts

- **Average cost per asset.** Every inflow is a buy at that moment's market price and every outflow a sale, unless you label the move as *my other account* (the cost moves with it, nothing is realized) or *ignore*.
- **Moves between the wallets you added cancel out**, and **bridges** between networks are paired so the cost moves instead of counting a sale.
- **Balance check.** The balance rebuilt from history is compared, in base units, with the balance the chain reports; anything that does not match is flagged, and so is any history the explorer could not return in full.
- **Thin markets are called out.** A holding worth more than two days of the token's trading volume is marked THIN MARKET, and the overview shows your total without those tokens.

## Run it yourself

```bash
git clone https://github.com/j0n777/hodlxray
cd hodlxray/web
python3 -m http.server 8000            # open http://127.0.0.1:8000
```

Any static web server works. There is nothing to install and nothing to build.

**Fully offline, against your own node.** The *download this page* link (or `node web/tools/offline.mjs hodlxray.html`) gives you the whole app as one HTML file. Opened from disk it can talk to your own Esplora/mempool instance and your own Ethereum node, so no third party sees your addresses.

```bash
node --test web/tests/ledger.test.mjs              # unit tests
node web/tests/live.mjs <address> ...              # check against the real sources
python3 web/tests/backtest-btc.py <address>        # independent BTC recomputation (Blockstream + Kraken closes)
web/tools/release.sh <empty-dir>                   # build the `site` branch (CI does this on every merge to main)
```

## Repository

```
web/            the app: index.html, setup.html, style.css, js/ (ES modules), tests/, tools/
brand/          logo files, colour and UI tokens, fonts, brand guidelines PDF
docs/           screenshots for this page
```

[`web/README.md`](web/README.md) has the full scope, the counting rules and the privacy notes per source.

## Privacy, plainly

hodlXray keeps no record of what you look up. The public sources it reads from **do** see your IP and the addresses you ask about, and a provider that receives several of your addresses in one session can link them. If that matters to you, use a VPN or Tor, or run the offline copy against your own node. The [setup page](https://hodlxray.com/setup.html) lists every source and exactly what each one sees.

## Contributing

Issues and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Keep it static, dependency-free and private by default. Security problems go through [private reporting](SECURITY.md), not public issues.

## License

[GNU Affero General Public License v3.0](LICENSE). Use it, study it, change it, share it. If you run a modified version as a service, offer its source to its users.

<div align="center">
<br>

[![Star History Chart](https://api.star-history.com/svg?repos=j0n777/hodlxray&type=Date)](https://star-history.com/#j0n777/hodlxray&Date)

<sub>If hodlXray saved you a spreadsheet, a ⭐ helps other people find it.</sub>

</div>
