// Runs the scanning code off the main thread. Keeps each page's photo and latest scan, keyed by page id.

import { detectPage } from '../src/detect.js';
import { scanPage } from '../src/pipeline.js';
import { buildPdf, pageFromScan } from '../src/pdf.js';
import { rotateRaster, toRGBA } from '../src/raster.js';

const sources = new Map();
const results = new Map();

// zlib-format deflate, as PDF's FlateDecode expects.
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function source(id) {
  const s = sources.get(id);
  if (!s) throw new Error(`unknown page ${id}`);
  return s;
}

function detection(raster) {
  const d = detectPage(raster);
  return { corners: d.corners, confidence: d.confidence };
}

const handlers = {
  load({ id, width, height, data }) {
    const raster = { width, height, channels: 4, data };
    sources.set(id, raster);
    return { result: detection(raster) };
  },
  detect({ id }) {
    return { result: detection(source(id)) };
  },
  scan({ id, corners, mode, paper, rotation }) {
    const out = scanPage(source(id), { corners, mode, paper });
    const image = rotateRaster(out.image, rotation);
    let size = out.paper;
    if (size && rotation % 2 === 1) size = { ...size, widthMm: size.heightMm, heightMm: size.widthMm };
    results.set(id, { image, paper: size });
    const rgba = toRGBA(image);
    return {
      result: { width: image.width, height: image.height, rgba, paper: size, ms: out.timings.total },
      transfer: [rgba.buffer],
    };
  },
  remove({ id }) {
    sources.delete(id);
    results.delete(id);
    return { result: true };
  },
  async pdf({ ids }) {
    const pages = ids.map((id) => {
      const r = results.get(id);
      if (!r) throw new Error(`page ${id} has not been scanned yet`);
      return pageFromScan(r);
    });
    const bytes = await buildPdf(pages, { deflate });
    return { result: bytes, transfer: [bytes.buffer] };
  },
};

self.addEventListener('message', async (event) => {
  const { id, type, payload } = event.data;
  try {
    const handler = handlers[type];
    if (!handler) throw new Error(`unknown request "${type}"`);
    const { result, transfer = [] } = await handler(payload);
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message ?? String(err) });
  }
});
