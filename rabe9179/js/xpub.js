// Bitcoin extended public keys (xpub, ypub, zpub): addresses are derived here, in the browser
// (BIP32 public derivation on secp256k1), then each one is looked up like a plain address.
// The extended key itself is never sent anywhere.

// ---------- secp256k1 ----------
const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const md = (a, m = P) => ((a % m) + m) % m;
const pw = (b, e, m = P) => { let r = 1n; b = md(b, m); while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const inv = (a) => pw(a, P - 2n);
function add(p, q) {
  if (!p) return q;
  if (!q) return p;
  if (p[0] === q[0]) {
    if (md(p[1] + q[1]) === 0n) return null;
    const l = md(3n * p[0] * p[0] * inv(2n * p[1]));
    const x = md(l * l - 2n * p[0]);
    return [x, md(l * (p[0] - x) - p[1])];
  }
  const l = md((q[1] - p[1]) * inv(q[0] - p[0]));
  const x = md(l * l - p[0] - q[0]);
  return [x, md(l * (p[0] - x) - p[1])];
}
function mul(k, p = G) { let r = null; let a = p; while (k > 0n) { if (k & 1n) r = add(r, a); a = add(a, a); k >>= 1n; } return r; }
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const big = (b) => BigInt('0x' + (hex(b) || '0'));
const bytes32 = (n) => Uint8Array.from(n.toString(16).padStart(64, '0').match(/.{2}/g).map((h) => parseInt(h, 16)));
function decompress(c) {
  const x = big(c.slice(1));
  let y = pw(md(x * x * x + 7n), (P + 1n) / 4n);
  if ((y & 1n) !== BigInt(c[0] & 1)) y = P - y;
  return [x, y];
}
const compress = (p) => Uint8Array.from([p[1] & 1n ? 3 : 2, ...bytes32(p[0])]);

// ---------- hashes ----------
const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
async function hmac512(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
// RIPEMD-160 (not offered by WebCrypto), straight from the specification.
export function ripemd160(msg) {
  const rl = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8, 3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12, 1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2, 4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13];
  const rr = [5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12, 6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2, 15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13, 8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14, 12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11];
  const sl = [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8, 7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12, 11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5, 11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12, 9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6];
  const sr = [8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6, 9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11, 9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5, 15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8, 8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11];
  const kl = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
  const kr = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0];
  const f = (j, x, y, z) => (j < 16 ? x ^ y ^ z : j < 32 ? (x & y) | (~x & z) : j < 48 ? (x | ~y) ^ z : j < 64 ? (x & z) | (y & ~z) : x ^ (y | ~z));
  const rol = (x, n) => (x << n) | (x >>> (32 - n));
  const len = msg.length;
  const padded = new Uint8Array(((len + 72) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const bits = len * 8;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bits >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(bits / 2 ** 32), true);
  let h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  for (let o = 0; o < padded.length; o += 64) {
    const x = Array.from({ length: 16 }, (_, i) => dv.getUint32(o + i * 4, true));
    let [al, bl, cl, dl, el] = h;
    let [ar, br, cr, dr, er] = h;
    for (let j = 0; j < 80; j++) {
      let t = (rol((al + f(j, bl, cl, dl) + x[rl[j]] + kl[j >> 4]) | 0, sl[j]) + el) | 0;
      al = el; el = dl; dl = rol(cl, 10); cl = bl; bl = t;
      t = (rol((ar + f(79 - j, br, cr, dr) + x[rr[j]] + kr[j >> 4]) | 0, sr[j]) + er) | 0;
      ar = er; er = dr; dr = rol(cr, 10); cr = br; br = t;
    }
    const t = (h[1] + cl + dr) | 0;
    h[1] = (h[2] + dl + er) | 0; h[2] = (h[3] + el + ar) | 0; h[3] = (h[4] + al + br) | 0; h[4] = (h[0] + bl + cr) | 0; h[0] = t;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  h.forEach((v, i) => ov.setUint32(i * 4, v >>> 0, true));
  return out;
}
const hash160 = async (b) => ripemd160(await sha256(b));

// ---------- encodings ----------
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58dec(s) {
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) throw new Error('not base58'); n = n * 58n + BigInt(i); }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
function b58enc(b) {
  let n = big(b);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x) break; s = '1' + s; }
  return s;
}
async function b58check(payload) {
  const c = await sha256(await sha256(payload));
  return b58enc(Uint8Array.from([...payload, ...c.slice(0, 4)]));
}
const BECH = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function polymod(v) {
  const g = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let c = 1;
  for (const x of v) { const b = c >> 25; c = ((c & 0x1ffffff) << 5) ^ x; for (let i = 0; i < 5; i++) if ((b >> i) & 1) c ^= g[i]; }
  return c;
}
function segwit(hrp, prog) {
  const data = [0];
  let acc = 0;
  let bits = 0;
  for (const b of prog) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); } }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const pre = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = polymod([...pre, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (pm >> (5 * (5 - i))) & 31);
  return hrp + '1' + [...data, ...check].map((d) => BECH[d]).join('');
}

// ---------- extended keys ----------
const KINDS = { '0488b21e': 'p2pkh', '049d7cb2': 'p2sh-p2wpkh', '04b24746': 'p2wpkh' }; // xpub, ypub, zpub
export const isXpub = (s) => /^[xyz]pub[1-9A-HJ-NP-Za-km-z]{100,112}$/.test(s);

export async function parse(s) {
  const raw = b58dec(s);
  if (raw.length !== 82) throw new Error('not an extended public key');
  const body = raw.slice(0, 78);
  const c = await sha256(await sha256(body));
  if (hex(c.slice(0, 4)) !== hex(raw.slice(78))) throw new Error('extended key checksum does not match');
  const kind = KINDS[hex(body.slice(0, 4))];
  if (!kind) throw new Error('only mainnet xpub, ypub and zpub are supported');
  return { kind, chain: body.slice(13, 45), key: body.slice(45, 78) };
}

async function child(node, i) {
  const data = new Uint8Array(37);
  data.set(node.key);
  new DataView(data.buffer).setUint32(33, i);
  const I = await hmac512(node.chain, data);
  const il = big(I.slice(0, 32));
  if (il >= N) throw new Error('invalid child');
  const pt = add(mul(il), decompress(node.key));
  return { kind: node.kind, chain: I.slice(32), key: compress(pt) };
}

async function address(kind, pub) {
  const h = await hash160(pub);
  if (kind === 'p2wpkh') return segwit('bc', h);
  if (kind === 'p2sh-p2wpkh') return b58check(Uint8Array.from([0x05, ...(await hash160(Uint8Array.from([0x00, 0x14, ...h])))]));
  return b58check(Uint8Array.from([0x00, ...h]));
}

// The i-th address of branch b (0 = receive, 1 = change).
export async function derive(node, b, i) {
  const br = await child(node, b);
  return address(node.kind, (await child(br, i)).key);
}

// Walks both branches until `gap` unused addresses in a row. used(addr) -> Promise<boolean>.
export async function scan(xpub, used, gap = 20, max = 500) {
  const node = await parse(xpub);
  const found = [];
  for (const b of [0, 1]) {
    const br = await child(node, b);
    let miss = 0;
    for (let i = 0; i < max && miss < gap; i++) {
      const a = await address(node.kind, (await child(br, i)).key);
      if (await used(a)) { found.push(a); miss = 0; } else miss++;
    }
  }
  return { kind: node.kind, addresses: found };
}
