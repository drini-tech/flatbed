// From a photo to a scanned page: find the corners (or take the ones given), work out the page's true ratio,
// straighten it at about the photo's own resolution, then clean it up.

import { detectPage } from './detect.js';
import { estimateAspect, snapPaper } from './aspect.js';
import { dist, homographyFromPoints, orderCorners } from './geometry.js';
import { replaceBorder, warpPerspective } from './warp.js';
import { enhance } from './enhance.js';

const now = () => (globalThis.performance ? performance.now() : Date.now());

export function fullFrame(width, height) {
  return [
    { x: -0.5, y: -0.5 },
    { x: width - 0.5, y: -0.5 },
    { x: width - 0.5, y: height - 0.5 },
    { x: -0.5, y: height - 0.5 },
  ];
}

// options:
//   corners  four points in photo pixels (any order); detected when missing
//   mode     'color' | 'gray' | 'bw' | 'none'
//   paper    'auto' snaps the ratio to A4/Letter/Legal when within 1.5%; 'none' keeps the measured ratio
//   maxSide  limit on the output's longer side
//   focal    camera focal length in pixels, when known
export function scanPage(raster, options = {}) {
  const { corners: given = null, mode = 'color', paper = 'auto', maxSide = 4000, focal = null, detect = {} } = options;
  const t0 = now();
  let detection = null;
  let corners;
  if (given) {
    if (given.length !== 4) throw new RangeError('corners must be four points');
    corners = orderCorners(given);
  } else {
    detection = detectPage(raster, detect);
    corners = detection.corners;
  }
  const found = !!corners;
  if (!corners) corners = fullFrame(raster.width, raster.height);
  const t1 = now();

  const aspect = estimateAspect(corners, raster.width, raster.height, { focal });
  let ratio = aspect.ratio;
  let paperSize = null;
  if (paper === 'auto') {
    paperSize = snapPaper(ratio);
    if (paperSize) ratio = paperSize.ratio;
  } else if (paper !== 'none') {
    throw new RangeError(`unknown paper option "${paper}" (use auto or none)`);
  }

  // Keep roughly the photo's own resolution: the longer measured side sets the scale.
  const [tl, tr, br, bl] = corners;
  const sideW = Math.max(dist(tl, tr), dist(bl, br));
  const sideH = Math.max(dist(tl, bl), dist(tr, br));
  let outH = sideH * ratio >= sideW ? sideH : sideW / ratio;
  let outW = outH * ratio;
  const shrink = Math.min(1, maxSide / Math.max(outW, outH));
  outW = Math.max(1, Math.round(outW * shrink));
  outH = Math.max(1, Math.round(outH * shrink));

  // Output pixel centres run from 0 to outW - 1; the page edges sit half a pixel outside them.
  const rect = [
    { x: -0.5, y: -0.5 },
    { x: outW - 0.5, y: -0.5 },
    { x: outW - 0.5, y: outH - 0.5 },
    { x: -0.5, y: outH - 0.5 },
  ];
  const H = homographyFromPoints(rect, corners);
  if (!H) throw new Error('the four corners do not form a usable quadrilateral');
  const warped = warpPerspective(raster, H, outW, outH);
  // A detected page's edge is blurred in the photo; when the whole photo is kept there is no edge to hide.
  if (found || given) replaceBorder(warped, 2);
  const t2 = now();
  const image = enhance(warped, mode);
  const t3 = now();

  return {
    image,
    corners,
    found: given ? true : found,
    confidence: given ? 1 : detection.confidence,
    ratio,
    measuredRatio: aspect.ratio,
    focal: aspect.focal,
    paper: paperSize,
    timings: { detect: t1 - t0, warp: t2 - t1, enhance: t3 - t2, total: t3 - t0 },
  };
}
