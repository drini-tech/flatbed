// Run the pipeline over generated photos and score it against their known answers.
//
// Per photo: detection corner error (pixels and share of the photo diagonal), error of the page ratio measured from
// the detected corners, black-and-white ink precision/recall/F1 scanned with the true corners (so cleanup is
// scored on its own), and time. A photo passes when every detected corner is within 0.5% of the photo diagonal.

import { generateCase, truthMask } from './synth.js';
import { detectPage } from './detect.js';
import { scanPage } from './pipeline.js';
import { estimateAspect } from './aspect.js';
import { cornerError, inkScores, percentile } from './metrics.js';

export const PASS_SHARE = 0.005;

const now = () => (globalThis.performance ? performance.now() : Date.now());

export function benchCase(seed, index, { set, width, height }) {
  const t0 = now();
  const { image, truth, page } = generateCase(seed, { set, index, width, height });
  const t1 = now();
  const det = detectPage(image);
  const t2 = now();
  const diag = Math.hypot(width, height);
  const row = {
    set,
    index,
    pageKind: truth.pageKind,
    background: truth.background,
    found: !!det.corners,
    confidence: det.confidence,
    cornerMax: Infinity,
    cornerMean: Infinity,
    ratioError: null,
    pass: false,
    msGenerate: t1 - t0,
    msDetect: t2 - t1,
  };
  if (det.corners) {
    const err = cornerError(det.corners, truth.corners);
    row.cornerMax = err.max;
    row.cornerMean = err.mean;
    row.pass = err.max <= PASS_SHARE * diag;
    let ratio = estimateAspect(det.corners, width, height).ratio;
    if (err.rotation % 2 === 1) ratio = 1 / ratio;
    row.ratioError = Math.abs(ratio / truth.ratio - 1);
  }
  const t3 = now();
  const bw = scanPage(image, { corners: truth.corners, mode: 'bw', paper: 'none' });
  const t4 = now();
  const ink = inkScores(bw.image, truthMask(page), page.width, page.height);
  row.inkPrecision = ink.precision;
  row.inkRecall = ink.recall;
  row.inkF1 = ink.f1;
  row.msScan = t4 - t3;
  return row;
}

export function summarize(rows) {
  const n = rows.length;
  const found = rows.filter((r) => r.found);
  const pick = (key, list = rows) => list.map((r) => r[key]).filter((v) => v !== null && Number.isFinite(v));
  return {
    photos: n,
    found: found.length,
    passed: rows.filter((r) => r.pass).length,
    cornerMaxMedian: percentile(pick('cornerMax', found), 50),
    cornerMaxP95: percentile(rows.map((r) => r.cornerMax), 95),
    ratioErrorMedian: percentile(pick('ratioError', rows.filter((r) => r.pass)), 50),
    ratioErrorP95: percentile(pick('ratioError', rows.filter((r) => r.pass)), 95),
    inkF1Median: percentile(pick('inkF1'), 50),
    inkF1Min: Math.min(...pick('inkF1')),
    msDetectMean: pick('msDetect').reduce((a, b) => a + b, 0) / n,
    msScanMean: pick('msScan').reduce((a, b) => a + b, 0) / n,
  };
}

export function runBench({ seed = 1, count = 40, sets = ['easy', 'hard'], width = 1500, height = 2000, onRow } = {}) {
  const rows = [];
  const summary = {};
  for (const set of sets) {
    const setRows = [];
    for (let index = 1; index <= count; index++) {
      const row = benchCase(seed, index, { set, width, height });
      setRows.push(row);
      if (onRow) onRow(row);
    }
    rows.push(...setRows);
    summary[set] = summarize(setRows);
  }
  return { settings: { seed, count, sets, width, height, passShare: PASS_SHARE }, summary, rows };
}

export function formatSummary({ settings, summary }) {
  const diag = Math.hypot(settings.width, settings.height);
  const lines = [
    `Generated photos ${settings.width}x${settings.height}, seed ${settings.seed}, ${settings.count} per set. ` +
      `Pass: every corner within ${(settings.passShare * 100).toFixed(1)}% of the diagonal (${(settings.passShare * diag).toFixed(1)} px).`,
    '',
    'set   | found | passed | corner err median / p95 (px) | ratio err median / p95 | ink F1 median / min | detect ms | scan ms',
    '------|-------|--------|------------------------------|------------------------|---------------------|-----------|--------',
  ];
  const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
  const pct = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : 'n/a');
  for (const [set, s] of Object.entries(summary)) {
    lines.push(
      `${set.padEnd(5)} | ${String(s.found).padStart(5)} | ${String(s.passed).padStart(3)}/${String(s.photos).padEnd(3)}| ` +
        `${fmt(s.cornerMaxMedian)} / ${fmt(s.cornerMaxP95)}`.padEnd(29) +
        `| ${pct(s.ratioErrorMedian)} / ${pct(s.ratioErrorP95)}`.padEnd(25) +
        `| ${fmt(s.inkF1Median, 3)} / ${fmt(s.inkF1Min, 3)}`.padEnd(22) +
        `| ${fmt(s.msDetectMean, 0).padStart(9)} | ${fmt(s.msScanMean, 0).padStart(7)}`,
    );
  }
  return lines.join('\n');
}
