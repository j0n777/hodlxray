// NFTs through the OpenSea API v2, which needs a key on every call. EXPERIMENTAL.
// The page can ask OpenSea for its free instant key (no signup, valid 7 days) or use a key you paste.
const OS = 'https://api.opensea.io/api/v2';

export async function instantKey() {
  const r = await fetch(`${OS}/auth/keys`, { method: 'POST', referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!r.ok) throw new Error(`OpenSea refused to issue a key (HTTP ${r.status})`);
  const d = await r.json();
  const key = d.api_key || d.key || d.apiKey || (d.data && (d.data.api_key || d.data.key));
  if (!key) throw new Error('OpenSea answered without a key');
  return { key, expires: d.expires_at || (d.data && d.data.expires_at) || null };
}

export async function fetchNfts(net, key, addr, maxPages = 3) {
  const headers = { 'X-API-KEY': key };
  const items = [];
  let next = '';
  let more = false;
  for (let i = 0; i < maxPages; i++) {
    const d = await net.json(`${OS}/chain/ethereum/account/${addr}/nfts?limit=200${next ? '&next=' + encodeURIComponent(next) : ''}`, { headers, tag: addr });
    for (const n of d.nfts || []) {
      if (n.is_disabled) continue;
      items.push({ addr, id: String(n.identifier), name: n.name || `#${n.identifier}`, collection: n.collection || n.contract, contract: n.contract, standard: n.token_standard });
    }
    next = d.next;
    if (!next) break;
    more = i === maxPages - 1;
  }
  return { items, more };
}

// Floor price per collection. Returns Map slug -> { floor, symbol } (floor null when OpenSea has none).
export async function floors(net, key, slugs) {
  const headers = { 'X-API-KEY': key };
  const out = new Map();
  for (const slug of slugs) {
    try {
      const d = await net.json(`${OS}/collections/${encodeURIComponent(slug)}/stats`, { headers });
      const t = d.total || {};
      out.set(slug, { floor: t.floor_price > 0 ? Number(t.floor_price) : null, symbol: t.floor_price_symbol || 'ETH' });
    } catch { out.set(slug, { floor: null, symbol: null }); }
  }
  return out;
}

const USD_LIKE = new Set(['USDC', 'USDT', 'DAI']);
// Groups items by collection and values them at floor. ethUsd: current ETH price.
export function summarize(items, floorMap, ethUsd) {
  const groups = new Map();
  for (const n of items) {
    if (!groups.has(n.collection)) groups.set(n.collection, { slug: n.collection, items: [], floor: null, symbol: null, floorUsd: null, value: null });
    groups.get(n.collection).items.push(n);
  }
  for (const g of groups.values()) {
    const f = floorMap.get(g.slug);
    if (!f || f.floor == null) continue;
    g.floor = f.floor;
    g.symbol = f.symbol;
    const sym = String(f.symbol || '').toUpperCase();
    g.floorUsd = sym === 'ETH' || sym === 'WETH' ? (ethUsd == null ? null : f.floor * ethUsd) : USD_LIKE.has(sym) ? f.floor : null;
    g.value = g.floorUsd == null ? null : g.floorUsd * g.items.length;
  }
  const list = [...groups.values()].sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.items.length - a.items.length);
  return { groups: list, count: items.length, value: list.reduce((a, g) => a + (g.value ?? 0), 0) };
}
