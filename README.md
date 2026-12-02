# hodlXray

**See through your wallets. Nobody sees you.**

A crypto portfolio tracker that runs entirely in your browser. Paste public addresses (Bitcoin, xpub/ypub/zpub, 0x, Solana) and see what you hold, what you paid and what you made, across Bitcoin, Ethereum and its L2s, BNB Chain, Avalanche and Solana.

- No account, no cookies, no analytics, no database. The page has no backend.
- Addresses stay in the tab (or on your device, if you turn that on). Extended keys never leave the browser: addresses are derived locally.
- Every public data source the page may call is listed in its Content-Security-Policy and in the network log on the page.

Use it at **https://hodlxray.com**. What works without a key, which optional keys unlock more and what each provider sees: **https://hodlxray.com/setup.html**.

## Repository

| Folder | What |
|---|---|
| `web/` | The app: static HTML, CSS and plain ES modules, no build step. See [`web/README.md`](web/README.md) for scope, how it counts, tests and privacy notes. |
| `brand/` | Logo files, colour and UI tokens, fonts and the brand guidelines PDF. |

## Run it yourself

```bash
cd web
python3 -m http.server 8000            # open http://127.0.0.1:8000
node --test tests/ledger.test.mjs      # unit tests
```

Any static web server works. `node web/tools/offline.mjs hodlxray.html` (from the repository root) builds the single-file copy that opens from disk and can talk to a node on your own machine. `web/tools/release.sh <empty-dir>` builds the `site` branch that the hosted page is deployed from.

## License

[GNU Affero General Public License v3.0](LICENSE). You may use, study, change and share it; if you run a changed version as a service, you must offer its source to its users.
