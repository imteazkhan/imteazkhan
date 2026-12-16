// Validates every card in profile/cards/ and the README that references them.
// - well-formed XML (strict tag balance + librsvg parse via sharp)
// - GitHub image rules: no scripts, no event handlers, no external references
// - every README image exists and has alt text
// Optional: pass a folder to also write PNG snapshots of the resting (finished) state.
import { readFile, readdir, mkdir, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const cards = join(here, 'cards');
const pngDir = process.argv[2];
if (pngDir) await mkdir(pngDir, { recursive: true });
const problems = [];

function tagBalance(src, file) {
  const stack = [];
  const body = src.replace(/<style>[\s\S]*?<\/style>/, '<style/>');
  for (const m of body.matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g)) {
    const [, close, name, , self] = m;
    if (self) continue;
    if (!close) stack.push(name);
    else if (stack.pop() !== name) return problems.push(`${file}: mismatched </${name}>`);
  }
  if (stack.length) problems.push(`${file}: unclosed <${stack.at(-1)}>`);
}

const files = (await readdir(cards)).filter((f) => f.endsWith('.svg')).sort();
for (const f of files) {
  const src = await readFile(join(cards, f), 'utf8');
  if (!src.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')) problems.push(`${f}: missing svg root/namespace`);
  if (/<script/i.test(src)) problems.push(`${f}: contains <script>`);
  if (/\son[a-z]+=/i.test(src)) problems.push(`${f}: contains an event handler`);
  if (/(href|src)="(?!#|data:)/.test(src) || /url\((?!#|data:)/.test(src)) problems.push(`${f}: references an outside file`);
  if (/:hover/.test(src)) problems.push(`${f}: uses :hover`);
  if (!/prefers-reduced-motion/.test(src)) problems.push(`${f}: no reduced-motion rule`);
  tagBalance(src, f);
  try {
    const img = sharp(Buffer.from(src), { density: 72 });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) problems.push(`${f}: no size`);
    if (pngDir) await img.png().toFile(join(pngDir, f.replace(/\.svg$/, '.png')));
  } catch (e) {
    problems.push(`${f}: ${e.message}`);
  }
}

const readme = await readFile(join(here, '..', 'README.md'), 'utf8');
for (const m of readme.matchAll(/<(?:img src|source [^>]*srcset)="([^"]+)"/g))
  await access(join(here, '..', m[1])).catch(() => problems.push(`README.md: missing ${m[1]}`));
for (const m of readme.matchAll(/<img [^>]*>/g)) if (!/alt="[^"]+"/.test(m[0])) problems.push(`README.md: image without alt: ${m[0]}`);

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`check: ${files.length} SVGs valid, README.md images and alt text OK`);
