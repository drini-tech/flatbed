import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyHomography,
  convexHull,
  fitLine,
  homographyFromPoints,
  intersectLines,
  invert3,
  isConvexQuad,
  lineDistance,
  maxAreaQuad,
  multiply3,
  orderCorners,
  polygonArea,
  simplifyPolygon,
} from '../src/geometry.js';
import { estimateAspect, sideRatio, snapPaper } from '../src/aspect.js';
import { makePose, pageCorners } from '../src/camera.js';
import { replaceBorder, warpPerspective } from '../src/warp.js';
import { createRaster } from '../src/raster.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

test('homography maps the four points exactly and inverts', () => {
  const src = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 140 }, { x: 0, y: 140 }];
  const dst = [{ x: 31.5, y: 12 }, { x: 410, y: 40.25 }, { x: 380, y: 590 }, { x: 10, y: 500 }];
  const H = homographyFromPoints(src, dst);
  for (let i = 0; i < 4; i++) {
    const p = applyHomography(H, src[i]);
    near(p.x, dst[i].x, 1e-9);
    near(p.y, dst[i].y, 1e-9);
  }
  const Hi = invert3(H);
  const q = applyHomography(Hi, applyHomography(H, { x: 37, y: 91 }));
  near(q.x, 37, 1e-9);
  near(q.y, 91, 1e-9);
  const I = multiply3(H, Hi).map((v) => v / multiply3(H, Hi)[8]);
  [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => near(I[i], v, 1e-9));
});

test('homography of collinear points is rejected', () => {
  const src = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }];
  const dst = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  assert.equal(homographyFromPoints(src, dst), null);
});

test('convex hull contains every point and simplifies to the rectangle', () => {
  const pts = [];
  for (let i = 0; i < 500; i++) pts.push({ x: (i * 37) % 101, y: (i * 53) % 67 });
  pts.push({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 66 }, { x: 0, y: 66 });
  const hull = convexHull(pts);
  assert.equal(polygonArea(hull), 100 * 66);
  const quad = maxAreaQuad(simplifyPolygon(hull, 24));
  assert.equal(polygonArea(quad), 100 * 66);
  assert.ok(isConvexQuad(quad));
});

test('corners are ordered top-left, top-right, bottom-right, bottom-left', () => {
  const pts = [{ x: 90, y: 110 }, { x: 10, y: 5 }, { x: 5, y: 100 }, { x: 100, y: 12 }];
  assert.deepEqual(orderCorners(pts), [{ x: 10, y: 5 }, { x: 100, y: 12 }, { x: 90, y: 110 }, { x: 5, y: 100 }]);
});

test('line fit and intersection recover a corner', () => {
  const a = [];
  const b = [];
  for (let t = 0; t < 50; t++) {
    a.push({ x: 10 + t * 2, y: 20 + t * 0.5 + (t % 2 ? 0.05 : -0.05) });
    b.push({ x: 10 - t * 0.3, y: 20 + t * 2 });
  }
  const la = fitLine(a);
  const lb = fitLine(b);
  near(Math.abs(lineDistance(la, { x: 50, y: 30 })), 0, 0.06);
  const p = intersectLines(la, lb);
  near(p.x, 10, 0.05);
  near(p.y, 20, 0.05);
});

test('aspect ratio from a tilted photo matches the page, not the side lengths', () => {
  const cases = [
    { yaw: 25, pitch: -20, roll: 8, focal: 1200 },
    { yaw: -30, pitch: 15, roll: -12, focal: 900 },
    { yaw: 10, pitch: 35, roll: 3, focal: 1500 },
    { yaw: -5, pitch: -30, roll: 20, focal: 1000 },
  ];
  for (const c of cases) {
    const pose = makePose({ ...c, distance: 520, imageWidth: 1500, imageHeight: 2000, tx: 15, ty: -25 });
    const corners = pageCorners(pose, 210, 297);
    const est = estimateAspect(corners, 1500, 2000);
    near(est.ratio, 210 / 297, 1e-6, `ratio for ${JSON.stringify(c)}`);
    near(est.focal, c.focal, 1e-3, 'focal');
    assert.equal(est.method, 'camera');
    // The naive estimate is visibly off for these poses.
    assert.ok(Math.abs(sideRatio(corners) / (210 / 297) - 1) > 0.01);
  }
});

test('aspect ratio of a head-on photo falls back to a default focal length and stays right', () => {
  const pose = makePose({ distance: 600, focal: 1100, imageWidth: 1200, imageHeight: 1600, roll: 7 });
  const corners = pageCorners(pose, 80, 190);
  const est = estimateAspect(corners, 1200, 1600);
  near(est.ratio, 80 / 190, 1e-9);
});

test('paper snapping takes A4 and Letter in either orientation and leaves odd sizes alone', () => {
  assert.equal(snapPaper(0.7071 * 1.01).name, 'A4');
  assert.equal(snapPaper(215.9 / 279.4).name, 'Letter');
  const land = snapPaper(297 / 210 * 0.995);
  assert.equal(land.name, 'A4');
  assert.equal(land.widthMm, 297);
  assert.equal(snapPaper(80 / 190), null);
});

test('warping with the identity homography copies the image and drops alpha', () => {
  const src = createRaster(5, 4, 4);
  for (let i = 0; i < src.data.length; i++) src.data[i] = (i * 13) % 256;
  const out = warpPerspective(src, [1, 0, 0, 0, 1, 0, 0, 0, 1], 5, 4);
  assert.equal(out.channels, 3);
  for (let i = 0; i < 20; i++) {
    for (let k = 0; k < 3; k++) assert.equal(out.data[i * 3 + k], src.data[i * 4 + k]);
  }
});

test('warping a half-pixel shift averages neighbours and fills outside', () => {
  const src = createRaster(4, 1, 1);
  src.data.set([0, 100, 200, 250]);
  const out = warpPerspective(src, [1, 0, 0.5, 0, 1, 0, 0, 0, 1], 5, 1, { fill: 7 });
  assert.deepEqual(Array.from(out.data), [50, 150, 225, 250, 7]);
});

test('replacing the border copies the nearest inner pixels', () => {
  const r = createRaster(6, 6, 1);
  for (let i = 0; i < 36; i++) r.data[i] = i;
  replaceBorder(r, 1);
  assert.deepEqual(Array.from(r.data.subarray(0, 6)), [7, 7, 8, 9, 10, 10]);
  assert.deepEqual(Array.from(r.data.subarray(12, 18)), [13, 13, 14, 15, 16, 16]);
  assert.deepEqual(Array.from(r.data.subarray(30, 36)), [25, 25, 26, 27, 28, 28]);
});
