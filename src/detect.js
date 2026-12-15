// Find the page in a photo: four corners, top-left first, clockwise on screen.
//
// 1. Coarse: on a small copy (about 640 px), threshold with Otsu, take the bright connected regions, and score each
//    by size, how convex it is and how well the largest quadrilateral inside its hull covers it. Regions touching
//    three or more image borders are the background and are skipped.
// 2. Fine: on a larger copy (about 1600 px), walk along each side of the coarse quad, find the strongest
//    dark-to-bright step across it (sub-pixel), fit a line with outliers dropped, and intersect neighbouring lines.
//
// Assumes the page is brighter than what it lies on. Light desks and other papers in view break that: see the
// "hard" set in the benchmark.

import { downscale, toGray, upscaleCoord, downscaleCoord } from './raster.js';
import { gaussianBlur, sampleBilinear } from './filters.js';
import { otsu } from './threshold.js';
import { labelComponents } from './components.js';
import {
  convexHull,
  dist,
  fitLine,
  intersectLines,
  isConvexQuad,
  lineDistance,
  maxAreaQuad,
  orderCorners,
  polygonArea,
  simplifyPolygon,
} from './geometry.js';

export const DETECT_DEFAULTS = {
  workSide: 640, // longer side of the copy used to find the page region
  refineSide: 1600, // longer side of the copy used to fit the edges
  minArea: 0.04, // smallest page, as a share of the photo
  blur: 1.2,
  minContrast: 0.08, // smallest difference between the mean bright and mean dark level
  minStep: 0.03, // smallest brightness step (0..1) accepted as an edge
};

const now = () => (globalThis.performance ? performance.now() : Date.now());

export function detectPage(raster, options = {}) {
  const o = { ...DETECT_DEFAULTS, ...options };
  const t0 = now();
  const maxSide = Math.max(raster.width, raster.height);
  const f = Math.max(1, Math.ceil(maxSide / o.workSide));
  const gray = gaussianBlur(toGray(downscale(raster, f)), o.blur);
  const { width: w, height: h } = gray;
  const threshold = otsu(gray);
  const mask = new Uint8Array(w * h);
  let bright = 0;
  let brightSum = 0;
  let darkSum = 0;
  for (let i = 0; i < mask.length; i++) {
    const v = gray.data[i];
    if (v >= threshold) {
      mask[i] = 1;
      bright++;
      brightSum += v;
    } else {
      darkSum += v;
    }
  }
  const dark = mask.length - bright;
  const contrast = bright && dark ? brightSum / bright - darkSum / dark : 0;
  if (contrast < o.minContrast) {
    return { corners: null, confidence: 0, reason: 'no contrast between page and background', timings: { coarse: now() - t0 } };
  }
  const { labels, components } = labelComponents(mask, w, h);

  let best = null;
  for (const comp of components) {
    if (comp.area < o.minArea * w * h) continue;
    const cand = describeRegion(labels, w, h, comp);
    if (cand && (!best || cand.score > best.score)) best = cand;
  }
  const t1 = now();
  if (!best) {
    return { corners: null, confidence: 0, reason: 'no bright region large enough', timings: { coarse: t1 - t0 } };
  }

  const coarse = orderCorners(best.quad).map((p) => ({ x: upscaleCoord(p.x, f), y: upscaleCoord(p.y, f) }));
  const fine = refineCorners(raster, coarse, o, f);
  const t2 = now();
  const sideScore = fine.sides.reduce((s, side) => s + side.inlierShare, 0) / 4;
  const confidence = Math.max(0, Math.min(1, sideScore * best.fill * best.quadFit));
  return {
    corners: fine.corners,
    coarse,
    confidence,
    refined: fine.refined,
    region: { fill: best.fill, quadFit: best.quadFit, borders: best.borders, threshold },
    timings: { coarse: t1 - t0, refine: t2 - t1 },
  };
}

function describeRegion(labels, w, h, comp) {
  const pts = [];
  let span = 0;
  for (let y = comp.minY; y <= comp.maxY; y++) {
    const row = y * w;
    let lo = -1;
    let hi = -1;
    for (let x = comp.minX; x <= comp.maxX; x++) {
      if (labels[row + x] === comp.label) {
        if (lo < 0) lo = x;
        hi = x;
      }
    }
    if (lo >= 0) {
      pts.push({ x: lo, y }, { x: hi, y });
      span += hi - lo + 1;
    }
  }
  const hull = convexHull(pts);
  if (hull.length < 4) return null;
  const hullArea = polygonArea(hull);
  if (hullArea <= 0) return null;
  const quad = maxAreaQuad(simplifyPolygon(hull, 24));
  if (!quad) return null;
  const fill = Math.min(1, span / hullArea); // 1 for a region without dents (holes such as text don't count)
  const quadFit = polygonArea(quad) / hullArea; // 1 when the hull is a quadrilateral
  const borders =
    (comp.minX === 0) + (comp.minY === 0) + (comp.maxX === w - 1) + (comp.maxY === h - 1);
  // A region touching three or four borders is the background around something, not a page we can see whole.
  if (borders >= 3) return null;
  const score = (span / (w * h)) * fill * fill * quadFit ** 4;
  return { quad, score, fill, quadFit, borders };
}

function refineCorners(raster, coarse, o, workFactor) {
  const maxSide = Math.max(raster.width, raster.height);
  const rf = Math.max(1, Math.ceil(maxSide / o.refineSide));
  const img = gaussianBlur(toGray(downscale(raster, rf)), 1.0);
  const q = coarse.map((p) => ({ x: downscaleCoord(p.x, rf), y: downscaleCoord(p.y, rf) }));
  // How far the true edge can be from the coarse one, in fine pixels.
  const band = Math.max(6, Math.ceil((3 * workFactor) / rf) + 4);
  const sides = [];
  for (let i = 0; i < 4; i++) sides.push(fitSide(img, q[i], q[(i + 1) % 4], band, o.minStep));

  const corners = [];
  const refined = [];
  for (let i = 0; i < 4; i++) {
    const prev = sides[(i + 3) % 4];
    const cur = sides[i];
    const p = prev.line && cur.line ? intersectLines(prev.line, cur.line) : null;
    if (p && dist(p, q[i]) <= 2 * band) {
      corners.push({ x: upscaleCoord(p.x, rf), y: upscaleCoord(p.y, rf) });
      refined.push(true);
    } else {
      corners.push({ ...coarse[i] });
      refined.push(false);
    }
  }
  if (!isConvexQuad(corners)) return { corners: coarse.map((p) => ({ ...p })), sides, refined: [false, false, false, false] };
  return { corners, sides, refined };
}

// Edge points along one side of the coarse quad, then a robust line through them.
function fitSide(img, a, b, band, minStep) {
  const len = dist(a, b);
  const nx = -(b.y - a.y) / len; // inward normal (the corners run clockwise on screen)
  const ny = (b.x - a.x) / len;
  const count = Math.max(8, Math.floor((len * 0.8) / 2));
  const K = Math.round(band * 2); // half-pixel steps on each side of the coarse edge
  const prof = new Float32Array(2 * K + 3);
  const pts = [];
  for (let s = 0; s < count; s++) {
    // Stay away from the corners: they are often rounded, folded or shadowed.
    const t = 0.1 + (0.8 * (s + 0.5)) / count;
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    for (let k = -K - 1; k <= K + 1; k++) prof[k + K + 1] = sampleBilinear(img, px + nx * k * 0.5, py + ny * k * 0.5);
    // Brightness step over one pixel, positive going into the page.
    let bestD = 0;
    let bestK = 0;
    for (let k = -K; k <= K; k++) {
      const d = prof[k + K + 2] - prof[k + K];
      if (d > bestD) {
        bestD = d;
        bestK = k;
      }
    }
    if (bestD < minStep) continue;
    let off = 0;
    if (bestK > -K && bestK < K) {
      const dm = prof[bestK + K + 1] - prof[bestK + K - 1];
      const dp = prof[bestK + K + 3] - prof[bestK + K + 1];
      const denom = dm - 2 * bestD + dp;
      if (denom < 0) off = (0.5 * (dm - dp)) / denom;
    }
    const r = (bestK + off) * 0.5;
    pts.push({ x: px + nx * r, y: py + ny * r });
  }
  if (pts.length < Math.max(6, count * 0.25)) return { line: null, inlierShare: pts.length / count };

  let inliers = pts;
  let line = fitLine(pts);
  for (let iter = 0; iter < 3; iter++) {
    const res = pts.map((p) => Math.abs(lineDistance(line, p)));
    const sorted = Float64Array.from(res).sort();
    const mad = sorted[sorted.length >> 1] * 1.4826;
    const tol = Math.max(0.75, 3 * mad);
    const next = pts.filter((_, i) => res[i] <= tol);
    if (next.length < 6) break;
    inliers = next;
    line = fitLine(inliers);
  }
  return { line, inlierShare: inliers.length / count };
}
