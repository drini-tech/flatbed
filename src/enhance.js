// Make a straightened page look scanned: even light, white paper, dark ink.
//
// The paper's brightness is estimated block by block (a high percentile, since most of a page is paper), smoothed,
// and divided out. Doing this per colour channel also removes colour casts. Then:
//   color: stretch so the paper is white and the darkest ink is black;
//   gray:  the same on one channel;
//   bw:    Sauvola threshold on the flattened gray image, 1 bit per pixel in the PDF.
//
// Known weakness: a picture or a dark block larger than about three blocks is taken for shaded paper and washed out.

import { channelPlane, createPlane, createRaster, planesToRaster, planeToRaster, toGray } from './raster.js';
import { sauvola } from './threshold.js';

export const MODES = ['color', 'gray', 'bw', 'none'];

const WHITE = 0.94; // flattened paper at or above this becomes pure white

export function backgroundMap(plane, { block, percentile = 0.9 } = {}) {
  const { width: w, height: h, data } = plane;
  const bs = block ?? defaultBlock(w, h);
  const gw = Math.ceil(w / bs);
  const gh = Math.ceil(h / bs);
  const grid = new Float32Array(gw * gh);
  const hist = new Uint32Array(256);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      hist.fill(0);
      const x0 = gx * bs;
      const y0 = gy * bs;
      const x1 = Math.min(w, x0 + bs);
      const y1 = Math.min(h, y0 + bs);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          let b = Math.floor(data[y * w + x] * 256);
          if (b < 0) b = 0;
          else if (b > 255) b = 255;
          hist[b]++;
        }
      }
      const target = percentile * (x1 - x0) * (y1 - y0);
      let acc = 0;
      let b = 0;
      for (; b < 255; b++) {
        acc += hist[b];
        if (acc >= target) break;
      }
      grid[gy * gw + gx] = (b + 0.5) / 256;
    }
  }
  // Blocks that are mostly ink borrow from brighter neighbours, then smooth.
  const smooth = filterGrid(filterGrid(grid, gw, gh, Math.max), gw, gh, mean);

  const out = createPlane(w, h);
  const o = out.data;
  for (let y = 0; y < h; y++) {
    let gyf = (y + 0.5) / bs - 0.5;
    if (gyf < 0) gyf = 0;
    if (gyf > gh - 1) gyf = gh - 1;
    const gy0 = Math.floor(gyf);
    const gy1 = Math.min(gh - 1, gy0 + 1);
    const fy = gyf - gy0;
    for (let x = 0; x < w; x++) {
      let gxf = (x + 0.5) / bs - 0.5;
      if (gxf < 0) gxf = 0;
      if (gxf > gw - 1) gxf = gw - 1;
      const gx0 = Math.floor(gxf);
      const gx1 = Math.min(gw - 1, gx0 + 1);
      const fx = gxf - gx0;
      const a = smooth[gy0 * gw + gx0] * (1 - fx) + smooth[gy0 * gw + gx1] * fx;
      const b = smooth[gy1 * gw + gx0] * (1 - fx) + smooth[gy1 * gw + gx1] * fx;
      o[y * w + x] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

function mean(...v) {
  let s = 0;
  for (const x of v) s += x;
  return s / v.length;
}

function filterGrid(grid, gw, gh, fn) {
  const out = new Float32Array(grid.length);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const vals = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < gw && yy < gh) vals.push(grid[yy * gw + xx]);
        }
      }
      out[y * gw + x] = fn(...vals);
    }
  }
  return out;
}

function defaultBlock(w, h) {
  return Math.max(8, Math.round(Math.min(w, h) / 40));
}

// value / background, so evenly lit paper comes out near 1.
export function flatten(plane, block) {
  const bg = backgroundMap(plane, { block }).data;
  const out = createPlane(plane.width, plane.height);
  const d = plane.data;
  const o = out.data;
  for (let i = 0; i < d.length; i++) {
    const v = d[i] / (bg[i] > 0.04 ? bg[i] : 0.04);
    o[i] = v > 1.5 ? 1.5 : v;
  }
  return out;
}

// The darkest ink level worth keeping: the 1st percentile, capped so a page without ink is not over-stretched.
function blackPoint(plane) {
  const hist = new Uint32Array(256);
  const d = plane.data;
  for (let i = 0; i < d.length; i++) {
    let b = Math.floor(d[i] * 256);
    if (b < 0) b = 0;
    else if (b > 255) b = 255;
    hist[b]++;
  }
  const target = 0.01 * d.length;
  let acc = 0;
  let b = 0;
  for (; b < 255; b++) {
    acc += hist[b];
    if (acc >= target) break;
  }
  return Math.min(0.35, b / 256);
}

function stretch(plane, lo) {
  const d = plane.data;
  const scale = 1 / (WHITE - lo);
  for (let i = 0; i < d.length; i++) {
    const v = (d[i] - lo) * scale;
    d[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return plane;
}

export function enhance(raster, mode = 'color', { block } = {}) {
  if (!MODES.includes(mode)) throw new RangeError(`unknown mode "${mode}" (use ${MODES.join(', ')})`);
  if (mode === 'none') return raster;
  const { width: w, height: h } = raster;
  const bs = block ?? defaultBlock(w, h);

  if (mode === 'color' && raster.channels >= 3) {
    const planes = [0, 1, 2].map((c) => flatten(channelPlane(raster, c), bs));
    const gray = createPlane(w, h);
    for (let i = 0; i < gray.data.length; i++) {
      gray.data[i] = 0.299 * planes[0].data[i] + 0.587 * planes[1].data[i] + 0.114 * planes[2].data[i];
    }
    const lo = blackPoint(gray);
    return planesToRaster(planes.map((p) => stretch(p, lo)));
  }

  const flat = flatten(toGray(raster), bs);
  if (mode === 'gray' || mode === 'color') return planeToRaster(stretch(flat, blackPoint(flat)));

  const radius = Math.max(6, Math.round(Math.min(w, h) / 60));
  const ink = sauvola(flat, { radius, k: 0.2 });
  const out = createRaster(w, h, 1);
  for (let i = 0; i < ink.length; i++) out.data[i] = ink[i] ? 0 : 255;
  out.bilevel = true;
  return out;
}
