// Generated test photos with known answers.
//
// A page is drawn at a known resolution (text-like strokes, headings, tables, pictures). A pinhole camera then
// photographs it lying on a textured background, with uneven light, a shadow, a colour cast, defocus blur and
// sensor noise. Because the camera is known, so are the page corners in the photo, the page's true width/height
// ratio and which page pixels are ink. Two sets:
//   easy: darker backgrounds than the paper, mild light;
//   hard: light desks, other papers lying around, strong shadows, steeper tilts, more blur and noise.

import { caseSeed, makeRng } from './rng.js';
import { createRaster } from './raster.js';
import { gaussianBlur } from './filters.js';
import { homographyFromPoints, invert3, polygonArea } from './geometry.js';
import { makePose, pageCorners } from './camera.js';

export const PAGE_KINDS = [
  { name: 'A4', width: 210, height: 297, weight: 4 },
  { name: 'Letter', width: 215.9, height: 279.4, weight: 3 },
  { name: 'receipt', width: 80, height: 190, weight: 1 },
  { name: 'card', width: 152, height: 102, weight: 1 },
];

export const SETS = ['easy', 'hard'];

function pickKind(rng) {
  const total = PAGE_KINDS.reduce((s, k) => s + k.weight, 0);
  let r = rng.next() * total;
  for (const k of PAGE_KINDS) {
    r -= k.weight;
    if (r < 0) return k;
  }
  return PAGE_KINDS[0];
}

// One generated case: { image (RGB raster), truth, page }.
export function generateCase(seed, { width = 1500, height = 2000, set = 'easy', pxPerMm = 5, index = 0 } = {}) {
  if (!SETS.includes(set)) throw new RangeError(`unknown set "${set}" (use ${SETS.join(' or ')})`);
  const rng = makeRng(caseSeed(seed, index * 2 + (set === 'hard' ? 1 : 0)));
  const kind = pickKind(rng);
  const page = renderPage(rng, kind, pxPerMm);
  const { image, truth } = renderPhoto(rng, page, { width, height, set });
  return { image, truth: { ...truth, seed, index, set }, page };
}

// ---------------------------------------------------------------------------------------------------------------
// The page

function fillRect(ink, W, H, x0, y0, x1, y1) {
  if (x1 <= x0 || y1 <= y0) return;
  const ix0 = Math.max(0, Math.floor(x0));
  const ix1 = Math.min(W - 1, Math.ceil(x1) - 1);
  const iy0 = Math.max(0, Math.floor(y0));
  const iy1 = Math.min(H - 1, Math.ceil(y1) - 1);
  for (let y = iy0; y <= iy1; y++) {
    const cy = Math.min(y + 1, y1) - Math.max(y, y0);
    if (cy <= 0) continue;
    for (let x = ix0; x <= ix1; x++) {
      const cx = Math.min(x + 1, x1) - Math.max(x, x0);
      if (cx <= 0) continue;
      const i = y * W + x;
      const v = ink[i] + cx * cy;
      ink[i] = v > 1 ? 1 : v;
    }
  }
}

export function renderPage(rng, kind, pxPerMm = 5) {
  const W = Math.round(kind.width * pxPerMm);
  const H = Math.round(kind.height * pxPerMm);
  const ink = new Float32Array(W * H);
  const tone = new Float32Array(W * H).fill(1);
  const ignore = new Uint8Array(W * H);
  const s = pxPerMm;
  const rect = (x0, y0, x1, y1) => fillRect(ink, W, H, x0 * s, y0 * s, x1 * s, y1 * s);

  const narrow = kind.width < 120;
  const margin = narrow ? rng.uniform(5, 9) : rng.uniform(14, 24);
  const left = margin;
  const right = kind.width - margin;
  const bottom = kind.height - margin - 6;
  let y = margin + rng.uniform(0, narrow ? 3 : 8);

  // A "word": letters built from stems and bars, so stroke widths and spacing look like print.
  const word = (x0, x1, baseline, xh, stroke) => {
    let cx = x0;
    while (cx < x1 - xh * 0.3) {
      const lw = Math.min(x1 - cx, xh * rng.uniform(0.45, 0.85));
      const top = baseline - xh;
      const glyph = rng.int(0, 5);
      const asc = rng.chance(0.2) ? xh * 0.75 : 0;
      const desc = !asc && rng.chance(0.1) ? xh * 0.45 : 0;
      rect(cx, top - asc, cx + stroke, baseline + desc);
      if (glyph === 0 || glyph === 3) rect(cx + lw - stroke, top, cx + lw, baseline);
      if (glyph === 1 || glyph === 3 || glyph === 4) rect(cx, top, cx + lw, top + stroke);
      if (glyph === 2 || glyph === 4 || glyph === 5) rect(cx, baseline - stroke, cx + lw, baseline);
      if (glyph === 5) rect(cx, top + xh / 2 - stroke / 2, cx + lw, top + xh / 2 + stroke / 2);
      cx += lw + xh * 0.28;
    }
  };
  const line = (x0, x1, baseline, xh, stroke) => {
    let wx = x0;
    while (wx < x1 - 3) {
      const ww = Math.min(x1 - wx, rng.uniform(2, 10) * xh);
      word(wx, wx + ww, baseline, xh, stroke);
      wx += ww + xh * 0.9;
    }
  };

  while (y < bottom - 10) {
    const r = rng.next();
    if (r < 0.12) {
      const xh = narrow ? rng.uniform(2, 3) : rng.uniform(3, 4.5);
      const baseline = y + xh * 1.4;
      line(left, left + (right - left) * rng.uniform(0.3, 0.8), baseline, xh, rng.uniform(0.55, 0.9));
      y = baseline + xh * 1.2 + rng.uniform(3, 6);
    } else if (r < 0.72 || narrow) {
      const xh = narrow ? rng.uniform(1.4, 1.9) : rng.uniform(1.5, 2.3);
      const pitch = xh * rng.uniform(2.3, 2.9);
      const stroke = rng.uniform(0.22, 0.38);
      const lines = rng.int(2, 8);
      for (let i = 0; i < lines; i++) {
        const baseline = y + xh * 1.6 + i * pitch;
        if (baseline > bottom) break;
        const x0 = left + (i === 0 ? rng.uniform(0, 8) : 0);
        const x1 = i === lines - 1 ? left + (right - left) * rng.uniform(0.3, 0.9) : right;
        line(x0, x1, baseline, xh, stroke);
      }
      y += lines * pitch + rng.uniform(3, 7);
    } else if (r < 0.82) {
      const rows = rng.int(3, 6);
      const cols = rng.int(2, 4);
      const rh = rng.uniform(7, 9);
      const lw = 0.3;
      if (y + rows * rh > bottom) break;
      for (let i = 0; i <= rows; i++) rect(left, y + i * rh, right, y + i * rh + lw);
      for (let j = 0; j <= cols; j++) {
        const x = left + ((right - left - lw) * j) / cols;
        rect(x, y, x + lw, y + rows * rh + lw);
      }
      for (let i = 0; i < rows; i++) {
        for (let j = 0; j < cols; j++) {
          const cx = left + ((right - left) * j) / cols + 2;
          const cw = (right - left) / cols - 4;
          word(cx, cx + cw * rng.uniform(0.3, 0.9), y + i * rh + rh * 0.65, 1.6, 0.25);
        }
      }
      y += rows * rh + rng.uniform(5, 9);
    } else if (r < 0.9) {
      const ph = rng.uniform(25, 50);
      if (y + ph > bottom) break;
      const pw = (right - left) * rng.uniform(0.4, 1);
      const px0 = Math.round(left * s);
      const px1 = Math.round((left + pw) * s);
      const py0 = Math.round(y * s);
      const py1 = Math.round((y + ph) * s);
      const a = rng.uniform(0.3, 0.6);
      const b = rng.uniform(0.6, 0.9);
      const fx = rng.uniform(0.01, 0.05);
      const fy = rng.uniform(0.01, 0.05);
      for (let yy = py0; yy < Math.min(py1, H); yy++) {
        for (let xx = px0; xx < Math.min(px1, W); xx++) {
          const t = (xx - px0) / Math.max(1, px1 - px0);
          const wave = 0.08 * Math.sin(xx * fx) * Math.cos(yy * fy);
          tone[yy * W + xx] = a + (b - a) * t + wave;
          ignore[yy * W + xx] = 1;
        }
      }
      y += ph + rng.uniform(5, 9);
    } else {
      rect(left, y, right, y + 0.4);
      y += rng.uniform(4, 7);
    }
  }
  // Page number.
  const mid = kind.width / 2;
  word(mid - 2, mid + 2, kind.height - margin * 0.55, 1.6, 0.25);

  const paperBase = rng.uniform(0.92, 0.99);
  const tint = rng.uniform(-0.02, 0.02);
  const paper = [paperBase + tint, paperBase, paperBase - tint * 1.5].map((v) => Math.min(1, v));
  const g = rng.uniform(0.05, 0.2);
  const inkColor = rng.chance(0.25) ? [0.1, 0.14, 0.42] : [g, g, g + 0.02];
  return { kind, pxPerMm, width: W, height: H, ink, tone, ignore, paper, inkColor };
}

// 0 = paper, 1 = ink, 2 = picture (not scored as text).
export function truthMask(page) {
  const { ink, ignore } = page;
  const out = new Uint8Array(ink.length);
  for (let i = 0; i < ink.length; i++) out[i] = ignore[i] ? 2 : ink[i] >= 0.5 ? 1 : 0;
  return out;
}

// The flat page as an RGB raster, as a perfect scan would show it.
export function pageRaster(page) {
  const { width, height, ink, tone, paper, inkColor } = page;
  const out = createRaster(width, height, 3);
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < 3; k++) out.data[i * 3 + k] = 255 * (paper[k] * tone[i] * (1 - ink[i]) + inkColor[k] * ink[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The photo

function valueNoise(rng, width, height, cell) {
  const gw = Math.ceil(width / cell) + 2;
  const gh = Math.ceil(height / cell) + 2;
  const grid = new Float32Array(gw * gh);
  for (let i = 0; i < grid.length; i++) grid[i] = rng.next();
  return (x, y) => {
    const fx = x / cell;
    const fy = y / cell;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    let tx = fx - x0;
    let ty = fy - y0;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const i = y0 * gw + x0;
    const a = grid[i] + (grid[i + 1] - grid[i]) * tx;
    const b = grid[i + gw] + (grid[i + gw + 1] - grid[i + gw]) * tx;
    return a + (b - a) * ty;
  };
}

function makeBackground(rng, set, width, height) {
  const out = new Float32Array(3);
  const coarse = valueNoise(rng, width, height, rng.uniform(40, 120));
  const fine = valueNoise(rng, width, height, rng.uniform(3, 8));
  const kinds = set === 'hard' ? ['white-desk', 'light-wood', 'clutter', 'bright-cloth'] : ['dark-wood', 'dark-cloth', 'slate', 'carpet'];
  const kind = rng.pick(kinds);
  const angle = rng.uniform(0, Math.PI);
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const period = rng.uniform(4, 14);
  const vary = rng.uniform(0.75, 1.15);

  const grain = (base) => (x, y) => {
    const t = x * ca + y * sa;
    const g = 0.78 + 0.22 * Math.sin(t / period + 6 * coarse(x, y));
    const f = 0.9 + 0.2 * fine(x, y);
    for (let k = 0; k < 3; k++) out[k] = base[k] * g * f;
    return out;
  };
  const checks = (c1, c2) => (x, y) => {
    const u = Math.floor((x * ca + y * sa) / period);
    const v = Math.floor((-x * sa + y * ca) / period);
    const c = (u + v) & 1 ? c1 : c2;
    const f = 0.88 + 0.24 * fine(x, y);
    for (let k = 0; k < 3; k++) out[k] = c[k] * f;
    return out;
  };
  const flat = (base, amount) => (x, y) => {
    const f = 1 + amount * (coarse(x, y) - 0.5) + amount * 0.5 * (fine(x, y) - 0.5);
    for (let k = 0; k < 3; k++) out[k] = base[k] * f;
    return out;
  };

  let sample;
  if (kind === 'dark-wood') sample = grain([0.34 * vary, 0.21 * vary, 0.12 * vary]);
  else if (kind === 'dark-cloth') sample = checks([0.12, 0.16, 0.28].map((v) => v * vary), [0.2, 0.22, 0.34].map((v) => v * vary));
  else if (kind === 'slate') sample = flat([0.24 * vary, 0.25 * vary, 0.27 * vary], 0.5);
  else if (kind === 'carpet') sample = flat([0.3 * vary, 0.18 * vary, 0.16 * vary], 0.9);
  else if (kind === 'white-desk') sample = flat([0.88, 0.88, 0.86].map((v) => v * rng.uniform(0.93, 1.03)), 0.12);
  else if (kind === 'light-wood') sample = grain([0.82, 0.66, 0.46].map((v) => v * rng.uniform(0.9, 1.05)));
  else if (kind === 'bright-cloth') sample = checks([0.72, 0.7, 0.64], [0.8, 0.78, 0.72]);
  else {
    // Other papers and cards lying around on a darker table.
    const table = flat([0.3, 0.29, 0.28].map((v) => v * vary), 0.5);
    const items = [];
    const n = rng.int(1, 3);
    for (let i = 0; i < n; i++) {
      const cx = rng.uniform(0, width);
      const cy = rng.uniform(0, height);
      const hw = rng.uniform(0.1, 0.25) * Math.max(width, height);
      const hh = hw * rng.uniform(0.5, 1.4);
      const a = rng.uniform(0, Math.PI);
      items.push({ cx, cy, hw, hh, c: Math.cos(a), s: Math.sin(a), v: rng.uniform(0.78, 0.95) });
    }
    sample = (x, y) => {
      for (const it of items) {
        const dx = x - it.cx;
        const dy = y - it.cy;
        const u = dx * it.c + dy * it.s;
        const v = -dx * it.s + dy * it.c;
        if (Math.abs(u) < it.hw && Math.abs(v) < it.hh) {
          out[0] = out[1] = out[2] = it.v;
          return out;
        }
      }
      return table(x, y);
    };
  }
  return { kind, sample };
}

function makeLighting(rng, set, width, height) {
  const hard = set === 'hard';
  const base = hard ? rng.uniform(0.55, 1.0) : rng.uniform(0.82, 1.05);
  const g = hard ? rng.uniform(-0.5, 0.5) : rng.uniform(-0.25, 0.25);
  const ga = rng.uniform(0, 2 * Math.PI);
  const gx = Math.cos(ga);
  const gy = Math.sin(ga);
  const vig = rng.uniform(0, hard ? 0.35 : 0.2);
  const maxSide = Math.max(width, height);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const rmax2 = (width * width + height * height) / 4;
  let shadow = null;
  if (rng.chance(hard ? 0.7 : 0.3)) {
    const a = rng.uniform(0, 2 * Math.PI);
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    const sx = rng.uniform(0.2, 0.8) * width;
    const sy = rng.uniform(0.2, 0.8) * height;
    shadow = {
      nx,
      ny,
      c: sx * nx + sy * ny,
      soft: rng.uniform(15, 80),
      strength: hard ? rng.uniform(0.3, 0.6) : rng.uniform(0.15, 0.35),
    };
  }
  const light = (x, y) => {
    let L = base * (1 + (g * ((x - cx) * gx + (y - cy) * gy)) / maxSide);
    const dx = x - cx;
    const dy = y - cy;
    L *= 1 - (vig * (dx * dx + dy * dy)) / rmax2;
    if (shadow) {
      const d = (x * shadow.nx + y * shadow.ny - shadow.c) / shadow.soft;
      L *= 1 - shadow.strength / (1 + Math.exp(-d));
    }
    return L > 0.02 ? L : 0.02;
  };
  return { light, shadow: !!shadow };
}

function placePage(rng, page, width, height, hard) {
  const maxSide = Math.max(width, height);
  const Wmm = page.width / page.pxPerMm;
  const Hmm = page.height / page.pxPerMm;
  const margin = 0.02 * maxSide;
  for (let attempt = 0; attempt < 500; attempt++) {
    const focal = maxSide * rng.uniform(0.6, 1.1);
    const tilt = hard ? 38 : 28;
    const yaw = rng.uniform(-tilt, tilt);
    const pitch = rng.uniform(-tilt, tilt);
    const roll = rng.uniform(-1, 1) * (hard ? 30 : 18);
    const fill = hard ? rng.uniform(0.45, 0.95) : rng.uniform(0.55, 0.88);
    const distance = focal * Math.max(Wmm / (fill * width), Hmm / (fill * height));
    const tx = (rng.uniform(-0.12, 0.12) * width * distance) / focal;
    const ty = (rng.uniform(-0.12, 0.12) * height * distance) / focal;
    const pose = makePose({ yaw, pitch, roll, distance, focal, tx, ty, imageWidth: width, imageHeight: height });
    const corners = pageCorners(pose, Wmm, Hmm);
    const inside = corners.every(
      (p) => p.z > 0 && p.x >= margin && p.y >= margin && p.x <= width - 1 - margin && p.y <= height - 1 - margin,
    );
    if (inside) return { corners: corners.map(({ x, y }) => ({ x, y })), focal, yaw, pitch, roll };
  }
  throw new Error('could not place the page inside the photo');
}

export function renderPhoto(rng, page, { width = 1500, height = 2000, set = 'easy' } = {}) {
  const hard = set === 'hard';
  const W = page.width;
  const H = page.height;
  const placed = placePage(rng, page, width, height, hard);
  const { corners } = placed;
  const Hp = homographyFromPoints(
    [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }],
    corners,
  );
  const Hi = invert3(Hp);
  const scale = Math.sqrt(polygonArea(corners) / (W * H)); // photo pixels per page pixel, on average
  const bg = makeBackground(rng, set, width, height);
  const { light, shadow } = makeLighting(rng, set, width, height);
  const castA = rng.uniform(-0.04, 0.1);
  const cast = [1 + castA, 1, 1 - castA];
  const dropStrength = rng.uniform(0.15, 0.45);
  const dropWidth = rng.uniform(2, 10);
  const blur = hard ? rng.uniform(0.6, 1.5) : rng.uniform(0.4, 0.9);
  const noise = hard ? rng.uniform(0.008, 0.025) : rng.uniform(0.003, 0.012);
  const { ink, tone, paper, inkColor } = page;

  const n = width * height;
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const pc = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const w = Hi[6] * x + Hi[7] * y + Hi[8];
      const pu = (Hi[0] * x + Hi[1] * y + Hi[2]) / w;
      const pv = (Hi[3] * x + Hi[4] * y + Hi[5]) / w;
      const dIn = Math.min(pu, W - pu, pv, H - pv) * scale;
      let alpha = dIn + 0.5;
      alpha = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
      if (alpha > 0) {
        // Page pixel centres sit at half-integer page coordinates.
        let sx = pu - 0.5;
        let sy = pv - 0.5;
        sx = sx < 0 ? 0 : sx > W - 1 ? W - 1 : sx;
        sy = sy < 0 ? 0 : sy > H - 1 ? H - 1 : sy;
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const x1 = x0 + 1 < W ? x0 + 1 : x0;
        const y1 = y0 + 1 < H ? y0 + 1 : y0;
        const fx = sx - x0;
        const fy = sy - y0;
        const i00 = y0 * W + x0;
        const i10 = y0 * W + x1;
        const i01 = y1 * W + x0;
        const i11 = y1 * W + x1;
        const k00 = (1 - fx) * (1 - fy);
        const k10 = fx * (1 - fy);
        const k01 = (1 - fx) * fy;
        const k11 = fx * fy;
        const a = ink[i00] * k00 + ink[i10] * k10 + ink[i01] * k01 + ink[i11] * k11;
        const t = tone[i00] * k00 + tone[i10] * k10 + tone[i01] * k01 + tone[i11] * k11;
        for (let k = 0; k < 3; k++) pc[k] = paper[k] * t * (1 - a) + inkColor[k] * a;
      }
      let br = 0;
      let bgG = 0;
      let bb = 0;
      if (alpha < 1) {
        const c = bg.sample(x, y);
        const ox = pu < 0 ? -pu : pu > W ? pu - W : 0;
        const oy = pv < 0 ? -pv : pv > H ? pv - H : 0;
        const dOut = Math.sqrt(ox * ox + oy * oy) * scale;
        const sh = 1 - dropStrength * Math.exp(-dOut / dropWidth);
        br = c[0] * sh;
        bgG = c[1] * sh;
        bb = c[2] * sh;
      }
      const L = light(x, y);
      const i = y * width + x;
      planes[0][i] = (alpha * pc[0] + (1 - alpha) * br) * L * cast[0];
      planes[1][i] = (alpha * pc[1] + (1 - alpha) * bgG) * L * cast[1];
      planes[2][i] = (alpha * pc[2] + (1 - alpha) * bb) * L * cast[2];
    }
  }

  // Sensor noise: a sum of four uniforms is close enough to Gaussian and much cheaper than Box-Muller.
  const image = createRaster(width, height, 3);
  const amp = noise * Math.sqrt(3);
  const next = rng.next;
  for (let k = 0; k < 3; k++) {
    const blurred = gaussianBlur({ width, height, data: planes[k] }, blur).data;
    for (let i = 0; i < n; i++) {
      const g = next() + next() + next() + next() - 2;
      image.data[i * 3 + k] = 255 * (blurred[i] + amp * g);
    }
  }

  return {
    image,
    truth: {
      corners,
      ratio: W / H,
      pageKind: page.kind.name,
      widthMm: W / page.pxPerMm,
      heightMm: H / page.pxPerMm,
      focal: placed.focal,
      pose: { yaw: placed.yaw, pitch: placed.pitch, roll: placed.roll },
      background: bg.kind,
      shadow,
      blur,
      noise,
    },
  };
}
