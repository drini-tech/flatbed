#!/usr/bin/env node
// Flatbed command line. Run `node bin/flatbed.js help` for usage.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { deflateSync } from 'node:zlib';

import { decodePng, encodePng, isPng } from '../src/node/png.js';
import { scanPage } from '../src/pipeline.js';
import { detectPage } from '../src/detect.js';
import { buildPdf, pageFromScan, DEFAULT_DPI } from '../src/pdf.js';
import { generateCase, pageRaster, SETS } from '../src/synth.js';
import { runBench, formatSummary } from '../src/bench.js';
import { MODES } from '../src/enhance.js';

const USAGE = `Flatbed: turn photos of paper into flat, clean scans.

  flatbed scan <photo.png>... -o <out.pdf | out.png> [--mode color|gray|bw|none] [--paper auto|none]
               [--corners x1,y1,x2,y2,x3,y3,x4,y4] [--dpi ${DEFAULT_DPI}]
      Several photos make a multi-page PDF. A .png output takes one photo.
  flatbed detect <photo.png>
      Print the page corners and the detection confidence as JSON.
  flatbed gen --out <dir> [--count 5] [--seed 1] [--set easy|hard] [--size 1500x2000]
      Write generated photos (<name>.png), the flat page (<name>-page.png) and the answers (<name>.json).
  flatbed bench [--count 40] [--seed 1] [--set easy|hard|both] [--size 1500x2000] [--report <file.json>]
      Score detection, the page ratio and black-and-white cleanup on generated photos.
  flatbed serve [--port 8080] [--host 127.0.0.1]
      Start the web app.

Photos are read as PNG on the command line; the web app also takes JPEG (the browser decodes it).`;

function fail(message) {
  process.stderr.write(`flatbed: ${message}\n`);
  process.exit(2);
}

function readPhoto(path) {
  let bytes;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    fail(`cannot read ${path}: ${err.code ?? err.message}`);
  }
  if (!isPng(bytes)) fail(`${path} is not a PNG file (the command line reads PNG; the web app also takes JPEG)`);
  try {
    return decodePng(bytes);
  } catch (err) {
    fail(`${path}: ${err.message}`);
  }
}

function parseSize(text) {
  const m = /^(\d+)x(\d+)$/.exec(text ?? '');
  if (!m) fail(`--size must look like 1500x2000 (got "${text}")`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function parseCount(text, name) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1) fail(`--${name} must be a positive whole number (got "${text}")`);
  return n;
}

function parseCorners(text) {
  const v = text.split(',').map(Number);
  if (v.length !== 8 || v.some((x) => !Number.isFinite(x))) fail('--corners needs eight numbers: x1,y1,x2,y2,x3,y3,x4,y4');
  return [0, 2, 4, 6].map((i) => ({ x: v[i], y: v[i + 1] }));
}

const deflate = (bytes) => deflateSync(bytes, { level: 9 });

async function cmdScan(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      mode: { type: 'string', default: 'color' },
      paper: { type: 'string', default: 'auto' },
      corners: { type: 'string' },
      dpi: { type: 'string', default: String(DEFAULT_DPI) },
    },
  });
  if (!positionals.length) fail('scan needs at least one photo');
  if (!values.out) fail('scan needs -o <out.pdf | out.png>');
  if (!MODES.includes(values.mode)) fail(`--mode must be one of ${MODES.join(', ')}`);
  if (!['auto', 'none'].includes(values.paper)) fail('--paper must be auto or none');
  const dpi = parseCount(values.dpi, 'dpi');
  const corners = values.corners ? parseCorners(values.corners) : null;
  if (corners && positionals.length > 1) fail('--corners applies to a single photo');
  const outExt = extname(values.out).toLowerCase();
  if (outExt !== '.pdf' && outExt !== '.png') fail('the output must end in .pdf or .png');
  if (outExt === '.png' && positionals.length > 1) fail('a .png output takes one photo; use .pdf for several');

  const pages = [];
  for (const path of positionals) {
    const photo = readPhoto(path);
    const result = scanPage(photo, { mode: values.mode, paper: values.paper, corners });
    const where = result.found ? `page found (confidence ${result.confidence.toFixed(2)})` : 'no page found, kept the whole photo';
    const paper = result.paper ? `, ${result.paper.name}` : '';
    process.stderr.write(
      `${basename(path)}: ${where}, ${result.image.width}x${result.image.height}${paper}, ${result.timings.total.toFixed(0)} ms\n`,
    );
    pages.push(pageFromScan(result, { dpi }));
  }
  if (outExt === '.png') {
    writeFileSync(values.out, encodePng(pages[0].image));
  } else {
    writeFileSync(values.out, await buildPdf(pages, { deflate }));
  }
  process.stderr.write(`wrote ${values.out}\n`);
}

function cmdDetect(argv) {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true, options: {} });
  if (positionals.length !== 1) fail('detect takes one photo');
  const photo = readPhoto(positionals[0]);
  const d = detectPage(photo);
  const round = (p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 });
  const out = {
    width: photo.width,
    height: photo.height,
    corners: d.corners ? d.corners.map(round) : null,
    confidence: Math.round(d.confidence * 1000) / 1000,
  };
  if (d.reason) out.reason = d.reason;
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

function cmdGen(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      count: { type: 'string', default: '5' },
      seed: { type: 'string', default: '1' },
      set: { type: 'string', default: 'easy' },
      size: { type: 'string', default: '1500x2000' },
    },
  });
  if (!values.out) fail('gen needs --out <dir>');
  if (!SETS.includes(values.set)) fail(`--set must be ${SETS.join(' or ')}`);
  const count = parseCount(values.count, 'count');
  const seed = parseCount(values.seed, 'seed');
  const size = parseSize(values.size);
  mkdirSync(values.out, { recursive: true });
  for (let index = 1; index <= count; index++) {
    const { image, truth, page } = generateCase(seed, { ...size, set: values.set, index });
    const name = `${values.set}-${seed}-${String(index).padStart(3, '0')}`;
    writeFileSync(join(values.out, `${name}.png`), encodePng(image));
    writeFileSync(join(values.out, `${name}-page.png`), encodePng(pageRaster(page)));
    writeFileSync(join(values.out, `${name}.json`), `${JSON.stringify(truth, null, 2)}\n`);
    process.stderr.write(`${name}: ${truth.pageKind} on ${truth.background}\n`);
  }
}

function cmdBench(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      count: { type: 'string', default: '40' },
      seed: { type: 'string', default: '1' },
      set: { type: 'string', default: 'both' },
      size: { type: 'string', default: '1500x2000' },
      report: { type: 'string' },
    },
  });
  const sets = values.set === 'both' ? SETS : [values.set];
  if (!sets.every((s) => SETS.includes(s))) fail(`--set must be easy, hard or both`);
  const count = parseCount(values.count, 'count');
  const seed = parseCount(values.seed, 'seed');
  const size = parseSize(values.size);
  const total = count * sets.length;
  let done = 0;
  const result = runBench({
    seed,
    count,
    sets,
    ...size,
    onRow: (row) => {
      done++;
      const err = Number.isFinite(row.cornerMax) ? `${row.cornerMax.toFixed(2)} px` : 'no page';
      process.stderr.write(`[${done}/${total}] ${row.set} #${row.index} ${row.background}: ${err}, ink F1 ${row.inkF1.toFixed(3)}\n`);
    },
  });
  process.stdout.write(`${formatSummary(result)}\n`);
  if (values.report) {
    writeFileSync(values.report, `${JSON.stringify(result, (k, v) => (v === Infinity ? null : v), 2)}\n`);
    process.stderr.write(`wrote ${values.report}\n`);
  }
}

async function cmdServe(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { port: { type: 'string', default: '8080' }, host: { type: 'string', default: '127.0.0.1' } },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be 0..65535');
  const { createServer } = await import('../src/node/server.js');
  const server = createServer();
  server.on('error', (err) => fail(`cannot listen on ${values.host}:${port}: ${err.code ?? err.message}`));
  server.listen(port, values.host, () => {
    const { port: actual } = server.address();
    process.stdout.write(`Flatbed is running at http://${values.host}:${actual}/  (Ctrl+C to stop)\n`);
  });
}

const [command, ...rest] = process.argv.slice(2);
const commands = { scan: cmdScan, detect: cmdDetect, gen: cmdGen, bench: cmdBench, serve: cmdServe };
if (!command || command === 'help' || command === '--help' || command === '-h') {
  process.stdout.write(`${USAGE}\n`);
} else if (!commands[command]) {
  fail(`unknown command "${command}"\n\n${USAGE}`);
} else {
  try {
    await commands[command](rest);
  } catch (err) {
    if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || err.code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL') {
      fail(err.message);
    }
    throw err;
  }
}
