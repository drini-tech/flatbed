// Global and local thresholds on planes (values 0..1).

// Otsu's method. Returns t such that `value >= t` is the bright class.
export function otsu(plane, bins = 256) {
  const hist = new Float64Array(bins);
  const d = plane.data;
  for (let i = 0; i < d.length; i++) {
    let b = Math.floor(d[i] * bins);
    if (b < 0) b = 0;
    else if (b >= bins) b = bins - 1;
    hist[b]++;
  }
  const total = d.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];

  let wB = 0;
  let sumB = 0;
  let best = -1;
  let bestT = 0;
  for (let t = 0; t < bins - 1; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return (bestT + 1) / bins;
}

// Sauvola's local threshold: ink where value < mean * (1 + k * (std / range - 1)) over a (2r+1)^2 window.
// Returns a Uint8Array with 1 for ink (dark) and 0 for paper.
export function sauvola(plane, { radius = 15, k = 0.2, range = 0.5 } = {}) {
  const { width: w, height: h, data } = plane;
  const W1 = w + 1;
  const sum = new Float64Array(W1 * (h + 1));
  const sq = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0;
    let rq = 0;
    for (let x = 0; x < w; x++) {
      const v = data[y * w + x];
      rs += v;
      rq += v * v;
      const i = (y + 1) * W1 + x + 1;
      sum[i] = sum[i - W1] + rs;
      sq[i] = sq[i - W1] + rq;
    }
  }
  const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w, x + radius + 1);
      const n = (x1 - x0) * (y1 - y0);
      const a = y0 * W1 + x0;
      const b = y0 * W1 + x1;
      const c = y1 * W1 + x0;
      const d = y1 * W1 + x1;
      const s = sum[d] - sum[b] - sum[c] + sum[a];
      const q = sq[d] - sq[b] - sq[c] + sq[a];
      const mean = s / n;
      const std = Math.sqrt(Math.max(0, q / n - mean * mean));
      const t = mean * (1 + k * (std / range - 1));
      ink[y * w + x] = data[y * w + x] < t ? 1 : 0;
    }
  }
  return ink;
}
