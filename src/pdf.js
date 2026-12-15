// A small PDF writer: one image per page, Flate-compressed. Black-and-white pages are stored at 1 bit per pixel.
// `deflate` is passed in (node:zlib in Node, CompressionStream in the browser) and must produce the zlib format.
// The output is byte-for-byte the same for the same input.

const encoder = new TextEncoder();
const enc = (s) => encoder.encode(s);

export const DEFAULT_DPI = 200;

function num(v) {
  return String(Number(v.toFixed(3)));
}

function pdfString(s) {
  const ascii = String(s).replace(/[^\x20-\x7e]/g, '?');
  return `(${ascii.replace(/[\\()]/g, '\\$&')})`;
}

// page: { image: raster, widthPt?, heightPt?, dpi? }. Without a size the page is image pixels at `dpi`.
function pageSize(page) {
  if (page.widthPt && page.heightPt) return [page.widthPt, page.heightPt];
  const dpi = page.dpi ?? DEFAULT_DPI;
  return [(page.image.width * 72) / dpi, (page.image.height * 72) / dpi];
}

function imageSamples(image) {
  const { width, height, channels, data } = image;
  if (channels === 1 && image.bilevel) {
    const rowBytes = Math.ceil(width / 8);
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[y * width + x] >= 128) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return { bytes: out, colorSpace: 'DeviceGray', bits: 1 };
  }
  if (channels === 1) return { bytes: new Uint8Array(data.buffer, data.byteOffset, data.length), colorSpace: 'DeviceGray', bits: 8 };
  if (channels === 3) return { bytes: new Uint8Array(data.buffer, data.byteOffset, data.length), colorSpace: 'DeviceRGB', bits: 8 };
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < width * height; i++, j += 4) {
    rgb[i * 3] = data[j];
    rgb[i * 3 + 1] = data[j + 1];
    rgb[i * 3 + 2] = data[j + 2];
  }
  return { bytes: rgb, colorSpace: 'DeviceRGB', bits: 8 };
}

export async function buildPdf(pages, { deflate, producer = 'Flatbed', title = null } = {}) {
  if (typeof deflate !== 'function') throw new TypeError('buildPdf needs a deflate(bytes) function');
  if (!pages.length) throw new RangeError('a PDF needs at least one page');
  const parts = [];
  let length = 0;
  const offsets = [0];
  const write = (bytes) => {
    parts.push(bytes);
    length += bytes.length;
  };
  const text = (s) => write(enc(s));
  const begin = (n) => {
    offsets[n] = length;
    text(`${n} 0 obj\n`);
  };

  // Header, then a comment with bytes above 127 so tools treat the file as binary.
  write(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const n = pages.length;
  const pageObj = (i) => 3 + i * 3;
  const contentObj = (i) => 4 + i * 3;
  const imageObj = (i) => 5 + i * 3;
  const infoObj = 3 + n * 3;

  begin(1);
  text('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin(2);
  text(`<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${n} >>\nendobj\n`);
  for (let i = 0; i < n; i++) {
    const { image } = pages[i];
    const [wPt, hPt] = pageSize(pages[i]);
    begin(pageObj(i));
    text(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(wPt)} ${num(hPt)}] ` +
        `/Resources << /XObject << /Im0 ${imageObj(i)} 0 R >> >> /Contents ${contentObj(i)} 0 R >>\nendobj\n`,
    );
    const content = enc(`q ${num(wPt)} 0 0 ${num(hPt)} 0 0 cm /Im0 Do Q\n`);
    begin(contentObj(i));
    text(`<< /Length ${content.length} >>\nstream\n`);
    write(content);
    text('\nendstream\nendobj\n');
    const { bytes, colorSpace, bits } = imageSamples(image);
    const packed = new Uint8Array(await deflate(bytes));
    begin(imageObj(i));
    text(
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /${colorSpace} ` +
        `/BitsPerComponent ${bits} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n`,
    );
    write(packed);
    text('\nendstream\nendobj\n');
  }
  begin(infoObj);
  text(`<< /Producer ${pdfString(producer)}${title ? ` /Title ${pdfString(title)}` : ''} >>\nendobj\n`);

  const xref = length;
  const size = infoObj + 1;
  let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let k = 1; k < size; k++) table += `${String(offsets[k]).padStart(10, '0')} 00000 n \n`;
  text(table);
  text(`trailer\n<< /Size ${size} /Root 1 0 R /Info ${infoObj} 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// Page size in PDF points for a scan result: the paper size when the ratio was snapped, else pixels at `dpi`.
export function pageFromScan(result, { dpi = DEFAULT_DPI } = {}) {
  const page = { image: result.image, dpi };
  if (result.paper) {
    page.widthPt = (result.paper.widthMm / 25.4) * 72;
    page.heightPt = (result.paper.heightMm / 25.4) * 72;
  }
  return page;
}
