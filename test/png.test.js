import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { crc32, decodePng, encodePng } from '../src/node/png.js';

function randomRaster(width, height, channels, seed) {
  const data = new Uint8ClampedArray(width * height * channels);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    // Mix smooth and random content so every filter type has something to win on.
    data[i] = i % 7 < 3 ? (i * 3) & 0xff : s >>> 24;
  }
  return { width, height, channels, data };
}

function toRGBA({ width, height, channels, data }) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = data[i * channels + (channels === 1 ? 0 : k)];
    out[i * 4 + 3] = channels === 4 ? data[i * 4 + 3] : 255;
  }
  return out;
}

// Build a PNG by hand from unfiltered scanlines, for formats the encoder does not write.
function handmadePng({ width, height, bitDepth, colorType, rows, plte, trns }) {
  const chunk = (type, body) => {
    const out = new Uint8Array(12 + body.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, body.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(body, 8);
    v.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  const raw = [];
  for (const row of rows) raw.push(0, ...row);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    ...(plte ? [chunk('PLTE', new Uint8Array(plte))] : []),
    ...(trns ? [chunk('tRNS', new Uint8Array(trns))] : []),
    chunk('IDAT', deflateSync(new Uint8Array(raw))),
    chunk('IEND', new Uint8Array(0)),
  ];
  return Buffer.concat(parts.map((p) => Buffer.from(p)));
}

test('crc32 matches the known value for "IEND"', () => {
  assert.equal(crc32(new TextEncoder().encode('IEND')), 0xae426082);
});

for (const channels of [1, 3, 4]) {
  test(`round trip, ${channels} channel(s), adaptive filters`, () => {
    const r = randomRaster(37, 23, channels, channels);
    const back = decodePng(encodePng(r));
    assert.equal(back.width, 37);
    assert.equal(back.height, 23);
    assert.deepEqual(back.data, toRGBA(r));
  });
}

for (const filter of [0, 1, 2, 3, 4]) {
  test(`round trip with every row on filter ${filter}`, () => {
    const r = randomRaster(19, 11, 3, 40 + filter);
    assert.deepEqual(decodePng(encodePng(r, { filter })).data, toRGBA(r));
  });
}

test('2-bit palette image with transparency', () => {
  // 5 pixels per row at 2 bits: indexes 0,1,2,3,1 -> bits 00 01 10 11 | 01 000000
  const png = handmadePng({
    width: 5,
    height: 1,
    bitDepth: 2,
    colorType: 3,
    rows: [[0b00011011, 0b01000000]],
    plte: [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30],
    trns: [0, 128],
  });
  const img = decodePng(png);
  assert.deepEqual(Array.from(img.data), [
    255, 0, 0, 0,
    0, 255, 0, 128,
    0, 0, 255, 255,
    10, 20, 30, 255,
    0, 255, 0, 128,
  ]);
});

test('16-bit gray keeps the high byte', () => {
  const img = decodePng(handmadePng({ width: 2, height: 1, bitDepth: 16, colorType: 0, rows: [[0x12, 0x34, 0xff, 0x00]] }));
  assert.deepEqual(Array.from(img.data), [0x12, 0x12, 0x12, 255, 0xff, 0xff, 0xff, 255]);
});

test('1-bit gray scales to 0 and 255', () => {
  const img = decodePng(handmadePng({ width: 3, height: 1, bitDepth: 1, colorType: 0, rows: [[0b10100000]] }));
  assert.deepEqual(Array.from(img.data), [255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
});

test('a corrupted chunk is rejected', () => {
  const png = Buffer.from(encodePng(randomRaster(4, 4, 3, 1)));
  png[40] ^= 0xff;
  assert.throws(() => decodePng(png), /bad CRC|incorrect|invalid/i);
});

test('interlaced PNG gives a clear error', () => {
  const png = Buffer.from(encodePng(randomRaster(4, 4, 1, 2)));
  png[8 + 8 + 12] = 1; // IHDR interlace byte
  // Fix the IHDR CRC so the interlace check is what fails.
  const crc = crc32(png.subarray(12, 12 + 4 + 13));
  png.writeUInt32BE(crc, 8 + 8 + 13);
  assert.throws(() => decodePng(png), /interlaced/);
});

test('non-PNG input is rejected', () => {
  assert.throws(() => decodePng(Buffer.from('hello world, not a png')), /not a PNG/);
});
