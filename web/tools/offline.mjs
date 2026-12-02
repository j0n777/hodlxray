// Builds the downloadable single-file version: every script, style and image inside one HTML file
// that opens from the disk. Its security policy lets it reach any https host and a node on this
// machine (localhost), so it can point at your own Bitcoin or Ethereum node.
// No bundler: the page's modules all use plain `import {…} from './x.js'` and `export` forms, so each
// module is wrapped in a function and its exports passed along by name.
// Usage (from the repository root): node web/tools/offline.mjs <output.html>
import { createHash } from 'node:crypto';
import fs from 'node:fs';

const out = process.argv[2];
if (!out) { console.error('give the output file'); process.exit(2); }
const dir = 'web/js/';
const mods = new Map();
function load(name) {
  if (mods.has(name)) return;
  mods.set(name, null);
  let src = fs.readFileSync(dir + name, 'utf8');
  const deps = [];
  src = src.replace(/^import \* as (\w+) from '\.\/([\w.-]+)';$/gm, (_, v, f) => { deps.push(f); return `const ${v} = __m[${JSON.stringify(f)}];`; });
  src = src.replace(/^import \{([^}]+)\} from '\.\/([\w.-]+)';$/gm, (_, list, f) => { deps.push(f); return `const {${list.replace(/(\w+) as (\w+)/g, '$1: $2')}} = __m[${JSON.stringify(f)}];`; });
  if (/^import /m.test(src)) throw new Error(`${name}: unsupported import`);
  const names = [];
  src = src.replace(/^export (async function|function|class|const|let) (\w+)/gm, (_, kw, n) => { names.push(n); return `${kw} ${n}`; });
  if (/^export /m.test(src)) throw new Error(`${name}: unsupported export`);
  for (const d of deps) load(d);
  mods.delete(name);
  mods.set(name, `__m[${JSON.stringify(name)}] = (() => {\n${src}\nreturn { ${names.join(', ')} };\n})();`);
}
load('app.js');
const js = `(() => {\nconst __m = {};\n${[...mods.values()].join('\n')}\n})();`;
const css = fs.readFileSync('web/style.css', 'utf8');
const data = (f, type) => `data:${type};base64,${fs.readFileSync(f).toString('base64')}`;
const hash = createHash('sha256').update(js).digest('base64');
let html = fs.readFileSync('web/index.html', 'utf8');
const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; form-action 'none'`;
html = html.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, `<meta http-equiv="Content-Security-Policy" content="${csp}">`);
html = html.replace('<link rel="stylesheet" href="style.css">', () => `<style>${css}</style>`);
html = html.replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="${data('web/img/favicon.svg', 'image/svg+xml')}">`);
html = html.replace(/<link rel="apple-touch-icon"[^>]*>\n?/, '');
html = html.replace('src="img/logo-dark.svg"', `src="${data('web/img/logo-dark.svg', 'image/svg+xml')}"`);
html = html.replace('src="img/logo-light.svg"', `src="${data('web/img/logo-light.svg', 'image/svg+xml')}"`);
html = html.replace(/<a [^>]*data-offline>[^<]*<\/a>/, '<span>offline copy</span>');
html = html.replace('href="setup.html" data-offline-abs', 'href="https://hodlxray.com/setup.html" rel="noopener noreferrer" target="_blank"');
html = html.replace('<script type="module" src="js/app.js"></script>', () => `<script>${js}</script>`);
for (const must of [`sha256-${hash}`, '<style>', '<script>(() => {']) if (!html.includes(must)) throw new Error(`offline build: ${must} missing`);
if (/(src|href)="(js|img)\//.test(html)) throw new Error('offline build: a file reference was left behind');
fs.writeFileSync(out, html);
console.log(`offline -> ${out} (${Math.round(html.length / 1024)} KB, ${mods.size} modules)`);
