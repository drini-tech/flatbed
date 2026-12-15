import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlane, createRaster, downscale, rotateRaster, toGray, upscaleCoord, downscaleCoord } from '../src/raster.js';
import { gaussianBlur, gaussianKernel, sampleBilinear } from '../src/filters.js';
import { otsu, sauvola } from '../src/threshold.js';

test('gaussian kernel sums to 1 and keeps a flat image flat', () => {
  const k = gaussianKernel(2);
  assert.ok(Math.abs(k.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  const p = createPlane(30, 20, 0.4);
  const b = gaussianBlur(p, 2.5);
  for (const v of b.data) assert.ok(Math.abs(v - 0.4) < 1e-6);
});

test('gaussian blur keeps the total of an impulse away from the borders', () => {
  const p = createPlane(41, 41);
  p.data[20 * 41 + 20] = 1;
  const b = gaussianBlur(p, 1.5);
  const total = b.data.reduce((a, v) => a + v, 0);
  assert.ok(Math.abs(total - 1) < 1e-5);
  assert.ok(b.data[20 * 41 + 20] < 0.1);
});

test('bilinear sampling interpolates between pixel centres', () => {
  const p = createPlane(2, 2);
  p.data.set([0, 1, 0, 1]);
  assert.ok(Math.abs(sampleBilinear(p, 0.25, 0.5) - 0.25) < 1e-6);
  assert.equal(sampleBilinear(p, -5, 0), 0);
  assert.equal(sampleBilinear(p, 9, 9), 1);
});

test('otsu splits a two-level image between the levels', () => {
  const p = createPlane(100, 10);
  for (let i = 0; i < p.data.length; i++) p.data[i] = i % 3 === 0 ? 0.2 : 0.8;
  const t = otsu(p);
  assert.ok(t > 0.2 && t <= 0.8, `threshold ${t}`);
});

test('sauvola finds dark strokes on a strong shading gradient', () => {
  const w = 120;
  const h = 60;
  const p = createPlane(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const light = 0.35 + 0.6 * (x / w); // paper from dim to bright
      const stroke = x % 20 < 2 && y > 10 && y < 50;
      p.data[y * w + x] = stroke ? light * 0.4 : light;
    }
  }
  const ink = sauvola(p, { radius: 8 });
  let wrong = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const stroke = x % 20 < 2 && y > 10 && y < 50;
      if (ink[y * w + x] !== (stroke ? 1 : 0)) wrong++;
    }
  }
  assert.equal(wrong, 0);
});

test('downscale averages blocks and maps coordinates back', () => {
  const r = createRaster(6, 4, 1);
  for (let i = 0; i < r.data.length; i++) r.data[i] = i * 10;
  const d = downscale(r, 2);
  assert.equal(d.width, 3);
  assert.equal(d.height, 2);
  // Block (0,0): pixels 0,1,6,7 -> values 0,10,60,70 -> mean 35
  assert.equal(d.data[0], 35);
  assert.equal(upscaleCoord(0, 2), 0.5);
  assert.equal(downscaleCoord(upscaleCoord(1.25, 3), 3), 1.25);
});

test('rotation by quarter turns moves pixels and keeps the bilevel flag', () => {
  const r = createRaster(3, 2, 1);
  r.data.set([1, 2, 3, 4, 5, 6]);
  r.bilevel = true;
  const cw = rotateRaster(r, 1);
  assert.equal(cw.width, 2);
  assert.equal(cw.height, 3);
  assert.deepEqual(Array.from(cw.data), [4, 1, 5, 2, 6, 3]);
  assert.equal(cw.bilevel, true);
  assert.deepEqual(Array.from(rotateRaster(r, 2).data), [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(Array.from(rotateRaster(rotateRaster(r, 3), 1).data), Array.from(r.data));
});

test('gray conversion weights green most', () => {
  const r = createRaster(3, 1, 3);
  r.data.set([255, 0, 0, 0, 255, 0, 0, 0, 255]);
  const g = toGray(r).data;
  assert.ok(g[1] > g[0] && g[0] > g[2]);
});
