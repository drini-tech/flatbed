import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanPage, fullFrame } from '../src/pipeline.js';
import { enhance, backgroundMap } from '../src/enhance.js';
import { generateCase, truthMask } from '../src/synth.js';
import { inkScores } from '../src/metrics.js';
import { createPlane, createRaster } from '../src/raster.js';

const SIZE = { width: 900, height: 1200 };

test('background map follows smooth shading under sparse ink', () => {
  const w = 200;
  const h = 160;
  const p = createPlane(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const shade = 0.5 + 0.4 * (x / w);
      p.data[y * w + x] = (x * 7 + y * 3) % 23 === 0 ? 0.1 : shade;
    }
  }
  const bg = backgroundMap(p).data;
  for (const x of [20, 100, 180]) {
    const expected = 0.5 + 0.4 * (x / w);
    assert.ok(Math.abs(bg[80 * w + x] - expected) < 0.05, `x=${x}: ${bg[80 * w + x]} vs ${expected}`);
  }
});

test('color cleanup turns shaded, tinted paper white and keeps ink dark', () => {
  const w = 160;
  const h = 120;
  const r = createRaster(w, h, 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const light = 0.55 + 0.35 * (y / h);
      const ink = x % 16 < 2 && y > 20 && y < 100;
      const base = ink ? [0.1, 0.1, 0.12] : [0.95, 0.9, 0.8]; // yellowish paper
      for (let k = 0; k < 3; k++) r.data[(y * w + x) * 3 + k] = 255 * base[k] * light;
    }
  }
  const out = enhance(r, 'color');
  const px = (x, y) => Array.from(out.data.subarray((y * w + x) * 3, (y * w + x) * 3 + 3));
  for (const v of px(8, 10).concat(px(8, 110))) assert.ok(v >= 245, `paper ${v}`);
  for (const v of px(0, 60)) assert.ok(v <= 40, `ink ${v}`);
});

test('scanning a generated photo with its true corners gives the page ratio and clean ink', () => {
  for (const index of [1, 2, 3]) {
    const { image, truth, page } = generateCase(11, { ...SIZE, index });
    const out = scanPage(image, { corners: truth.corners, mode: 'bw', paper: 'none' });
    assert.ok(Math.abs(out.ratio / truth.ratio - 1) < 1e-6, `ratio ${out.ratio} vs ${truth.ratio}`);
    assert.ok(Math.abs(out.image.width / out.image.height / truth.ratio - 1) < 0.01);
    assert.equal(out.image.bilevel, true);
    const scores = inkScores(out.image, truthMask(page), page.width, page.height);
    assert.ok(scores.f1 > 0.9, `case ${index}: ink F1 ${scores.f1.toFixed(3)} (P ${scores.precision.toFixed(3)} R ${scores.recall.toFixed(3)})`);
  }
});

test('scanning detects the page on its own and snaps A4 and Letter', () => {
  let snapped = 0;
  for (const index of [1, 2, 3, 4, 5, 6]) {
    const { image, truth } = generateCase(12, { ...SIZE, index });
    const out = scanPage(image, { mode: 'gray' });
    assert.equal(out.found, true);
    assert.equal(out.image.channels, 1);
    if (truth.pageKind === 'A4' || truth.pageKind === 'Letter') {
      assert.equal(out.paper?.name, truth.pageKind, `case ${index}: measured ratio ${out.measuredRatio}`);
      snapped++;
    }
  }
  assert.ok(snapped >= 2);
});

test('without a page the whole photo is used', () => {
  const r = createRaster(120, 90, 3, 128);
  const out = scanPage(r, { mode: 'none', paper: 'none' });
  assert.equal(out.found, false);
  assert.deepEqual(out.corners, fullFrame(120, 90));
  assert.equal(out.image.width, 120);
  assert.equal(out.image.height, 90);
  assert.equal(out.image.data[0], 128);
});

test('bad options are rejected', () => {
  const r = createRaster(10, 10, 3, 100);
  assert.throws(() => scanPage(r, { mode: 'sepia' }), /unknown mode/);
  assert.throws(() => scanPage(r, { paper: 'B5' }), /unknown paper/);
  assert.throws(() => scanPage(r, { corners: [{ x: 0, y: 0 }] }), /four points/);
});
