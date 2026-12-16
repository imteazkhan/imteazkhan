// Local preview: serves README.md's cards in light and dark side by side at GitHub's README width.
// Usage: node profile/preview.mjs [port]   then open http://localhost:4173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = +(process.argv[2] ?? 4173);

// Turn each <picture> into a plain <img> of the requested mode.
const forMode = (html, mode) =>
  html.replace(/<picture><source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"><img src="([^"]+)"([^>]*)><\/picture>/g,
    (_, dark, light, rest) => `<img src="/${mode === 'dark' ? dark : light}"${rest}>`);

async function page() {
  const readme = (await readFile(join(root, 'README.md'), 'utf8')).replace(/<!--[\s\S]*?-->/g, '');
  const col = (mode, bg, fg) => `
    <section style="background:${bg};color:${fg}">
      <h2>${mode}</h2>
      <article>${forMode(readme, mode).replace(/\n\n/g, '<br>')}</article>
    </section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Profile preview</title>
<style>
  body{margin:0;font:14px -apple-system,Segoe UI,sans-serif;background:#888;display:flex;flex-wrap:wrap;gap:24px;padding:24px;justify-content:center}
  section{padding:16px 24px 32px;border-radius:8px}
  h2{margin:0 0 12px;font-size:13px;text-transform:uppercase;letter-spacing:.1em;opacity:.6}
  article{width:830px}  /* GitHub profile README content width on desktop */
  article div{text-align:center}
  img{vertical-align:top}
  a{text-decoration:none}
  p.note{width:100%;text-align:center;color:#fff;margin:0}
</style></head><body>
<p class="note">GitHub README width (830px). Left: light mode, right: dark mode. Cards loop every 12-14s. Reload to restart.</p>
${col('light', '#ffffff', '#1f2328')}${col('dark', '#0d1117', '#e6edf3')}
</body></html>`;
}

const types = { '.svg': 'image/svg+xml', '.html': 'text/html', '.png': 'image/png' };
createServer(async (req, res) => {
  try {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(await page());
    }
    const file = normalize(join(root, url));
    if (!file.startsWith(join(root, 'profile', 'cards'))) throw new Error('outside cards');
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`preview: http://localhost:${port}`));
