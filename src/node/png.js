// PNG decoder and encoder for Node (uses node:zlib for the deflate streams).
// Decodes every non-interlaced PNG (all colour types and bit depths) to 8-bit RGBA.
// Ancillary chunks other than tRNS (gamma, ICC profiles, text) are ignored.

import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isPng(bytes) {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return false;
  return true;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

export function decodePng(input) {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isPng(u8)) throw new Error('not a PNG file');
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let off = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idat = [];
  let ended = false;
  while (off + 12 <= u8.length) {
    const len = view.getUint32(off);
    if (off + 12 + len > u8.length) throw new Error('truncated PNG chunk');
    const type = String.fromCharCode(u8[off + 4], u8[off + 5], u8[off + 6], u8[off + 7]);
    const body = u8.subarray(off + 8, off + 8 + len);
    const crc = view.getUint32(off + 8 + len);
    if (crc32(u8.subarray(off + 4, off + 8 + len)) !== crc) throw new Error(`bad CRC in ${type} chunk`);
    if (type === 'IHDR') {
      const d = new DataView(body.buffer, body.byteOffset, body.byteLength);
      header = {
        width: d.getUint32(0),
        height: d.getUint32(4),
        bitDepth: body[8],
        colorType: body[9],
        compression: body[10],
        filter: body[11],
        interlace: body[12],
      };
    } else if (type === 'PLTE') {
      palette = body.slice();
    } else if (type === 'tRNS') {
      trns = body.slice();
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      ended = true;
      break;
    }
    off += 12 + len;
  }
  if (!header) throw new Error('PNG has no IHDR chunk');
  if (!ended) throw new Error('PNG has no IEND chunk');
  const { width, height, bitDepth, colorType, interlace } = header;
  if (!(colorType in CHANNELS) || !DEPTHS[colorType].includes(bitDepth)) {
    throw new Error(`unsupported PNG colour type ${colorType} with bit depth ${bitDepth}`);
  }
  if (header.compression !== 0 || header.filter !== 0) throw new Error('unknown PNG compression or filter method');
  if (interlace !== 0) throw new Error('interlaced PNG is not supported yet');
  if (width < 1 || height < 1) throw new Error('PNG has an empty size');
  if (colorType === 3 && !palette) throw new Error('palette PNG without a PLTE chunk');

  const channels = CHANNELS[colorType];
  const bitsPerPixel = channels * bitDepth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const raw = inflateSync(concat(idat));
  if (raw.length < (stride + 1) * height) throw new Error('PNG image data is too short');

  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    unfilter(filter, line, cur, prev, bpp);
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const maxSample = (1 << bitDepth) - 1;
  const sample = (row, index) => {
    if (bitDepth === 8) return row[index];
    if (bitDepth === 16) return (row[index * 2] << 8) | row[index * 2 + 1];
    const bit = index * bitDepth;
    return (row[bit >> 3] >> (8 - bitDepth - (bit & 7))) & maxSample;
  };
  const to8 = (v) => (bitDepth === 16 ? v >> 8 : bitDepth === 8 ? v : Math.round((v * 255) / maxSample));
  const key = trns && colorType !== 3 ? trnsKey(trns, colorType) : null;

  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 3) {
        const idx = sample(row, x);
        if (idx * 3 + 2 >= palette.length) throw new Error('palette index out of range');
        out[o] = palette[idx * 3];
        out[o + 1] = palette[idx * 3 + 1];
        out[o + 2] = palette[idx * 3 + 2];
        out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      } else if (colorType === 0 || colorType === 4) {
        const g = sample(row, x * channels);
        out[o] = out[o + 1] = out[o + 2] = to8(g);
        if (colorType === 4) out[o + 3] = to8(sample(row, x * channels + 1));
        else out[o + 3] = key && g === key[0] ? 0 : 255;
      } else {
        const r = sample(row, x * channels);
        const g = sample(row, x * channels + 1);
        const b = sample(row, x * channels + 2);
        out[o] = to8(r);
        out[o + 1] = to8(g);
        out[o + 2] = to8(b);
        if (colorType === 6) out[o + 3] = to8(sample(row, x * channels + 3));
        else out[o + 3] = key && r === key[0] && g === key[1] && b === key[2] ? 0 : 255;
      }
    }
  }
  return { width, height, channels: 4, data: out };
}

function trnsKey(trns, colorType) {
  const d = new DataView(trns.buffer, trns.byteOffset, trns.byteLength);
  if (colorType === 0 && trns.length >= 2) return [d.getUint16(0)];
  if (colorType === 2 && trns.length >= 6) return [d.getUint16(0), d.getUint16(2), d.getUint16(4)];
  return null;
}

function unfilter(filter, line, cur, prev, bpp) {
  const n = line.length;
  switch (filter) {
    case 0:
      cur.set(line);
      break;
    case 1:
      for (let i = 0; i < n; i++) cur[i] = line[i] + (i >= bpp ? cur[i - bpp] : 0);
      break;
    case 2:
      for (let i = 0; i < n; i++) cur[i] = line[i] + (prev ? prev[i] : 0);
      break;
    case 3:
      for (let i = 0; i < n; i++) {
        const left = i >= bpp ? cur[i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        cur[i] = line[i] + ((left + up) >> 1);
      }
      break;
    case 4:
      for (let i = 0; i < n; i++) {
        const left = i >= bpp ? cur[i - bpp] : 0;
        const up = prev ? prev[i] : 0;
        const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;
        cur[i] = line[i] + paeth(left, up, upLeft);
      }
      break;
    default:
      throw new Error(`unknown PNG filter type ${filter}`);
  }
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Encode a raster (1, 3 or 4 channels, 8 bits). By default each row gets the filter with the smallest sum of
// absolute differences; pass { filter: 0..4 } to force one (used by the tests).
export function encodePng(raster, { filter = null, level = 6 } = {}) {
  const { width, height, channels, data } = raster;
  const colorType = { 1: 0, 3: 2, 4: 6 }[channels];
  if (colorType === undefined) throw new Error(`cannot encode a ${channels}-channel raster as PNG`);
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  const candidates = filter === null ? [0, 1, 2, 3, 4] : [filter];
  const trial = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;
    let bestType = candidates[0];
    let bestScore = Infinity;
    for (const type of candidates) {
      applyFilter(type, cur, prev, channels, trial);
      let score = 0;
      for (let i = 0; i < stride; i++) score += trial[i] < 128 ? trial[i] : 256 - trial[i];
      if (score < bestScore) {
        bestScore = score;
        bestType = type;
        best.set(trial);
      }
    }
    raw[y * (stride + 1)] = bestType;
    raw.set(best, y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return concat([
    new Uint8Array(SIGNATURE),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

function applyFilter(type, cur, prev, bpp, out) {
  const n = cur.length;
  for (let i = 0; i < n; i++) {
    const left = i >= bpp ? cur[i - bpp] : 0;
    const up = prev ? prev[i] : 0;
    const upLeft = prev && i >= bpp ? prev[i - bpp] : 0;
    let p;
    if (type === 0) p = 0;
    else if (type === 1) p = left;
    else if (type === 2) p = up;
    else if (type === 3) p = (left + up) >> 1;
    else p = paeth(left, up, upLeft);
    out[i] = (cur[i] - p) & 0xff;
  }
}

function chunk(type, body) {
  const out = new Uint8Array(12 + body.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
