// Perspective warp with bilinear sampling.

import { createRaster } from './raster.js';

// H maps output pixel coordinates to source pixel coordinates. RGBA sources give RGB output (alpha is dropped).
// Output pixels that fall outside the source get `fill`.
export function warpPerspective(src, H, outWidth, outHeight, { fill = 255 } = {}) {
  const outC = src.channels === 4 ? 3 : src.channels;
  const out = createRaster(outWidth, outHeight, outC);
  const sw = src.width;
  const sh = src.height;
  const sc = src.channels;
  const sd = src.data;
  const od = out.data;
  for (let y = 0; y < outHeight; y++) {
    let nx = H[1] * y + H[2];
    let ny = H[4] * y + H[5];
    let nw = H[7] * y + H[8];
    let o = y * outWidth * outC;
    for (let x = 0; x < outWidth; x++, nx += H[0], ny += H[3], nw += H[6], o += outC) {
      const u = nx / nw;
      const v = ny / nw;
      if (!(u > -1 && v > -1 && u < sw && v < sh)) {
        for (let k = 0; k < outC; k++) od[o + k] = fill;
        continue;
      }
      let x0 = Math.floor(u);
      let y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      let x1 = x0 + 1;
      let y1 = y0 + 1;
      if (x0 < 0) x0 = 0;
      if (y0 < 0) y0 = 0;
      if (x1 > sw - 1) x1 = sw - 1;
      if (y1 > sh - 1) y1 = sh - 1;
      const i00 = (y0 * sw + x0) * sc;
      const i10 = (y0 * sw + x1) * sc;
      const i01 = (y1 * sw + x0) * sc;
      const i11 = (y1 * sw + x1) * sc;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      for (let k = 0; k < outC; k++) {
        od[o + k] = sd[i00 + k] * w00 + sd[i10 + k] * w10 + sd[i01 + k] * w01 + sd[i11 + k] * w11;
      }
    }
  }
  return out;
}

// Overwrite the outer `n` rows and columns with the nearest inner ones. The page edge in a photo is blurred over a
// pixel or two, so the outermost pixels of a straightened page mix in the background and show as a dark frame.
export function replaceBorder(raster, n = 2) {
  const { width: w, height: h, channels: c, data } = raster;
  if (w <= 2 * n + 1 || h <= 2 * n + 1) return raster;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < n; x++) {
      for (let k = 0; k < c; k++) {
        data[(row + x) * c + k] = data[(row + n) * c + k];
        data[(row + w - 1 - x) * c + k] = data[(row + w - 1 - n) * c + k];
      }
    }
  }
  const stride = w * c;
  for (let y = 0; y < n; y++) {
    data.copyWithin(y * stride, n * stride, (n + 1) * stride);
    data.copyWithin((h - 1 - y) * stride, (h - 1 - n) * stride, (h - n) * stride);
  }
  return raster;
}
