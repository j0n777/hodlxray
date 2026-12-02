// US dollar prices from DefiLlama (free, no key).
import { NetError } from './net.js';

const LLAMA = 'https://coins.llama.fi';
const hour = (ts) => Math.round(ts / 3600) * 3600;

// DefiLlama gives each price a confidence. A low one usually means a thin pool, as with copycat
// tokens that reuse a famous name (a "PEPE" that is not PEPE). Those are treated as having no price.
export const MIN_CONFIDENCE = 0.9;
const trusted = (p) => p.confidence == null || p.confidence >= MIN_CONFIDENCE;

export class Prices {
  constructor(net) {
    this.net = net;
    this.hist = new Map(); // `${id}|${hour}` -> price or null
    this.symbols = new Map(); // price id -> ticker, as DefiLlama names it
    this.doubtful = new Set(); // price ids whose only price had a low confidence
    this.warnings = new Set();
  }

  // points: array of [priceId, ts]. Timestamps are rounded to the hour, so a busy wallet asks for
  // far fewer prices; each (coin, hour) is fetched once per session.
  async historical(points) {
    const todo = new Map();
    for (const [id, ts] of points) {
      const t = hour(ts);
      const k = `${id}|${t}`;
      if (!this.hist.has(k)) todo.set(k, [id, t]);
    }
    const list = [...todo.values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
    const batches = [];
    for (let i = 0; i < list.length; i += 40) batches.push(list.slice(i, i + 40));
    const one = async (items) => {
      const batch = {};
      for (const [id, t] of items) (batch[id] ||= []).push(t);
      let d = null;
      try {
        d = await this.net.json(`${LLAMA}/batchHistorical?coins=${encodeURIComponent(JSON.stringify(batch))}&searchWidth=6h`);
      } catch (e) {
        if (!(e instanceof NetError)) throw e;
        this.warnings.add(`Historical prices unavailable (${e.message}); some moves have no price.`);
      }
      for (const [id, tss] of Object.entries(batch)) {
        const got = (d && d.coins && d.coins[id] && d.coins[id].prices) || [];
        for (const t of tss) {
          let best = null;
          for (const p of got) if (!best || Math.abs(p.timestamp - t) < Math.abs(best.timestamp - t)) best = p;
          this.hist.set(`${id}|${t}`, best && Math.abs(best.timestamp - t) <= 6 * 3600 && trusted(best) ? best.price : null);
        }
      }
    };
    for (let i = 0; i < batches.length; i += 3) await Promise.all(batches.slice(i, i + 3).map(one));
  }

  at(id, ts) {
    const v = this.hist.get(`${id}|${hour(ts)}`);
    return v == null ? null : v;
  }

  async current(ids) {
    const out = new Map();
    const list = [...new Set(ids)].sort();
    for (let i = 0; i < list.length; i += 60) {
      try {
        const d = await this.net.json(`${LLAMA}/prices/current/${list.slice(i, i + 60).join(',')}?searchWidth=4h`);
        for (const [k, v] of Object.entries(d.coins || {})) {
          if (v.symbol) this.symbols.set(k, v.symbol);
          if (trusted(v)) out.set(k, v.price); else this.doubtful.add(k);
        }
      } catch (e) {
        if (!(e instanceof NetError)) throw e;
        this.warnings.add(`Current prices unavailable (${e.message}); some assets have no value.`);
      }
    }
    return out;
  }

  // Price series per coin from `start` to `end`.
  async charts(ids, start, end) {
    // About 300 points whatever the age of the wallet: the API refuses more than ~400 points per request.
    const n = Math.max(1, Math.ceil((end - start) / 86400 / 300));
    const period = `${n}d`;
    const span = Math.ceil((end - start) / (n * 86400)) + 1;
    const per = Math.max(1, Math.floor(400 / span));
    const list = [...new Set(ids)].sort();
    const out = new Map();
    for (let i = 0; i < list.length; i += per) {
      try {
        const d = await this.net.json(`${LLAMA}/chart/${list.slice(i, i + per).join(',')}?start=${Math.floor(start)}&span=${span}&period=${period}`);
        for (const [k, v] of Object.entries(d.coins || {})) out.set(k, (v.prices || []).map((p) => [p.timestamp, p.price]));
      } catch (e) {
        if (!(e instanceof NetError)) throw e; // no series: that asset has no chart, the numbers stay
      }
    }
    return out;
  }
}
