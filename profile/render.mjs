// Draws every profile card (light + dark) into profile/cards/ and writes README.md.
// Data: profile/config.json (hand-edited) + profile/data/github.json (from fetch.mjs, optional).
import { readFile, writeFile, mkdir, readdir, unlink, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const require = createRequire(import.meta.url);
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const CARDS = join(here, 'cards');

// ---------------------------------------------------------------- data

const exists = (p) => access(p).then(() => true, () => false);
const dataPath = join(here, 'data', 'github.json');
const gh = (await exists(dataPath)) ? JSON.parse(await readFile(dataPath, 'utf8')) : null;
const SAMPLE = !gh;
if (SAMPLE) console.log('render: no profile/data/github.json, using sample data (cards are labelled).');

function rng(seedText) {
  let a = parseInt(createHash('sha1').update(seedText).digest('hex').slice(0, 8), 16);
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (d) => d.toISOString().slice(0, 10);
function sampleData() {
  const r = rng('sample:' + config.username);
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const start = new Date(today); start.setUTCDate(start.getUTCDate() - 364 - start.getUTCDay());
  const weeks = []; const allDays = [];
  for (let d = new Date(start); d <= today; d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay();
    if (wd === 0 || !weeks.length) weeks.push([]);
    const busy = wd > 0 && wd < 6 ? 0.72 : 0.35;
    const count = r() < busy ? 1 + Math.floor(r() * r() * 14) : 0;
    const day = { date: iso(d), count, weekday: wd };
    weeks.at(-1).push(day); allDays.push({ date: day.date, count });
  }
  return {
    stats: { commits: 1240, pullRequests: 86, issues: 23, stars: 41, repos: 32 },
    calendar: { totalContributions: allDays.reduce((s, d) => s + d.count, 0), weeks },
    allDays,
    languages: {
      PHP: { size: 420 }, JavaScript: { size: 250 }, Vue: { size: 120 },
      Blade: { size: 100 }, CSS: { size: 70 }, HTML: { size: 40 },
    },
    repos: [],
  };
}
const data = gh ?? sampleData();

// ---------------------------------------------------------------- colours

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
const mix = (a, b, t) => toHex(hex(a).map((v, i) => v + (hex(b)[i] - v) * t));
function ramp(stops, n) {
  return Array.from({ length: n }, (_, i) => {
    const p = (i / (n - 1)) * (stops.length - 1);
    const k = Math.min(Math.floor(p), stops.length - 2);
    return mix(stops[k], stops[k + 1], p - k);
  });
}
function theme(mode) {
  const c = config.colors[mode];
  const L = c.levels;
  return {
    mode, ...c, L,
    hi: mode === 'light' ? L[3] : L[4], // accent text
    strong: L[4], // fullest square
    face: mode === 'light'
      ? ramp([L[1], L[2], L[3], L[4], mix(L[4], c.text, 0.55)], 7).reverse() // index 0 = darkest photo tone
      : ramp([L[1], L[2], L[3], L[4], mix(L[4], '#FFFFFF', 0.45)], 7), // index 0 = darkest photo tone
    langs: ramp([L[4], L[3], L[2], L[1]], 6),
  };
}

// ---------------------------------------------------------------- svg helpers

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n2 = (v) => +(+v).toFixed(2);
const fmt = (n) => n.toLocaleString('en-US');
const CW = 0.6; // JetBrains Mono advance width per em
const round05 = (t) => Math.round(t * 20) / 20;

// One animation registry per card. Every keyframe is written in absolute card time, so all
// squares share a single clock: build -> hold -> clear -> build again, every T seconds.
function makeAnim(T) {
  const rules = new Map();
  const outBase = T - 1.7;
  const A = {
    T,
    frames(frames, extra = '') {
      const key = JSON.stringify(frames) + extra;
      if (!rules.has(key)) {
        const name = 'a' + rules.size.toString(36);
        const pts = [[0, frames[0][1]], ...frames, [T, frames.at(-1)[1]]];
        let last = -1, kf = '';
        for (const [t, css] of pts) {
          let p = Math.min(100, Math.max(0, (t / T) * 100));
          if (p <= last) p = last + 0.01;
          if (p > 100) continue;
          kf += `${n2(p)}%{${css}}`;
          last = p;
        }
        rules.set(key, {
          name,
          css: `@keyframes ${name}{${kf}}.${name}{animation:${name} ${T}s linear infinite both;transform-box:fill-box;transform-origin:50% 50%${extra}}`,
        });
      }
      return rules.get(key).name;
    },
    // hidden -> (overshoot) -> shown at time s, hold, then clear with a short ripple.
    show(s, hidden, shown, { over, dur = 0.45, out } = {}) {
      s = round05(s);
      const o = round05(out ?? outBase + Math.min(s, 5) * 0.1);
      const f = [[s, hidden]];
      if (over) f.push([s + dur * 0.6, over]);
      f.push([s + dur, shown], [o, shown], [o + 0.35, hidden]);
      return A.frames(f);
    },
    pop: (s, o) => A.show(s, 'opacity:0;transform:scale(.2)', 'opacity:1;transform:scale(1)', { over: 'opacity:1;transform:scale(1.18)', ...o }),
    fade: (s, o) => A.show(s, 'opacity:0;transform:translateY(6px)', 'opacity:1;transform:translateY(0)', o),
    flip: (s, o) => A.show(s, 'opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1)', { over: 'opacity:1;transform:scaleX(1.08)', dur: 0.55, ...o }),
    drop: (s, h, o) => A.show(s, `opacity:0;transform:translateY(${-h}px)`, 'opacity:1;transform:translateY(0)', { over: 'opacity:1;transform:translateY(3px)', dur: 0.4, ...o }),
    css: () => [...rules.values()].map((r) => r.css).join(''),
  };
  return A;
}

// Fonts: JetBrains Mono, subset to the exact characters each card uses, inlined as base64 WOFF2.
const fontDir = dirname(require.resolve('@fontsource/jetbrains-mono/package.json')) + '/files';
const fontSrc = {
  400: await readFile(join(fontDir, 'jetbrains-mono-latin-400-normal.woff2')),
  700: await readFile(join(fontDir, 'jetbrains-mono-latin-700-normal.woff2')),
};
const decode = (s) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
async function fontCss(body) {
  const chars = new Set(' ');
  for (const m of body.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)) for (const ch of decode(m[1])) chars.add(ch);
  const text = [...chars].sort().join('');
  const weights = body.includes('font-weight="700"') ? [400, 700] : [400];
  let css = '';
  for (const w of weights) {
    const buf = await subsetFont(fontSrc[w], text, { targetFormat: 'woff2' });
    css += `@font-face{font-family:'JBM';font-weight:${w};src:url(data:font/woff2;base64,${buf.toString('base64')}) format('woff2')}`;
  }
  return css;
}

function txt(x, y, s, { size = 16, fill, weight, anchor, cls, extra = '' } = {}) {
  return `<text x="${n2(x)}" y="${n2(y)}" font-size="${size}"${fill ? ` fill="${fill}"` : ''}${weight ? ` font-weight="${weight}"` : ''}${anchor ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}${extra}>${esc(s)}</text>`;
}
const rect = (x, y, w, h, fill, { rx = 3, cls, extra = '' } = {}) =>
  `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" rx="${rx}" fill="${fill}"${cls ? ` class="${cls}"` : ''}${extra}/>`;

// Common chrome: background, border, a "~/path" tab label, three window squares, optional sample chip.
function chrome(t, w, h, label, { sample = false } = {}) {
  let s = `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" fill="${t.card}" stroke="${t.border}"/>`;
  if (label) s += txt(32, 38, label, { size: 14, fill: t.muted });
  const sx = w - 32 - 3 * 16;
  [t.L[2], t.L[3], t.L[4]].forEach((c, i) => (s += rect(sx + i * 16 + 4, 26, 11, 11, c, { rx: 2.5 })));
  if (sample) {
    const label = 'Sample data', cw = label.length * 12 * CW + 18;
    const x = sx - cw - 14;
    s += `<rect x="${n2(x)}" y="22" width="${n2(cw)}" height="20" rx="4" fill="none" stroke="${t.border}"/>`;
    s += txt(x + cw / 2, 36, label, { size: 12, fill: t.muted, anchor: 'middle' });
  }
  return s;
}

async function svg(t, w, h, title, body, A) {
  const css =
    (await fontCss(body)) +
    `text{font-family:'JBM',ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}` +
    A.css() +
    `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="title"><title id="title">${esc(title)}</title><style>${css}</style>${body}</svg>`;
}

// ---------------------------------------------------------------- icons

const siBySlug = new Map(Object.values(simpleIcons).filter((i) => i && i.slug).map((i) => [i.slug, i]));
const LINE = {
  code: '<path d="M8 6 2 12l6 6M16 6l6 6-6 6"/>',
  api: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v5a2 2 0 0 0 2 2 2 2 0 0 0-2 2v5a2 2 0 0 1-2 2h-1"/>',
  card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 6 10 7 10-7"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
  linkedin: '<rect x="2" y="2" width="20" height="20" rx="3"/><path d="M7 10v7M7 7v.01M11 17v-7M11 13a3 3 0 0 1 6 0v4"/>',
};
// Returns markup for a 24x24 icon scaled to `size` at (x, y), in colour `fill`.
function icon(name, x, y, size, fill) {
  const k = size / 24;
  const si = !name.startsWith('line:') && siBySlug.get(name);
  if (si) return `<g transform="translate(${n2(x)} ${n2(y)}) scale(${n2(k)})"><path d="${si.path}" fill="${fill}"/></g>`;
  const line = LINE[name.replace(/^line:/, '')] ?? LINE.code;
  return `<g transform="translate(${n2(x)} ${n2(y)}) scale(${n2(k)})" fill="none" stroke="${fill}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${line}</g>`;
}

// ---------------------------------------------------------------- 5x7 pixel font

const GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '#.#.#', '.#.#.'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.....', '..#..'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};
function pixelWord(word) {
  const cells = [];
  [...word.toUpperCase()].forEach((ch, i) => {
    const g = GLYPHS[ch] ?? GLYPHS[' '];
    g.forEach((row, y) => [...row].forEach((p, x) => p === '#' && cells.push([i * 6 + x, y])));
  });
  return { cells, cols: word.length * 6 - 1 };
}

// ---------------------------------------------------------------- photo -> 40x40 squares

async function facePixels() {
  const p = config.photo;
  const file = p && join(here, p.file);
  if (!file || !(await exists(file))) return null;
  const N = 40, S = 4 * N;
  const { data: px } = await sharp(file)
    .rotate()
    .extract({ left: p.crop.left, top: p.crop.top, width: p.crop.size, height: p.crop.size })
    .resize(S, S)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const inEllipse = (e, u, v) => ((u - e.cx) / e.rx) ** 2 + ((v - e.cy) / e.ry) ** 2 <= 1;
  const cells = [];
  for (let cy = 0; cy < N; cy++)
    for (let cx = 0; cx < N; cx++) {
      let fg = 0, sum = 0;
      for (let y = cy * 4; y < cy * 4 + 4; y++)
        for (let x = cx * 4; x < cx * 4 + 4; x++) {
          const u = (x + 0.5) / S, v = (y + 0.5) / S;
          if (!inEllipse(p.head, u, v) && !inEllipse(p.shoulders, u, v)) continue;
          const i = (y * S + x) * 3, R = px[i], G = px[i + 1], B = px[i + 2];
          const lum = 0.2126 * R + 0.7152 * G + 0.0722 * B;
          // plain light wall: bright, grey, not violet-tinted like the shirt
          if (lum > 150 && Math.max(R, G, B) - Math.min(R, G, B) < 30 && B <= G + 4) continue;
          fg++; sum += lum;
        }
      cells.push(fg >= 8 ? sum / fg : null);
    }
  // histogram equalisation: each of the 7 tones covers an equal share of the face
  const vals = cells.filter((v) => v !== null).sort((a, b) => a - b);
  const cut = [1, 2, 3, 4, 5, 6].map((k) => vals[Math.floor((vals.length * k) / 7)]);
  // 0 = darkest tone .. 6 = brightest tone; null = background (empty square)
  return cells.map((v) => (v === null ? null : cut.filter((c) => v > c).length));
}
const face = await facePixels();

// ---------------------------------------------------------------- calendar maths

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pretty = (d, year = true) => {
  const [y, m, dd] = d.split('-').map(Number);
  return `${MONTHS[m - 1]} ${dd}${year ? `, ${y}` : ''}`;
};
const range = (a, b) => (a === b ? pretty(a) : a.slice(0, 4) === b.slice(0, 4) ? `${pretty(a, false)} - ${pretty(b)}` : `${pretty(a)} - ${pretty(b)}`);

function streaks(days) {
  let longest = { len: 0 }, run = null;
  for (const d of days) {
    if (d.count > 0) {
      run = run ? { ...run, len: run.len + 1, end: d.date } : { len: 1, start: d.date, end: d.date };
      if (run.len > longest.len) longest = run;
    } else run = null;
  }
  // current: count back from the last day; an empty "today" doesn't break the streak yet
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--;
  let current = { len: 0 };
  for (; i >= 0 && days[i].count > 0; i--)
    current = { len: current.len + 1, start: days[i].date, end: current.end ?? days[i].date };
  return { longest, current };
}

function levelOf(counts) {
  const nz = counts.filter((c) => c > 0).sort((a, b) => a - b);
  const q = (f) => nz[Math.floor((nz.length - 1) * f)] ?? 1;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  return (c) => (c <= 0 ? 0 : c <= q1 ? 1 : c <= q2 ? 2 : c <= q3 ? 3 : 4);
}

// ---------------------------------------------------------------- cards

async function cardHeader(t) {
  const W = 1280, H = 420, A = makeAnim(14);
  let b = chrome(t, W, H, '');

  // left: photo as squares
  const N = 40, P = 8.5, CS = 7, fx = 40, fy = 40;
  if (face) {
    face.forEach((v, i) => {
      const x = i % N, y = Math.floor(i / N);
      const fill = v === null ? t.L[0] : t.face[v];
      b += rect(fx + x * P, fy + y * P, CS, CS, fill, { rx: 1.6, cls: A.pop(0.15 + (x + y) * 0.035) });
    });
  }

  // right: random contribution graph with the name in it
  const word = pixelWord(config.name.slice(0, 8));
  const gx = 440, gw = 800, cols = Math.max(word.cols + 6, 42), rows = 9;
  const pitch = Math.floor((gw / cols) * 10) / 10, cs = pitch * 0.8, gy = 70;
  const off = Math.floor((cols - word.cols) / 2);
  const lit = new Set(word.cells.map(([x, y]) => `${x + off},${y + 1}`));
  const r = rng('graph:' + config.username);
  const levels = [0, 0, 0, 0, 0, 1, 1, 1, 1, 2];
  let sweepClip = '';
  b += txt(gx, 50, '$ whoami', { size: 15, fill: t.muted });
  for (let x = 0; x < cols; x++)
    for (let y = 0; y < rows; y++) {
      const lv = levels[Math.floor(r() * levels.length)];
      const X = gx + x * pitch, Y = gy + y * pitch;
      const s1 = 0.2 + x * 0.035 + y * 0.03;
      if (lit.has(`${x},${y}`)) {
        const nx = x - off;
        const s2 = round05(2.0 + nx * 0.045);
        const start = t.L[lv];
        const cls = A.frames([
          [round05(s1), `opacity:0;transform:scale(.2);fill:${start}`],
          [round05(s1) + 0.3, `opacity:1;transform:scale(1);fill:${start}`],
          [s2, `opacity:1;transform:scale(1);fill:${start}`],
          [s2 + 0.2, `opacity:1;transform:scale(1.22);fill:${t.strong}`],
          [s2 + 0.4, `opacity:1;transform:scale(1);fill:${t.strong}`],
          [A.T - 1.7 + 0.5, `opacity:1;transform:scale(1);fill:${t.strong}`],
          [A.T - 1.7 + 0.85, `opacity:0;transform:scale(.2);fill:${start}`],
        ]);
        b += rect(X, Y, cs, cs, t.strong, { rx: 3, cls });
        sweepClip += `<rect x="${n2(X)}" y="${n2(Y)}" width="${n2(cs)}" height="${n2(cs)}" rx="3"/>`;
      } else {
        b += rect(X, Y, cs, cs, t.L[lv], { rx: 3, cls: A.pop(s1) });
      }
    }
  // soft light sweeping across the lit name
  const sw = 160, ex = gw + sw;
  b += `<defs><clipPath id="nameclip">${sweepClip}</clipPath><linearGradient id="sweep" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>`;
  const sweep = A.frames([
    [0, 'opacity:0;transform:translateX(0)'],
    [3.6, 'opacity:0;transform:translateX(0)'],
    [3.7, 'opacity:1;transform:translateX(0)'],
    [5.1, `opacity:1;transform:translateX(${ex}px)`],
    [5.2, `opacity:0;transform:translateX(${ex}px)`],
  ]);
  b += `<g clip-path="url(#nameclip)"><rect x="${gx - sw}" y="${gy}" width="${sw}" height="${rows * pitch}" fill="url(#sweep)" opacity="0" class="${sweep}"/></g>`;

  // role, location, handle
  const ty = gy + rows * pitch + 52;
  b += txt(gx, ty, config.role, { size: 24, fill: t.text, weight: 700, cls: A.fade(3.0) });
  b += rect(gx, ty + 25, 12, 12, t.hi, { rx: 2.5, cls: A.pop(3.2) });
  b += txt(gx + 22, ty + 36, config.location, { size: 18, fill: t.muted, cls: A.fade(3.25) });
  b += txt(gx, ty + 72, `@${config.username}`, { size: 16, fill: t.hi, cls: A.fade(3.4) });

  const title = `${config.name}: ${config.role}, ${config.location}`;
  return svg(t, W, H, title, b, A);
}

async function cardAbout(t) {
  const items = config.about;
  const W = 1280, rowH = 54, H = 110 + items.length * rowH, A = makeAnim(12);
  let b = chrome(t, W, H, '~/about');
  b += txt(32, 74, '$', { size: 18, fill: t.hi, weight: 700 }) + txt(52, 74, 'git log --graph --oneline', { size: 18, fill: t.text });
  const gx = 48, y0 = 116;
  const lineLen = (items.length - 1) * rowH;
  if (items.length > 1) {
    const draw = A.frames([
      [0, `stroke-dashoffset:${lineLen}`],
      [0.5, `stroke-dashoffset:${lineLen}`],
      [0.5 + items.length * 0.5, 'stroke-dashoffset:0'],
      [A.T - 1.5, 'stroke-dashoffset:0'],
      [A.T - 1.0, `stroke-dashoffset:${lineLen}`],
    ]);
    b += `<path d="M${gx + 8} ${y0} v${lineLen}" stroke="${t.L[2]}" stroke-width="3" stroke-dasharray="${lineLen}" fill="none" class="${draw}"/>`;
  }
  items.forEach((it, i) => {
    const y = y0 + i * rowH, s = 0.5 + i * 0.5;
    const hash = createHash('sha1').update(`${it.message}\n${it.date}`).digest('hex').slice(0, 7);
    b += rect(gx, y - 8, 16, 16, i === 0 ? t.strong : t.L[3], { rx: 3, cls: A.pop(s) });
    let x = gx + 40;
    const cls = A.fade(s + 0.1);
    let line = txt(x, y + 6, hash, { size: 18, fill: t.hi });
    x += 8 * 18 * CW + 4;
    if (i === 0) {
      line += `<text x="${n2(x)}" y="${y + 6}" font-size="18" font-weight="700" fill="${t.hi}">(<tspan fill="${t.text}">HEAD</tspan> -&gt; main)</text>`;
      x += 15 * 18 * CW;
    }
    line += txt(x, y + 6, it.message, { size: 18, fill: t.text });
    line += txt(W - 40, y + 6, it.date, { size: 16, fill: t.muted, anchor: 'end' });
    b += `<g class="${cls}">${line}</g>`;
  });
  const alt = 'About: ' + items.map((i) => `${i.message} (${i.date})`).join('; ');
  return svg(t, W, H, alt, b, A);
}

async function cardStack(t) {
  const items = config.stack.slice(0, 16);
  const per = 8, rowsN = Math.ceil(items.length / per);
  const W = 1280, pitch = (W - 64) / per, tile = pitch - 14, H = 76 + rowsN * pitch + 22, A = makeAnim(12);
  let b = chrome(t, W, H, '~/stack');
  items.forEach((it, i) => {
    const x = 32 + (i % per) * pitch + 7, y = 64 + Math.floor(i / per) * pitch + 7;
    const ico = 50;
    const inner =
      rect(x, y, tile, tile, t.L[0], { rx: 10 }) +
      icon(it.icon ?? 'line:code', x + (tile - ico) / 2, y + 26, ico, t.hi) +
      txt(x + tile / 2, y + tile - 22, it.name, { size: it.name.length > 10 ? 13 : 15, fill: t.text, anchor: 'middle' });
    b += `<g class="${A.flip(0.3 + i * 0.13)}">${inner}</g>`;
  });
  return svg(t, W, H, 'Stack: ' + items.map((i) => i.name).join(', '), b, A);
}

async function cardStats(t) {
  const W = 630, H = 340, A = makeAnim(12);
  const s = data.stats;
  const towers = [
    ['commits', s.commits], ['PRs', s.pullRequests], ['issues', s.issues], ['stars', s.stars], ['repos', s.repos],
  ];
  let b = chrome(t, W, H, '~/stats', { sample: SAMPLE });
  const maxN = Math.max(...towers.map(([, v]) => v), 1), MAXB = 12, bh = 11, gap = 3, base = 286;
  const pitch = (W - 64) / towers.length, bw = 58;
  towers.forEach(([label, v], ti) => {
    const blocks = v > 0 ? Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(maxN + 1)) * MAXB)) : 0;
    const x = 32 + ti * pitch + (pitch - bw) / 2;
    for (let j = 0; j < MAXB; j++) {
      const y = base - (j + 1) * (bh + gap);
      if (j >= blocks) break;
      const lv = j / MAXB < 0.34 ? 2 : j / MAXB < 0.67 ? 3 : 4;
      b += rect(x, y, bw, bh, t.L[lv], { rx: 2.5, cls: A.drop(0.3 + ti * 0.3 + j * 0.07, 120) });
    }
    const top = base - Math.max(blocks, 1) * (bh + gap);
    b += txt(x + bw / 2, top - 12, fmt(v), { size: 20, weight: 700, fill: t.text, anchor: 'middle', cls: A.fade(0.5 + ti * 0.3 + blocks * 0.07) });
    b += txt(x + bw / 2, base + 26, label, { size: 14, fill: t.muted, anchor: 'middle' });
  });
  const alt = `GitHub stats${SAMPLE ? ' (sample data)' : ''}: ` + towers.map(([l, v]) => `${fmt(v)} ${l}`).join(', ');
  return svg(t, W, H, alt, b, A);
}

function languageShares() {
  const entries = Object.entries(data.languages).map(([name, v]) => [name, v.size]).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  let top = entries.slice(0, 5);
  const rest = entries.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) top.push(['Other', rest]);
  // largest-remainder rounding so the squares add up to exactly 100
  const raw = top.map(([n, v]) => [n, (v / total) * 100]);
  const fl = raw.map(([n, p]) => [n, Math.floor(p), p - Math.floor(p)]);
  let left = 100 - fl.reduce((s, [, f]) => s + f, 0);
  [...fl].sort((a, b) => b[2] - a[2]).forEach((e) => left-- > 0 && e[1]++);
  return fl.map(([n, p]) => [n, p]).filter(([, p]) => p > 0);
}

async function cardLanguages(t) {
  const W = 630, H = 340, A = makeAnim(12);
  const shares = languageShares();
  let b = chrome(t, W, H, '~/languages', { sample: SAMPLE });
  const P = 24, C = 20, x0 = 36, y0 = 70;
  const colorOf = (i, name) => (name === 'Other' ? t.muted : t.langs[i]);
  let k = 0;
  shares.forEach(([name, p], li) => {
    for (let j = 0; j < p; j++, k++) {
      const x = x0 + (k % 10) * P, y = y0 + Math.floor(k / 10) * P;
      b += rect(x, y, C, C, t.L[0], { rx: 3 });
      b += rect(x, y, C, C, colorOf(li, name), { rx: 3, cls: A.pop(0.3 + k * 0.028) });
    }
  });
  const lx = 330;
  shares.forEach(([name, p], li) => {
    const y = y0 + 12 + li * 38;
    const cls = A.fade(0.4 + li * 0.25);
    b += `<g class="${cls}">${rect(lx, y - 13, 16, 16, colorOf(li, name), { rx: 3 })}${txt(lx + 28, y, name, { size: 17, fill: t.text })}${txt(W - 36, y, p + '%', { size: 17, fill: t.muted, anchor: 'end', weight: 700 })}</g>`;
  });
  const alt = `Languages${SAMPLE ? ' (sample data)' : ''}: ` + shares.map(([n, p]) => `${n} ${p}%`).join(', ');
  return svg(t, W, H, alt, b, A);
}

async function cardStreak(t) {
  const W = 1280, H = 320, A = makeAnim(13);
  const weeks = data.calendar.weeks;
  const shown = weeks.flat();
  const level = levelOf(shown.map((d) => d.count));
  const all = data.allDays?.length ? data.allDays : shown;
  const { longest, current } = streaks(all);
  let b = chrome(t, W, H, '~/contributions', { sample: SAMPLE });

  const P = 16, C = 12, x0 = 70, y0 = 96;
  // month labels
  let lastM = -1, lastX = -99;
  weeks.forEach((w, wi) => {
    const m = +w[0].date.slice(5, 7);
    if (m !== lastM && wi - lastX >= 3) {
      if (wi > 0 || w[0].date.slice(8) <= '07') b += txt(x0 + wi * P, y0 - 10, MONTHS[m - 1], { size: 12, fill: t.muted });
      lastX = wi;
    }
    lastM = m;
  });
  ['Mon', 'Wed', 'Fri'].forEach((d, i) => (b += txt(x0 - 10, y0 + (1 + i * 2) * P + 10, d, { size: 12, fill: t.muted, anchor: 'end' })));

  const pos = new Map();
  weeks.forEach((w, wi) =>
    w.forEach((d) => {
      const x = x0 + wi * P, y = y0 + d.weekday * P;
      pos.set(d.date, [x, y]);
      b += rect(x, y, C, C, t.L[level(d.count)], { rx: 2.5, cls: A.pop(0.2 + wi * 0.03 + d.weekday * 0.02) });
    }),
  );
  // light up the longest streak (or the current one if the longest is outside this year), one day at a time
  const hl = [longest, current].find((s) => s.len && pos.has(s.end));
  if (hl) {
    const days = shown.filter((d) => d.date >= hl.start && d.date <= hl.end);
    const step = Math.min(0.12, 2.6 / days.length);
    days.forEach((d, i) => {
      const [x, y] = pos.get(d.date);
      b += `<rect x="${x - 1.5}" y="${y - 1.5}" width="${C + 3}" height="${C + 3}" rx="3.5" fill="${t.strong}" stroke="${t.text}" stroke-width="1.5" class="${A.pop(2.2 + i * step, { dur: 0.3 })}"/>`;
    });
  }
  // legend
  const ly = y0 + 7 * P + 26;
  b += txt(x0, ly, 'Less', { size: 12, fill: t.muted });
  t.L.forEach((c, i) => (b += rect(x0 + 40 + i * P, ly - 11, C, C, c, { rx: 2.5 })));
  b += txt(x0 + 40 + 5 * P + 6, ly, 'More', { size: 12, fill: t.muted });
  if (hl) {
    const lx = x0 + 230;
    b += `<rect x="${lx}" y="${ly - 11}" width="${C}" height="${C}" rx="2.5" fill="${t.strong}" stroke="${t.text}" stroke-width="1.5"/>`;
    b += txt(lx + 20, ly, hl === longest ? 'longest streak' : 'current streak', { size: 12, fill: t.muted });
  }

  // numbers
  const first = shown[0].date, last = shown.at(-1).date;
  const blocks = [
    [fmt(data.calendar.totalContributions), 'contributions in the last year', range(first, last)],
    [`${current.len} day${current.len === 1 ? '' : 's'}`, 'current streak', current.len ? range(current.start, current.end) : 'no activity today'],
    [`${longest.len} day${longest.len === 1 ? '' : 's'}`, 'longest streak', longest.len ? range(longest.start, longest.end) : '-'],
  ];
  const px = 968;
  b += `<path d="M${px - 24} 70V${H - 30}" stroke="${t.border}"/>`;
  blocks.forEach(([big, label, dates], i) => {
    const y = 92 + i * 74;
    const cls = A.fade(0.6 + i * 0.3);
    b += `<g class="${cls}">${txt(px, y, big, { size: 28, weight: 700, fill: i === 0 ? t.text : t.hi })}${txt(px, y + 22, label, { size: 14, fill: t.text })}${txt(px, y + 40, dates, { size: 13, fill: t.muted })}</g>`;
  });
  const alt = `Contribution graph${SAMPLE ? ' (sample data)' : ''}: ${blocks.map(([a, l, d]) => `${l}: ${a} (${d})`).join('; ')}`;
  return svg(t, W, H, alt, b, A);
}

async function cardProjectsHeading(t) {
  const W = 1280, H = 112, A = makeAnim(12);
  let b = chrome(t, W, H, '~/projects');
  b += txt(32, 82, '$', { size: 22, fill: t.hi, weight: 700 }) + txt(56, 82, 'ls ~/projects --pinned', { size: 22, fill: t.text, weight: 700 });
  const n = 24, P = 20;
  for (let i = 0; i < n; i++) {
    const lv = [1, 2, 3, 4][Math.floor((i / n) * 4)];
    b += rect(W - 40 - (n - i) * P + 6, 64, 14, 14, t.L[lv], { rx: 3, cls: A.pop(0.2 + i * 0.05) });
  }
  return svg(t, W, H, 'Projects', b, A);
}

function wrap(text, maxChars, maxLines) {
  const words = text.split(/\s+/), lines = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].slice(0, maxChars - 3) + '...'; }
  return lines;
}

async function cardProject(t, p, i) {
  const W = 630, H = 210, A = makeAnim(12);
  const live = data.repos.find((r) => r.name.toLowerCase() === p.name.toLowerCase());
  const language = live?.language ?? p.language;
  let b = chrome(t, W, H, `~/projects/${String(i + 1).padStart(2, '0')}`);
  // repo glyph: 2x2 squares
  [[0, 0, 3], [1, 0, 2], [0, 1, 2], [1, 1, 4]].forEach(([x, y, lv], k) => (b += rect(32 + x * 12, 60 + y * 12, 10, 10, t.L[lv], { rx: 2, cls: A.pop(0.2 + k * 0.08) })));
  const name = p.name.length > 34 ? p.name.slice(0, 33) + '…' : p.name;
  b += txt(66, 80, name, { size: 22, weight: 700, fill: t.text, cls: A.fade(0.4) });
  wrap(p.description, 62, 2).forEach((l, k) => (b += txt(32, 114 + k * 22, l, { size: 15, fill: t.muted, cls: A.fade(0.6 + k * 0.1) })));
  const by = 176;
  let x = 32;
  if (language) {
    b += rect(x, by - 12, 13, 13, t.hi, { rx: 2.5, cls: A.pop(0.9) });
    b += txt(x + 21, by, language, { size: 14, fill: t.text, cls: A.fade(0.9) });
    x += 21 + language.length * 14 * CW + 22;
  }
  (p.tags ?? []).slice(0, 3).forEach((tag, k) => {
    const w = tag.length * 13 * CW + 18;
    b += `<g class="${A.pop(1.1 + k * 0.15)}"><rect x="${n2(x)}" y="${by - 17}" width="${n2(w)}" height="23" rx="5" fill="${t.L[0]}" stroke="${t.border}"/>${txt(x + w / 2, by - 1, tag, { size: 13, fill: t.text, anchor: 'middle' })}</g>`;
    x += w + 8;
  });
  if (live) b += txt(W - 32, by, `${live.stars} star${live.stars === 1 ? '' : 's'}`, { size: 14, fill: t.muted, anchor: 'end', cls: A.fade(1.4) });
  const alt = `${p.name}: ${p.description}${language ? ` (${language})` : ''}`;
  return svg(t, W, H, alt, b, A);
}

async function cardLink(t, l, i) {
  const W = 300, H = 84, A = makeAnim(12);
  let b = `<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="12" fill="${t.card}" stroke="${t.border}"/>`;
  b += `<g class="${A.pop(0.3 + i * 0.2)}">${rect(20, 20, 44, 44, t.L[0], { rx: 8 })}${icon(l.icon, 30, 30, 24, t.hi)}</g>`;
  b += txt(80, 50, l.label, { size: 20, weight: 700, fill: t.text, cls: A.fade(0.5 + i * 0.2) });
  b += `<g class="${A.fade(0.7 + i * 0.2)}"><path d="M${W - 46} 50l12-12M${W - 44} 38h10v10" stroke="${t.muted}" stroke-width="2" fill="none" stroke-linecap="round"/></g>`;
  return svg(t, W, H, `${l.label} link`, b, A);
}

async function cardFooter(t) {
  const W = 1280, H = 220, A = makeAnim(12);
  let b = chrome(t, W, H, '~/' + config.username);
  const fs = 20, cw = fs * CW, x0 = 32;
  const cmd = '$ git push origin main';
  [...cmd].forEach((ch, i) => {
    if (ch === ' ') return;
    b += txt(x0 + i * cw, 78, ch, { size: fs, fill: i === 0 ? t.hi : t.text, weight: i === 0 ? 700 : undefined, cls: A.show(0.2 + i * 0.05, 'opacity:0', 'opacity:1', { dur: 0.05 }) });
  });
  b += txt(x0, 116, 'Writing objects:', { size: 16, fill: t.muted, cls: A.fade(1.4) });
  const n = 40, P = 19, bx = 210;
  for (let i = 0; i < n; i++) {
    const lv = [1, 2, 3, 4][Math.floor((i / n) * 4)];
    b += rect(bx + i * P, 103, 15, 15, t.L[0], { rx: 3 });
    b += rect(bx + i * P, 103, 15, 15, t.L[lv], { rx: 3, cls: A.pop(1.6 + i * 0.05, { dur: 0.25 }) });
  }
  b += txt(bx + n * P + 10, 116, '100%', { size: 16, fill: t.text, weight: 700, cls: A.fade(3.7) });
  b += txt(x0, 150, `To github.com/${config.username}/${config.username}.git`, { size: 16, fill: t.muted, cls: A.fade(3.9) });
  const done = 'Everything up-to-date';
  b += txt(x0, 186, done, { size: 20, fill: t.hi, weight: 700, cls: A.fade(4.2) });
  const blink = A.frames([[0, 'opacity:1'], [4.5, 'opacity:1'], [4.9, 'opacity:0'], [5.3, 'opacity:1'], [5.7, 'opacity:0'], [6.1, 'opacity:1'], [6.5, 'opacity:0'], [6.9, 'opacity:1'], [7.3, 'opacity:0'], [7.7, 'opacity:1']]);
  b += `<g class="${A.fade(4.2)}">${rect(x0 + done.length * cw + 8, 169, 11, 20, t.strong, { rx: 2, cls: blink })}</g>`;
  return svg(t, W, H, `git push origin main: Everything up-to-date`, b, A);
}

// ---------------------------------------------------------------- write

await mkdir(CARDS, { recursive: true });
for (const f of await readdir(CARDS)) if (f.endsWith('.svg')) await unlink(join(CARDS, f));

const links = config.links.filter((l) => l.url).slice(0, 4);
const jobs = [
  ['header', cardHeader],
  ['about', cardAbout],
  ['stack', cardStack],
  ['stats', cardStats],
  ['languages', cardLanguages],
  ['streak', cardStreak],
  ['projects', cardProjectsHeading],
  ...config.projects.slice(0, 4).map((p, i) => [`project-${i + 1}`, (t) => cardProject(t, p, i)]),
  ...links.map((l, i) => [`link-${l.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, (t) => cardLink(t, l, i)]),
  ['footer', cardFooter],
];
const alts = {};
for (const [name, fn] of jobs)
  for (const mode of ['light', 'dark']) {
    const out = await fn(theme(mode));
    alts[name] = decode(out.match(/<title id="title">([\s\S]*?)<\/title>/)[1]);
    await writeFile(join(CARDS, `${name}-${mode}.svg`), out);
    console.log(`render: cards/${name}-${mode}.svg ${(out.length / 1024).toFixed(0)} KB`);
  }

// README
const pic = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alts[name])}"></picture>`;
const linked = (url, inner) => `<a href="${esc(url)}">${inner}</a>`;
const readme = [
  `<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->`,
  `<div align="center">`,
  ``,
  linked(`https://github.com/${config.username}`, pic('header', '100%')),
  ``,
  pic('about', '100%'),
  ``,
  pic('stack', '100%'),
  ``,
  `${pic('stats', '49%')} ${pic('languages', '49%')}`,
  ``,
  pic('streak', '100%'),
  ``,
  pic('projects', '100%'),
  ``,
  ...config.projects.slice(0, 4).reduce((rows, p, i) => {
    const cell = linked(p.url, pic(`project-${i + 1}`, '49%'));
    if (i % 2 === 0) rows.push(cell); else rows[rows.length - 1] += ' ' + cell;
    return rows;
  }, []).flatMap((r) => [r, '']),
  links.map((l) => linked(l.url, pic(`link-${l.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, '23%'))).join(' '),
  ``,
  pic('footer', '100%'),
  ``,
  `</div>`,
  ``,
].join('\n');
await writeFile(join(root, 'README.md'), readme);
console.log(`render: README.md (${jobs.length} cards x 2 modes)${SAMPLE ? ' with sample data' : ''}`);
