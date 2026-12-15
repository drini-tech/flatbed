// A pinhole camera looking at a flat page. Used to generate test photos and by the tests of the aspect estimate.
//
// Page coordinates are millimetres with the origin at the page centre, x to the right and y down the page.
// The camera looks along +z; image x goes right and image y goes down; the principal point is the image centre.

export function rotationMatrix(yawDeg, pitchDeg, rollDeg) {
  const rad = Math.PI / 180;
  const [a, b, c] = [yawDeg * rad, pitchDeg * rad, rollDeg * rad];
  const Ry = [Math.cos(a), 0, Math.sin(a), 0, 1, 0, -Math.sin(a), 0, Math.cos(a)];
  const Rx = [1, 0, 0, 0, Math.cos(b), -Math.sin(b), 0, Math.sin(b), Math.cos(b)];
  const Rz = [Math.cos(c), -Math.sin(c), 0, Math.sin(c), Math.cos(c), 0, 0, 0, 1];
  return mul(Rz, mul(Rx, Ry));
}

function mul(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return out;
}

// pose: { R, tx, ty, distance, focal, cx, cy }. Returns the image point and its depth.
export function project(pose, X, Y) {
  const { R, tx, ty, distance, focal, cx, cy } = pose;
  const px = R[0] * X + R[1] * Y + tx;
  const py = R[3] * X + R[4] * Y + ty;
  const pz = R[6] * X + R[7] * Y + distance;
  return { x: (focal * px) / pz + cx, y: (focal * py) / pz + cy, z: pz };
}

// Corners of a widthMm x heightMm page as [top-left, top-right, bottom-right, bottom-left] in image pixels.
export function pageCorners(pose, widthMm, heightMm) {
  const w = widthMm / 2;
  const h = heightMm / 2;
  return [project(pose, -w, -h), project(pose, w, -h), project(pose, w, h), project(pose, -w, h)];
}

export function makePose({ yaw = 0, pitch = 0, roll = 0, distance, focal, tx = 0, ty = 0, imageWidth, imageHeight }) {
  return {
    R: rotationMatrix(yaw, pitch, roll),
    tx,
    ty,
    distance,
    focal,
    cx: (imageWidth - 1) / 2,
    cy: (imageHeight - 1) / 2,
  };
}
