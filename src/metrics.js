// Scores against the known answers of generated photos.

import { dist } from './geometry.js';

// Corner error in pixels: the best of the four cyclic matchings, so a page reported with a different corner as
// "top-left" (a 90 degree turn of the output) is not counted as a miss. `rotation` says which matching won.
export function cornerError(found, truth) {
  let best = null;
  for (let r = 0; r < 4; r++) {
    let sum = 0;
    let max = 0;
    for (let i = 0; i < 4; i++) {
      const d = dist(found[(i + r) % 4], truth[i]);
      sum += d;
      if (d > max) max = d;
    }
    if (!best || max < best.max) best = { mean: sum / 4, max, rotation: r };
  }
  return best;
}

// Ink precision, recall and F1 of a black-and-white scan against the page's ink mask (0 paper, 1 ink, 2 ignore),
// which may have a different resolution. A pixel counts as matched when the other side has ink within
// `tolerance` of its own pixels, so a half-pixel shift between the two grids is not counted as an error.
export function inkScores(bw, mask, maskWidth, maskHeight, { tolerance = 1 } = {}) {
  const W = bw.width;
  const H = bw.height;
  const sx = maskWidth / W;
  const sy = maskHeight / H;
  const tolM = Math.max(1, Math.ceil(tolerance * Math.max(sx, sy)));
  const isInk = (x, y) => bw.data[y * W + x] < 128;

  const maskInkNear = (mx, my) => {
    for (let y = Math.max(0, my - tolM); y <= Math.min(maskHeight - 1, my + tolM); y++) {
      for (let x = Math.max(0, mx - tolM); x <= Math.min(maskWidth - 1, mx + tolM); x++) {
        if (mask[y * maskWidth + x] === 1) return true;
      }
    }
    return false;
  };
  const scanInkNear = (ox, oy) => {
    for (let y = Math.max(0, oy - tolerance); y <= Math.min(H - 1, oy + tolerance); y++) {
      for (let x = Math.max(0, ox - tolerance); x <= Math.min(W - 1, ox + tolerance); x++) {
        if (isInk(x, y)) return true;
      }
    }
    return false;
  };

  let predicted = 0;
  let predictedOk = 0;
  for (let y = 0; y < H; y++) {
    const my = Math.min(maskHeight - 1, Math.floor((y + 0.5) * sy));
    for (let x = 0; x < W; x++) {
      if (!isInk(x, y)) continue;
      const mx = Math.min(maskWidth - 1, Math.floor((x + 0.5) * sx));
      if (mask[my * maskWidth + mx] === 2) continue;
      predicted++;
      if (maskInkNear(mx, my)) predictedOk++;
    }
  }
  let actual = 0;
  let actualOk = 0;
  for (let my = 0; my < maskHeight; my++) {
    const oy = Math.min(H - 1, Math.floor((my + 0.5) / sy));
    for (let mx = 0; mx < maskWidth; mx++) {
      if (mask[my * maskWidth + mx] !== 1) continue;
      actual++;
      const ox = Math.min(W - 1, Math.floor((mx + 0.5) / sx));
      if (scanInkNear(ox, oy)) actualOk++;
    }
  }
  const precision = predicted ? predictedOk / predicted : 1;
  const recall = actual ? actualOk / actual : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, f1 };
}

export function percentile(values, p) {
  if (!values.length) return NaN;
  const s = Float64Array.from(values).sort();
  const i = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[i];
}
