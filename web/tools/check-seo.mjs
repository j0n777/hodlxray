// Checks the pages crawlers and agents read: each page in sitemap.xml exists, has one title, a
// description, a canonical equal to its own URL, no noindex and JSON-LD that parses; robots.txt
// points at the sitemap. Usage (from the repository root): node web/tools/check-seo.mjs
import fs from 'node:fs';

const site = 'https://hodlxray.com/';
const fail = [];
const sitemap = fs.readFileSync('web/sitemap.xml', 'utf8');
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
for (const url of urls) {
  const file = 'web/' + (url.slice(site.length) || 'index.html');
  if (!fs.existsSync(file)) { fail.push(`${url}: ${file} missing`); continue; }
  const html = fs.readFileSync(file, 'utf8');
  const count = (re) => (html.match(re) || []).length;
  if (count(/<title>[^<]{10,60}<\/title>/g) !== 1) fail.push(`${file}: needs one <title> of 10-60 characters`);
  if (count(/<meta name="description" content="[^"]{50,160}">/g) !== 1) fail.push(`${file}: needs one description of 50-160 characters`);
  const canon = [...html.matchAll(/<link rel="canonical" href="([^"]+)">/g)].map((m) => m[1]);
  if (canon.length !== 1 || canon[0] !== url) fail.push(`${file}: canonical ${canon.join(', ') || 'missing'}, expected ${url}`);
  if (count(/<h1[ >]/g) !== 1) fail.push(`${file}: needs one <h1>`);
  if (/noindex/i.test(html)) fail.push(`${file}: noindex`);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  if (!ld.length) fail.push(`${file}: no JSON-LD`);
  for (const [, json] of ld) { try { JSON.parse(json); } catch (e) { fail.push(`${file}: JSON-LD ${e.message}`); } }
}
for (const page of fs.readdirSync('web').filter((f) => f.endsWith('.html'))) {
  if (!urls.includes(site + (page === 'index.html' ? '' : page))) fail.push(`web/${page}: not in sitemap.xml`);
}
if (!fs.readFileSync('web/robots.txt', 'utf8').includes(`Sitemap: ${site}sitemap.xml`)) fail.push('robots.txt: no Sitemap line');
if (fail.length) { console.error(fail.join('\n')); process.exit(1); }
console.log(`seo ok: ${urls.length} pages`);
