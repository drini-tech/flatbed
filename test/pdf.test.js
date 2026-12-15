import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, inflateSync } from 'node:zlib';
import { buildPdf, pageFromScan } from '../src/pdf.js';
import { createRaster } from '../src/raster.js';

const deflate = (b) => deflateSync(b);

// A minimal reader for what buildPdf writes: checks the cross-reference table and returns the objects.
function readPdf(bytes) {
  const text = Buffer.from(bytes).toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.endsWith('%%EOF\n'));
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 5), 'xref\n');
  const [, first, count] = /^xref\n(\d+) (\d+)\n/.exec(text.slice(startxref));
  assert.equal(Number(first), 0);
  const table = text.slice(startxref).split('\n').slice(2, 2 + Number(count));
  assert.equal(table[0], '0000000000 65535 f ');
  const objects = new Map();
  for (let n = 1; n < Number(count); n++) {
    const entry = table[n];
    assert.match(entry, /^\d{10} 00000 n $/);
    const offset = Number(entry.slice(0, 10));
    const head = `${n} 0 obj\n`;
    assert.equal(text.slice(offset, offset + head.length), head, `object ${n} is where the table says`);
    const end = text.indexOf('endobj\n', offset);
    const body = text.slice(offset + head.length, end);
    const obj = { dict: body.slice(0, body.indexOf('>>') + 2), raw: body };
    const len = /\/Length (\d+)/.exec(body);
    if (body.includes('stream\n') && len) {
      const s = offset + head.length + body.indexOf('stream\n') + 'stream\n'.length;
      obj.stream = Buffer.from(bytes.subarray(s, s + Number(len[1])));
      assert.equal(text.slice(s + Number(len[1]), s + Number(len[1]) + 10), '\nendstream');
    }
    objects.set(n, obj);
  }
  const trailer = text.slice(text.lastIndexOf('trailer'));
  assert.match(trailer, new RegExp(`/Size ${count} /Root 1 0 R`));
  return objects;
}

function pages() {
  const gray = createRaster(7, 3, 1);
  for (let i = 0; i < gray.data.length; i++) gray.data[i] = i * 11;
  const rgb = createRaster(4, 2, 3);
  for (let i = 0; i < rgb.data.length; i++) rgb.data[i] = 255 - i * 9;
  const bw = createRaster(10, 2, 1, 255);
  bw.bilevel = true;
  bw.data[0] = 0; // first pixel ink
  bw.data[9] = 0; // last pixel of row 0 ink
  bw.data[10 + 3] = 0;
  return [{ image: gray, dpi: 72 }, { image: rgb, widthPt: 595.276, heightPt: 841.89 }, { image: bw, dpi: 144 }];
}

test('the PDF has a correct cross-reference table and page tree', async () => {
  const objects = readPdf(await buildPdf(pages(), { deflate, title: 'Receipts (May)' }));
  assert.match(objects.get(1).dict, /\/Type \/Catalog \/Pages 2 0 R/);
  assert.match(objects.get(2).dict, /\/Kids \[3 0 R 6 0 R 9 0 R\] \/Count 3/);
  assert.match(objects.get(3).dict, /\/MediaBox \[0 0 7 3\]/);
  assert.match(objects.get(6).dict, /\/MediaBox \[0 0 595.276 841.89\]/);
  assert.match(objects.get(9).dict, /\/MediaBox \[0 0 5 1\]/);
  assert.match(objects.get(12).raw, /\/Producer \(Flatbed\) \/Title \(Receipts \\\(May\\\)\)/);
  assert.equal(objects.get(4).stream.toString('latin1'), 'q 7 0 0 3 0 0 cm /Im0 Do Q\n');
});

test('image streams hold the exact samples, black-and-white at 1 bit', async () => {
  const p = pages();
  const objects = readPdf(await buildPdf(p, { deflate }));
  const gray = objects.get(5);
  assert.match(gray.dict, /\/Width 7 \/Height 3 \/ColorSpace \/DeviceGray \/BitsPerComponent 8/);
  assert.deepEqual(new Uint8Array(inflateSync(gray.stream)), new Uint8Array(p[0].image.data));
  const rgb = objects.get(8);
  assert.match(rgb.dict, /\/ColorSpace \/DeviceRGB \/BitsPerComponent 8/);
  assert.deepEqual(new Uint8Array(inflateSync(rgb.stream)), new Uint8Array(p[1].image.data));
  const bw = objects.get(11);
  assert.match(bw.dict, /\/Width 10 \/Height 2 \/ColorSpace \/DeviceGray \/BitsPerComponent 1/);
  // Row 0: pixels 0 and 9 ink (0 bits), rest paper (1 bits): 01111111 10xxxxxx -> 0x7f 0x80 (padding bits stay 0).
  // Row 1: pixel 3 ink: 11101111 11xxxxxx -> 0xef 0xc0.
  assert.deepEqual(Array.from(inflateSync(bw.stream)), [0x7f, 0x80, 0xef, 0xc0]);
});

test('the same pages give the same bytes', async () => {
  const a = await buildPdf(pages(), { deflate });
  const b = await buildPdf(pages(), { deflate });
  assert.deepEqual(a, b);
});

test('an async deflate works too, and bad input is refused', async () => {
  const bytes = await buildPdf(pages(), { deflate: async (b) => deflateSync(b) });
  readPdf(bytes);
  await assert.rejects(buildPdf(pages()), /deflate/);
  await assert.rejects(buildPdf([], { deflate }), /at least one page/);
});

test('snapped scans become paper-sized pages', () => {
  const image = createRaster(10, 14, 1);
  const a4 = pageFromScan({ image, paper: { widthMm: 210, heightMm: 297 } });
  assert.ok(Math.abs(a4.widthPt - 595.276) < 0.01 && Math.abs(a4.heightPt - 841.89) < 0.01);
  const plain = pageFromScan({ image, paper: null }, { dpi: 300 });
  assert.equal(plain.widthPt, undefined);
  assert.equal(plain.dpi, 300);
});
