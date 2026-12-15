// The true width/height ratio of a rectangle seen in perspective.
//
// Averaging the side lengths of the quad is wrong as soon as the page is tilted: the far edge looks short. With a
// pinhole camera whose principal point is the image centre and whose pixels are square, the four corners fix both
// the focal length and the ratio (Zhang and He, "Whiteboard scanning and image enhancement", 2007). When the view
// is close to head-on the focal length cannot be recovered, but then the ratio hardly depends on it, so a typical
// phone focal length is used instead.

import { dist } from './geometry.js';

// Focal length of a typical phone main camera (26 mm equivalent) as a fraction of the longer image side.
export const DEFAULT_FOCAL = 0.8;

function cross3(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function sideRatio([tl, tr, br, bl]) {
  return (dist(tl, tr) + dist(bl, br)) / (dist(tl, bl) + dist(tr, br));
}

// corners: [top-left, top-right, bottom-right, bottom-left] in image pixels.
// Returns { ratio: width / height, focal (pixels) or null, method }.
export function estimateAspect(corners, imageWidth, imageHeight, { focal = null } = {}) {
  const [tl, tr, br, bl] = corners;
  const u0 = (imageWidth - 1) / 2;
  const v0 = (imageHeight - 1) / 2;
  const h = (p) => [p.x - u0, p.y - v0, 1];
  // Zhang and He's labels: m1 = (0,0), m2 = (w,0), m3 = (0,h), m4 = (w,h).
  const m1 = h(tl);
  const m2 = h(tr);
  const m3 = h(bl);
  const m4 = h(br);
  const k2 = dot3(cross3(m1, m4), m3) / dot3(cross3(m2, m4), m3);
  const k3 = dot3(cross3(m1, m4), m2) / dot3(cross3(m3, m4), m2);
  if (!Number.isFinite(k2) || !Number.isFinite(k3) || k2 <= 0 || k3 <= 0) {
    return { ratio: sideRatio(corners), focal: null, method: 'sides' };
  }
  const n2 = [k2 * m2[0] - m1[0], k2 * m2[1] - m1[1], k2 * m2[2] - m1[2]];
  const n3 = [k3 * m3[0] - m1[0], k3 * m3[1] - m1[1], k3 * m3[2] - m1[2]];

  const maxSide = Math.max(imageWidth, imageHeight);
  let f = focal;
  let method = focal ? 'given-focal' : 'camera';
  if (!f) {
    const denom = n2[2] * n3[2];
    const f2 = Math.abs(denom) > 1e-12 ? -(n2[0] * n3[0] + n2[1] * n3[1]) / denom : NaN;
    const est = f2 > 0 ? Math.sqrt(f2) : NaN;
    if (est > 0.3 * maxSide && est < 5 * maxSide) {
      f = est;
    } else {
      f = DEFAULT_FOCAL * maxSide;
      method = 'default-focal';
    }
  }
  const f2 = f * f;
  const num = n2[0] * n2[0] + n2[1] * n2[1] + f2 * n2[2] * n2[2];
  const den = n3[0] * n3[0] + n3[1] * n3[1] + f2 * n3[2] * n3[2];
  if (!(num > 0 && den > 0)) return { ratio: sideRatio(corners), focal: null, method: 'sides' };
  return { ratio: Math.sqrt(num / den), focal: f, method };
}

// Paper sizes worth snapping to. A ratio cannot tell A4 from A5 (all A sizes share 1:sqrt 2), so the A series is
// reported as A4, the most common case.
export const PAPER_SIZES = [
  { name: 'A4', width: 210, height: 297 },
  { name: 'Letter', width: 215.9, height: 279.4 },
  { name: 'Legal', width: 215.9, height: 355.6 },
];

// Snap a measured width/height ratio to a known paper size within `tolerance` (relative).
// Returns { name, ratio, widthMm, heightMm } in the page's own orientation, or null.
export function snapPaper(ratio, tolerance = 0.015) {
  const landscape = ratio > 1;
  const r = landscape ? 1 / ratio : ratio;
  let best = null;
  for (const p of PAPER_SIZES) {
    const pr = p.width / p.height;
    const err = Math.abs(r / pr - 1);
    if (err <= tolerance && (!best || err < best.err)) best = { paper: p, err };
  }
  if (!best) return null;
  const { name, width, height } = best.paper;
  return landscape
    ? { name, ratio: height / width, widthMm: height, heightMm: width }
    : { name, ratio: width / height, widthMm: width, heightMm: height };
}
