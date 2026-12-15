// Raster and plane helpers. Pure JavaScript: the same module runs in Node and in a browser worker.
//
// Raster: { width, height, channels: 1 | 3 | 4, data: Uint8ClampedArray }, row-major, channels interleaved.
//         An optional `bilevel: true` marks a 1-channel raster that only holds 0 (ink) and 255 (paper).
// Plane:  { width, height, data: Float32Array }, one channel, 0 = black, 1 = white.
//
// Coordinates: the centre of pixel (i, j) is the point (i, j), so an image covers [-0.5, width - 0.5].

export function createRaster(width, height, channels, fill = 0) {
  checkSize(width, height);
  if (channels !== 1 && channels !== 3 && channels !== 4) {
    throw new RangeError(`channels must be 1, 3 or 4 (got ${channels})`);
  }
  const data = new Uint8ClampedArray(width * height * channels);
  if (fill) data.fill(fill);
  return { width, height, channels, data };
}

export function createPlane(width, height, fill = 0) {
  checkSize(width, height);
  const data = new Float32Array(width * height);
  if (fill) data.fill(fill);
  return { width, height, data };
}

function checkSize(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError(`bad image size ${width}x${height}`);
  }
}

// Rec. 601 luma weights.
const LR = 0.299;
const LG = 0.587;
const LB = 0.114;

export function toGray(raster) {
  const { width, height, channels, data } = raster;
  const out = createPlane(width, height);
  const o = out.data;
  const n = width * height;
  if (channels === 1) {
    for (let i = 0; i < n; i++) o[i] = data[i] / 255;
    return out;
  }
  for (let i = 0, j = 0; i < n; i++, j += channels) {
    o[i] = (LR * data[j] + LG * data[j + 1] + LB * data[j + 2]) / 255;
  }
  return out;
}

export function channelPlane(raster, channel) {
  const { width, height, channels, data } = raster;
  if (channel >= channels) throw new RangeError(`no channel ${channel} in a ${channels}-channel raster`);
  const out = createPlane(width, height);
  const o = out.data;
  for (let i = 0, j = channel; i < o.length; i++, j += channels) o[i] = data[j] / 255;
  return out;
}

export function planeToRaster(plane) {
  const out = createRaster(plane.width, plane.height, 1);
  const d = plane.data;
  const o = out.data;
  for (let i = 0; i < d.length; i++) o[i] = d[i] * 255;
  return out;
}

export function planesToRaster(planes) {
  if (planes.length === 1) return planeToRaster(planes[0]);
  if (planes.length !== 3) throw new RangeError('planesToRaster takes 1 or 3 planes');
  const { width, height } = planes[0];
  const out = createRaster(width, height, 3);
  const [r, g, b] = planes.map((p) => p.data);
  const o = out.data;
  for (let i = 0, j = 0; i < r.length; i++, j += 3) {
    o[j] = r[i] * 255;
    o[j + 1] = g[i] * 255;
    o[j + 2] = b[i] * 255;
  }
  return out;
}

// RGBA (as browsers hand out ImageData) or gray to RGB. Alpha is dropped.
export function toRGB(raster) {
  const { width, height, channels, data } = raster;
  if (channels === 3) return raster;
  const out = createRaster(width, height, 3);
  const o = out.data;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const j = i * channels;
    if (channels === 1) {
      o[i * 3] = o[i * 3 + 1] = o[i * 3 + 2] = data[j];
    } else {
      o[i * 3] = data[j];
      o[i * 3 + 1] = data[j + 1];
      o[i * 3 + 2] = data[j + 2];
    }
  }
  return out;
}

// Any raster to RGBA, for canvas ImageData.
export function toRGBA(raster) {
  const { width, height, channels, data } = raster;
  const out = new Uint8ClampedArray(width * height * 4);
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const j = i * channels;
    const k = i * 4;
    if (channels === 1) {
      out[k] = out[k + 1] = out[k + 2] = data[j];
      out[k + 3] = 255;
    } else {
      out[k] = data[j];
      out[k + 1] = data[j + 1];
      out[k + 2] = data[j + 2];
      out[k + 3] = channels === 4 ? data[j + 3] : 255;
    }
  }
  return out;
}

// Box-filter downscale by an integer factor. Output pixel i averages input pixels [i*f, i*f + f).
export function downscale(raster, factor) {
  if (!Number.isInteger(factor) || factor < 1) throw new RangeError(`bad downscale factor ${factor}`);
  if (factor === 1) return raster;
  const c = raster.channels;
  const sw = raster.width;
  const w = Math.max(1, Math.floor(raster.width / factor));
  const h = Math.max(1, Math.floor(raster.height / factor));
  const fx = Math.min(factor, raster.width);
  const fy = Math.min(factor, raster.height);
  const out = createRaster(w, h, c);
  const src = raster.data;
  const acc = new Float64Array(w * c);
  const inv = 1 / (fx * fy);
  for (let y = 0; y < h; y++) {
    acc.fill(0);
    for (let dy = 0; dy < fy; dy++) {
      const row = (y * factor + dy) * sw * c;
      for (let x = 0; x < w; x++) {
        const base = row + x * factor * c;
        const a = x * c;
        for (let dx = 0; dx < fx; dx++) {
          const p = base + dx * c;
          for (let k = 0; k < c; k++) acc[a + k] += src[p + k];
        }
      }
    }
    const o = y * w * c;
    for (let i = 0; i < w * c; i++) out.data[o + i] = acc[i] * inv;
  }
  return out;
}

// Map a coordinate in a raster downscaled by `factor` back to the full-size raster, and the reverse.
export function upscaleCoord(v, factor) {
  return v * factor + (factor - 1) / 2;
}

export function downscaleCoord(v, factor) {
  return (v - (factor - 1) / 2) / factor;
}

// Rotate clockwise by quarter turns (0..3). Keeps the bilevel flag.
export function rotateRaster(raster, quarterTurns) {
  const turns = ((quarterTurns % 4) + 4) % 4;
  if (turns === 0) return raster;
  const { width: w, height: h, channels: c, data } = raster;
  const nw = turns === 2 ? w : h;
  const nh = turns === 2 ? h : w;
  const out = createRaster(nw, nh, c);
  const o = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx;
      let ny;
      if (turns === 1) {
        nx = h - 1 - y;
        ny = x;
      } else if (turns === 2) {
        nx = w - 1 - x;
        ny = h - 1 - y;
      } else {
        nx = y;
        ny = w - 1 - x;
      }
      const s = (y * w + x) * c;
      const d = (ny * nw + nx) * c;
      for (let k = 0; k < c; k++) o[d + k] = data[s + k];
    }
  }
  if (raster.bilevel) out.bilevel = true;
  return out;
}
