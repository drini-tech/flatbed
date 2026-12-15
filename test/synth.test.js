import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCase, truthMask } from '../src/synth.js';
import { cornerError, inkScores, percentile } from '../src/metrics.js';
import { toGray } from '../src/raster.js';
import { sampleBilinear } from '../src/filters.js';

const SIZE = { width: 480, height: 640 };

test('the same seed gives the same photo, another seed a different one', () => {
  const a = generateCase(7, SIZE);
  const b = generateCase(7, SIZE);
  const c = generateCase(8, SIZE);
  assert.deepEqual(a.image.data, b.image.data);
  assert.deepEqual(a.truth, b.truth);
  assert.notDeepEqual(a.image.data, c.image.data);
});

test('page corners lie inside the photo and the ratio is the page ratio', () => {
  for (const set of ['easy', 'hard']) {
    for (let seed = 1; seed <= 6; seed++) {
      const { truth, page } = generateCase(seed, { ...SIZE, set });
      assert.equal(truth.corners.length, 4);
      for (const p of truth.corners) {
        assert.ok(p.x > 0 && p.y > 0 && p.x < SIZE.width - 1 && p.y < SIZE.height - 1, JSON.stringify(p));
      }
      assert.equal(truth.ratio, page.width / page.height);
      assert.equal(truth.set, set);
    }
  }
});

test('on the easy set the page is brighter just inside its edges than just outside', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const { image, truth } = generateCase(seed, SIZE);
    const gray = toGray(image);
    const c = truth.corners;
    let inside = 0;
    let outside = 0;
    for (let i = 0; i < 4; i++) {
      const a = c[i];
      const b = c[(i + 1) % 4];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const nx = -(b.y - a.y) / len; // inward normal for clockwise corners
      const ny = (b.x - a.x) / len;
      for (let t = 0.2; t <= 0.8; t += 0.1) {
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        inside += sampleBilinear(gray, x + nx * 4, y + ny * 4);
        outside += sampleBilinear(gray, x - nx * 4, y - ny * 4);
      }
    }
    assert.ok(inside > outside * 1.3, `seed ${seed}: inside ${inside.toFixed(2)} outside ${outside.toFixed(2)}`);
  }
});

test('the truth mask has ink and paper', () => {
  const { page } = generateCase(3, SIZE);
  const mask = truthMask(page);
  let ink = 0;
  for (const v of mask) if (v === 1) ink++;
  const share = ink / mask.length;
  assert.ok(share > 0.01 && share < 0.3, `ink share ${share}`);
});

test('corner error ignores which corner is called top-left', () => {
  const t = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const f = [t[1], t[2], t[3], { x: 0, y: 0.5 }];
  const e = cornerError(f, t);
  assert.equal(e.max, 0.5);
  assert.equal(e.rotation, 3);
});

test('ink scores are perfect for the mask itself and fall for an empty scan', () => {
  const w = 40;
  const h = 30;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = i % 7 === 0 ? 1 : 0;
  const bw = { width: w, height: h, channels: 1, data: new Uint8ClampedArray(w * h).fill(255) };
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1) bw.data[i] = 0;
  assert.equal(inkScores(bw, mask, w, h).f1, 1);
  bw.data.fill(255);
  const empty = inkScores(bw, mask, w, h);
  assert.equal(empty.recall, 0);
});

test('percentile picks the nearest rank', () => {
  assert.equal(percentile([5, 1, 4, 2, 3], 50), 3);
  assert.equal(percentile([5, 1, 4, 2, 3], 100), 5);
  assert.ok(Number.isNaN(percentile([], 50)));
});
