## What changed and why

## How it was tested
- [ ] `node --test web/tests/ledger.test.mjs`
- [ ] Opened the page locally (`python3 -m http.server` in `web/`) with a real address

## Privacy
- [ ] No new host, or the new host is in the CSP of `web/index.html` and listed on `web/setup.html` with what it sees
- [ ] No analytics, no third-party script, nothing sent to this site's server
