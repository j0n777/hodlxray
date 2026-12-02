# Contributing

Thanks for helping. A few rules keep hodlXray what it is:

1. **Static and dependency-free.** Plain HTML, CSS and ES modules in `web/`. No build step, no npm packages in the app.
2. **Private by default.** No analytics, no third-party scripts, no calls to this site's server. A new data source needs its host in the Content-Security-Policy of `web/index.html` and a row on `web/setup.html` saying what that provider sees.
3. **Numbers you can check.** A change to how something is counted comes with a test in `web/tests/ledger.test.mjs`, and ideally a check against a real address with `web/tests/live.mjs`.
4. **Every string from the network is escaped** before it reaches the page (`esc()` in `web/js/app.js`).

## Local setup

```bash
cd web
python3 -m http.server 8000
node --test tests/ledger.test.mjs
```

Open a pull request against `main`; the template has a short checklist.
