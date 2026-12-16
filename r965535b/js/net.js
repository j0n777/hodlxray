// Fetch with per-host pacing, retry and an in-memory cache. Nothing is written to disk.
export class NetError extends Error {
  constructor(url, reason, status) {
    super(`${new URL(url).host}: ${reason}`);
    this.url = url;
    this.status = status;
  }
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 520, 522, 524]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Net {
  constructor({ limits = {}, tries = 6, maxWait = 60000, onChange = () => {}, sendOrigin = [] } = {}) {
    this.limits = limits; // requests per second, by host
    this.sendOrigin = new Set(sendOrigin); // hosts whose bot filter refuses requests without a Referer
    this.tries = tries;
    this.maxWait = maxWait;
    this.onChange = onChange;
    this.cache = new Map();
    this.next = new Map(); // host -> earliest time of the next call
    this.gap = new Map(); // host -> current interval (grows on 429)
    this.log = new Map(); // host -> { calls, failed }
    this.tags = new Map(); // caller-chosen label (a wallet) -> calls made for it
    this.status = '';
  }

  _host(url) {
    const host = new URL(url).host;
    if (!this.log.has(host)) this.log.set(host, { calls: 0, failed: 0 });
    if (!this.gap.has(host)) this.gap.set(host, 1000 / (this.limits[host] || this.limits.default || 3));
    return host;
  }

  async _pace(host) {
    const now = Date.now();
    const at = Math.max(now, this.next.get(host) || 0);
    this.next.set(host, at + this.gap.get(host));
    if (at > now) await sleep(at - now);
  }

  // GET, or POST when `body` is given (JSON-RPC). `tag` counts the call for one wallet's progress.
  async json(url, { body, tag, headers } = {}) {
    const key = body ? url + '|' + JSON.stringify(body) : url;
    if (this.cache.has(key)) return this.cache.get(key);
    const host = this._host(url);
    const entry = this.log.get(host);
    let last = 'no response';
    let status;
    let timeouts = 0; // a query that times out twice is too heavy for the source: stop instead of waiting minutes
    let i = 0;
    for (; i < this.tries; i++) {
      await this._pace(host);
      let wait;
      try {
        entry.calls++;
        if (tag) this.tags.set(tag, (this.tags.get(tag) ?? 0) + 1);
        this.onChange();
        const r = await fetch(url, {
          method: body ? 'POST' : 'GET',
          headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) },
          body: body ? JSON.stringify(body) : undefined,
          referrerPolicy: this.sendOrigin.has(host) ? 'strict-origin' : 'no-referrer', credentials: 'omit', signal: AbortSignal.timeout(30000),
        });
        status = r.status;
        if (r.ok) {
          const data = await r.json();
          const rpcErr = body && data && data.error;
          if (rpcErr && (rpcErr.code === 429 || rpcErr.code === -32005 || /rate|limit|too many|timeout|busy/i.test(String(rpcErr.message)))) {
            status = 429; // rate limit reported inside the JSON-RPC answer
          } else if (rpcErr) {
            entry.failed++;
            throw new NetError(url, `RPC error ${rpcErr.code}: ${String(rpcErr.message).slice(0, 80)}`, status);
          } else {
            this.cache.set(key, data);
            this.status = '';
            return data;
          }
        }
        if (!RETRYABLE.has(status)) {
          entry.failed++;
          throw new NetError(url, `HTTP ${status}`, status);
        }
        if (status === 429) this.gap.set(host, Math.min(this.gap.get(host) * 2, 30000));
        const ra = Number(r.headers.get('Retry-After'));
        if (Number.isFinite(ra) && ra > 0) wait = ra * 1000;
        last = `HTTP ${status}`;
      } catch (e) {
        if (e instanceof NetError) throw e;
        last = e.message || 'network error';
        if (e.name === 'TimeoutError' && ++timeouts >= 2) break;
      }
      if (i === this.tries - 1) break;
      const ms = Math.min(this.maxWait, wait ?? 1500 * 2 ** i * (0.5 + Math.random() / 2));
      this.status = `${host} answered ${last}; retrying in ${Math.round(ms / 1000)}s`;
      this.onChange();
      await sleep(ms);
    }
    entry.failed++;
    this.status = '';
    throw new NetError(url, `${last} after ${Math.min(i + 1, this.tries)} tries`, status);
  }
}
