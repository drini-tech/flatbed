import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPage } from '../src/detect.js';
import { generateCase } from '../src/synth.js';
import { cornerError } from '../src/metrics.js';
import { createRaster } from '../src/raster.js';
import { labelComponents } from '../src/components.js';

const SIZE = { width: 600, height: 800 };

test('connected components are counted and measured', () => {
  // Two blobs and one diagonal pair that is not 4-connected.
  const w = 8;
  const h = 5;
  const rows = ['11000000', '11000110', '00000110', '00100000', '00010000'];
  const mask = new Uint8Array(w * h);
  rows.forEach((r, y) => [...r].forEach((c, x) => (mask[y * w + x] = Number(c))));
  const { components } = labelComponents(mask, w, h);
  assert.deepEqual(components.map((c) => c.area).sort(), [1, 1, 4, 4]);
  const big = components.find((c) => c.minX === 5);
  assert.deepEqual([big.minX, big.maxX, big.minY, big.maxY], [5, 6, 1, 2]);
});

test('U-shaped region merges into one component', () => {
  const w = 5;
  const rows = ['10001', '10001', '11111'];
  const mask = new Uint8Array(w * rows.length);
  rows.forEach((r, y) => [...r].forEach((c, x) => (mask[y * w + x] = Number(c))));
  assert.equal(labelComponents(mask, w, rows.length).components.length, 1);
});

test('finds the page in easy photos to within half a pixel', () => {
  for (let index = 1; index <= 10; index++) {
    const { image, truth } = generateCase(42, { ...SIZE, index });
    const found = detectPage(image);
    assert.ok(found.corners, `case ${index}: nothing found`);
    const err = cornerError(found.corners, truth.corners);
    assert.ok(err.max < 0.5, `case ${index}: corner error ${err.max.toFixed(2)} px`);
    assert.equal(err.rotation, 0, `case ${index}: corners start at a different corner`);
    assert.ok(found.confidence > 0.5, `case ${index}: confidence ${found.confidence}`);
  }
});

test('the fine fit beats the coarse region on every corner it refines', () => {
  const { image, truth } = generateCase(5, { ...SIZE, index: 3 });
  const found = detectPage(image);
  assert.deepEqual(found.refined, [true, true, true, true]);
  assert.ok(cornerError(found.corners, truth.corners).max < cornerError(found.coarse, truth.corners).max);
});

test('a flat gray photo has no page', () => {
  const r = createRaster(300, 400, 3, 128);
  const found = detectPage(r);
  assert.equal(found.corners, null);
  assert.equal(found.confidence, 0);
});
